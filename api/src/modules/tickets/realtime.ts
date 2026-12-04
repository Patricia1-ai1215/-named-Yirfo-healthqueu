import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';

import { now } from '../../shared/clock.js';
import { positionFor, queueSnapshot } from './queue-view.js';
import { QueueTicket, type IQueueTicket } from './queue-ticket.model.js';
import { Clinic } from '../clinics/clinic.model.js';

/**
 * In-memory SSE registry (cahier section 9):
 * - GET /tickets/me/stream       — each patient receives ONLY their own position;
 * - GET /clinics/:id/queue/stream — staff receive the clinic queue snapshot.
 *
 * One connection per user per clinic: registering again closes the previous
 * one. Heartbeat every 25 s keeps proxies from cutting the stream. The
 * registry being in memory means a single API instance (documented limit);
 * Redis pub/sub is the documented evolution.
 */

interface SseClient {
  id: string;
  kind: 'PATIENT' | 'STAFF';
  userId: string;
  clinicId: string;
  day: string;
  res: Response;
  heartbeat: NodeJS.Timeout;
}

const clients = new Map<string, SseClient>();
const HEARTBEAT_MS = 25_000;

function sseWrite(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function closeClient(id: string): void {
  const client = clients.get(id);
  if (!client) return;
  clients.delete(id);
  clearInterval(client.heartbeat);
  try {
    client.res.end();
  } catch {
    // already closed by the client
  }
}

export function openStream(
  req: Request,
  res: Response,
  info: { kind: 'PATIENT' | 'STAFF'; userId: string; clinicId: string; day: string },
): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();

  // One connection per user per clinic (cahier section 9): kill the previous one.
  for (const existing of clients.values()) {
    if (existing.kind === info.kind && existing.userId === info.userId && existing.clinicId === info.clinicId) {
      closeClient(existing.id);
    }
  }

  const id = randomUUID();
  const heartbeat = setInterval(() => {
    try {
      res.write(': heartbeat\n\n');
    } catch {
      closeClient(id);
    }
  }, HEARTBEAT_MS);
  heartbeat.unref(); // never keep the process alive just for heartbeats

  clients.set(id, { id, ...info, res, heartbeat });
  req.on('close', () => closeClient(id));
}

/**
 * Called by the tickets service after EVERY queue mutation. Recomputes each
 * subscriber's own payload and pushes it — patients never see each other.
 */
export async function broadcast(clinicId: string, day: string): Promise<void> {
  const targets = [...clients.values()].filter((c) => c.clinicId === clinicId && c.day === day);
  if (targets.length === 0) return;

  const clinic = (await Clinic.findById(clinicId).lean()) || null;
  const staffTargets = targets.filter((c) => c.kind === 'STAFF');
  const snapshot = staffTargets.length > 0 ? await queueSnapshot(clinicId, day) : null;

  await Promise.all(
    targets.map(async (client) => {
      try {
        if (client.kind === 'STAFF' && snapshot) {
          sseWrite(client.res, 'queue', snapshot);
          return;
        }
        // PATIENT: reload the live ticket and recompute position privately.
        const ticket = (await QueueTicket.findOne({
          patientId: client.userId,
          clinicId,
          day,
          isActive: true,
        })
          .lean()
          .exec()) as import('mongoose').FlattenMaps<IQueueTicket & { _id: import('mongoose').Types.ObjectId }> | null;
        if (!ticket) {
          sseWrite(client.res, 'closed', { reason: 'NO_ACTIVE_TICKET', at: now().toISOString() });
          closeClient(client.id);
          return;
        }
        const payload = await positionFor(ticket, clinic);
        sseWrite(client.res, 'position', payload);
      } catch {
        closeClient(client.id);
      }
    }),
  );
}

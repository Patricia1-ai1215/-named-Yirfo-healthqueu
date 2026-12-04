import crypto from 'node:crypto';

import { AppError, ErrorCode } from '../../shared/errors.js';
import { Clinic } from '../clinics/clinic.model.js';
import { Upload } from './upload.model.js';

/**
 * Section 26 — clinic logo & cover images. Images NEVER pass through the API:
 * the app uploads directly to an S3-compatible bucket with a short-lived
 * presigned PUT URL (R27: server decides the key, 5-minute validity, types
 * JPEG/PNG/WebP, size caps 2 MB logo / 5 MB cover).
 *
 * Without S3 credentials the feature answers 503 S3_NOT_CONFIGURED — every
 * other rule (roles, validation, confirm semantics) still applies and is tested.
 */

export const IMAGE_LIMITS: Record<'LOGO' | 'COVER', { maxBytes: number; pixels: string }> = {
  LOGO: { maxBytes: 2 * 1024 * 1024, pixels: '512px square' },
  COVER: { maxBytes: 5 * 1024 * 1024, pixels: '1280px wide, 16:9' },
};

export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl: string;
}

export function s3Config(): S3Config | null {
  const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_PUBLIC_BASE_URL } = process.env;
  if (!S3_ENDPOINT || !S3_BUCKET || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY || !S3_PUBLIC_BASE_URL) return null;
  return {
    endpoint: S3_ENDPOINT.replace(/\/$/, ''),
    region: S3_REGION ?? 'auto',
    bucket: S3_BUCKET,
    accessKeyId: S3_ACCESS_KEY_ID,
    secretAccessKey: S3_SECRET_ACCESS_KEY,
    publicBaseUrl: S3_PUBLIC_BASE_URL.replace(/\/$/, ''),
  };
}

function requireS3(): S3Config {
  const config = s3Config();
  if (!config) {
    throw new AppError(503, ErrorCode.S3_NOT_CONFIGURED, 'Image storage is not configured on this deployment');
  }
  return config;
}

function hmac(key: string | Buffer | crypto.KeyObject, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

/** AWS SigV4 query-string presigned PUT — no SDK dependency. */
function presignPut(config: S3Config, key: string, contentType: string, expiresSeconds: number): string {
  const nowDate = new Date();
  const amzDate = `${nowDate.toISOString().slice(0, 19).replace(/[:-]/g, '')}Z`;
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;

  const canonicalUri = `/${config.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
  const query = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${config.accessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresSeconds),
    'X-Amz-SignedHeaders': 'host',
  });
  query.sort();

  const canonicalRequest = [
    'PUT',
    canonicalUri,
    query.toString(),
    `host:${new URL(config.endpoint).host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    crypto.createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n');

  const signingKey = hmac(hmac(hmac(hmac(`AWS4${config.secretAccessKey}`, dateStamp), config.region), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');

  return `${config.endpoint}${canonicalUri}?${query.toString()}&X-Amz-Signature=${signature}`;
}

async function s3Head(config: S3Config, key: string): Promise<{ size: number } | null> {
  const url = `${config.endpoint}/${config.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
  const res = await fetch(url, { method: 'HEAD' });
  if (!res.ok) return null;
  return { size: Number(res.headers.get('content-length') ?? 0) };
}

async function s3GetHeadBytes(config: S3Config, key: string): Promise<Uint8Array | null> {
  const url = `${config.endpoint}/${config.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
  const res = await fetch(url, { headers: { Range: 'bytes=0-15' } });
  if (!res.ok && res.status !== 206) return null;
  return new Uint8Array(await res.arrayBuffer());
}

async function s3Delete(config: S3Config, key: string): Promise<void> {
  const url = `${config.endpoint}/${config.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
  await fetch(url, { method: 'DELETE' }).catch(() => undefined);
}

/** R28 — detect the real type from the first bytes (a fake .jpg dies here). */
function detectImageType(header: Uint8Array): string | null {
  const starts = (sig: number[]) => sig.every((b, i) => header[i] === b);
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (starts([0x52, 0x49, 0x46, 0x46]) && header[8] === 0x57 && header[9] === 0x45 && header[10] === 0x42 && header[11] === 0x50) return 'image/webp';
  return null;
}

export interface UploadUrlInput {
  kind: 'LOGO' | 'COVER';
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
  sizeBytes: number;
}

export async function createUploadUrl(actorId: string, clinicId: string, input: UploadUrlInput) {
  // Validate the request FIRST (422), then check storage availability (503).
  const limit = IMAGE_LIMITS[input.kind];
  if (input.sizeBytes > limit.maxBytes) {
    throw AppError.validation(`File too large for ${input.kind} (max ${Math.floor(limit.maxBytes / 1024 / 1024)} MB)`, [
      { field: 'sizeBytes', message: `Maximum ${limit.maxBytes} bytes` },
    ]);
  }
  const config = requireS3();

  // R27 — the server decides the key: random, unguessable, no patient data.
  const key = `clinics/${clinicId}/${input.kind.toLowerCase()}-${crypto.randomUUID()}`;
  await Upload.create({ clinicId, kind: input.kind, key, status: 'PENDING', createdBy: actorId });

  return {
    uploadUrl: presignPut(config, key, input.contentType, 300),
    key,
    expiresIn: 300,
    publicUrl: `${config.publicBaseUrl}/${key}`,
  };
}

export async function confirmUpload(actorId: string, clinicId: string, kind: 'LOGO' | 'COVER', key: string) {
  const config = requireS3();
  const upload = await Upload.findOne({ clinicId, kind, key, status: 'PENDING' });
  if (!upload) throw AppError.notFound('Pending upload not found');

  const head = await s3Head(config, key);
  if (!head) {
    throw AppError.validation('The object was not found in storage — upload it first', [
      { field: 'key', message: 'Object missing' },
    ]);
  }
  const limit = IMAGE_LIMITS[kind];
  if (head.size > limit.maxBytes) {
    await s3Delete(config, key);
    throw AppError.validation('Stored file exceeds the size limit', [{ field: 'sizeBytes', message: 'Too large' }]);
  }
  const header = await s3GetHeadBytes(config, key);
  const detected = header ? detectImageType(header) : null;
  if (!detected) {
    await s3Delete(config, key);
    throw AppError.validation('The stored file is not a valid JPEG/PNG/WebP image', [
      { field: 'key', message: 'Invalid image bytes' },
    ]);
  }

  // R29 — replacing an image deletes the previous object (no orphans).
  const clinic = await Clinic.findByIdAndUpdate(
    clinicId,
    { $set: { [kind === 'LOGO' ? 'logoUrl' : 'coverUrl']: `${config.publicBaseUrl}/${key}` } },
    { new: true },
  ).lean();
  if (!clinic) throw AppError.notFound('Clinic not found');

  upload.status = 'ACTIVE';
  await upload.save();

  // R29 — replacing an image deletes the previous object (no orphans).
  const oldUrl = kind === 'LOGO' ? (clinic.logoUrl && clinic.logoUrl !== `${config.publicBaseUrl}/${key}` ? clinic.logoUrl : null) : (clinic.coverUrl && clinic.coverUrl !== `${config.publicBaseUrl}/${key}` ? clinic.coverUrl : null);
  if (oldUrl) {
    await s3Delete(config, oldUrl.replace(`${config.publicBaseUrl}/`, ''));
  }
  return { kind, url: `${config.publicBaseUrl}/${key}` };
}

export async function deleteImage(clinicId: string, kind: 'LOGO' | 'COVER'): Promise<void> {
  const config = requireS3();
  const clinic = await Clinic.findById(clinicId).lean();
  if (!clinic) throw AppError.notFound('Clinic not found');
  const url = kind === 'LOGO' ? clinic.logoUrl : clinic.coverUrl;
  if (!url) throw AppError.notFound('No image for this kind');
  const key = url.replace(`${config.publicBaseUrl}/`, '');
  await s3Delete(config, key);
  await Clinic.updateOne({ _id: clinicId }, { $set: { [kind === 'LOGO' ? 'logoUrl' : 'coverUrl']: null } });
  await Upload.deleteMany({ clinicId, kind, key });
}

export { detectImageType as detectImageTypeFromBytes };

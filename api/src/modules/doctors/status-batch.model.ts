import { Schema, model } from 'mongoose';

/**
 * R24 — each bulk status change keeps its previous values so the doctor can
 * undo within 60 s. TTL index: batches are worthless after 7 days (21.5/24.5).
 */
export interface IBatchItem {
  type: 'APPOINTMENT' | 'TICKET';
  id: string;
  previous: 'BOOKED' | 'CALLED';
}

export interface IStatusBatch {
  doctorId: Schema.Types.ObjectId;
  batchId: string;
  items: IBatchItem[];
  createdAt: Date;
  undoneAt: Date | null;
}

const statusBatchSchema = new Schema<IStatusBatch>(
  {
    doctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', required: true, index: true },
    batchId: { type: String, required: true },
    items: [
      {
        _id: false,
        type: { type: String, enum: ['APPOINTMENT', 'TICKET'], required: true },
        id: { type: String, required: true },
        previous: { type: String, enum: ['BOOKED', 'CALLED'], required: true },
      },
    ],
    createdAt: { type: Date, default: () => new Date() },
    undoneAt: { type: Date, default: null },
  },
  { timestamps: false },
);

statusBatchSchema.index({ doctorId: 1, createdAt: -1 });
// R24.5: automatic expiry after 7 days.
statusBatchSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });

export const StatusBatch = model<IStatusBatch>('StatusBatch', statusBatchSchema);

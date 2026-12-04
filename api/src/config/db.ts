import mongoose from 'mongoose';

import { logger } from '../shared/logger.js';

mongoose.set('strictQuery', true);

export async function connectDb(uri: string, dbName?: string): Promise<void> {
  await mongoose.connect(uri, dbName ? { dbName } : undefined);
  logger.info({ db: mongoose.connection.name }, '[db] connected');
}

export async function disconnectDb(): Promise<void> {
  await mongoose.disconnect();
  logger.info('[db] disconnected');
}

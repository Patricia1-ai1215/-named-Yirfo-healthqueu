import crypto from 'node:crypto';

import argon2 from 'argon2';
import { connectDb, disconnectDb } from '../config/db.js';
import { env } from '../config/env.js';
import { logger } from '../shared/logger.js';
import { User } from '../modules/auth/user.model.js';

// R20: the first administrator is created by this script, never by the public API.
// Usage:  npm run create-admin -- admin@yirfo.bf "Admin Name"
async function main(): Promise<void> {
  const [emailArg, nameArg] = process.argv.slice(2);
  if (!emailArg || !nameArg) {
    // eslint-disable-next-line no-console
    console.error('Usage: npm run create-admin -- <email> "<full name>"');
    process.exit(1);
  }
  const email = emailArg.trim().toLowerCase();

  await connectDb(env.MONGODB_URI);

  const exists = await User.exists({ email });
  if (exists) {
    // eslint-disable-next-line no-console
    console.error(`[create-admin] an account already exists for ${email}`);
    await disconnectDb();
    process.exit(1);
  }

  // R19: temporary password, random, hashed, must be changed at first login.
  const temporaryPassword = crypto.randomBytes(12).toString('base64url');
  await User.create({
    name: nameArg,
    email,
    passwordHash: await argon2.hash(temporaryPassword, { type: argon2.argon2id }),
    role: 'ADMIN',
    mustChangePassword: true,
    createdBy: 'script:create-admin',
  });

  // eslint-disable-next-line no-console
  console.log(
    [
      '',
      '[create-admin] account created.',
      `  email:    ${email}`,
      `  password: ${temporaryPassword}`,
      '  (shown ONCE — the admin must change it at first login)',
      '',
    ].join('\n'),
  );
  logger.info({ email }, '[create-admin] done');
}

main()
  .then(async () => {
    await disconnectDb();
    process.exit(0);
  })
  .catch(async (error) => {
    logger.fatal({ err: error }, '[create-admin] failed');
    await disconnectDb().catch(() => undefined);
    process.exit(1);
  });

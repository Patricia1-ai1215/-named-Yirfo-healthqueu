#!/usr/bin/env node
/**
 * patch-env.js — one-shot repair for the YirfoHealthQueue backend folder.
 *
 * It fixes, in place:
 *   1. package.json  — npm scripts (dev/start/seed/create-admin) now load .env
 *   2. src/config/env.ts — optional vars left empty (S3_ENDPOINT= etc.) no
 *      longer crash the zod validation
 *   3. creates .env if missing (with a freshly generated JWT secret)
 *
 * Run it from anywhere — it finds the backend folder itself:
 *   cd backend   (recommended)   then:   node patch-env.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const log = (m) => console.log('  ' + m);
const warn = (m) => console.log('  ! ' + m);

// ---------- locate the backend folder (cwd, or cwd/backend) ----------
let base = process.cwd();
if (!fs.existsSync(path.join(base, 'package.json')) || !fs.existsSync(path.join(base, 'src', 'config', 'env.ts'))) {
  const sub = path.join(base, 'backend');
  if (fs.existsSync(path.join(sub, 'package.json'))) base = sub;
  else {
    console.error('ERROR: run this from the backend/ folder (the one containing package.json + src/).');
    process.exit(1);
  }
}
console.log('Patching backend folder: ' + base);
const file = (...p) => path.join(base, ...p);
const read = (f) => fs.readFileSync(file(f), 'utf8');
const write = (f, c) => fs.writeFileSync(file(f), c);

let touches = 0;

// ---------- 1. package.json: make the scripts load .env ----------
const FLAG = '--env-file-if-exists=.env';
let pkg = JSON.parse(read('package.json'));
for (const key of ['dev', 'start', 'seed', 'create-admin']) {
  const s = pkg.scripts[key];
  if (!s) continue;
  if (s.includes(FLAG)) { log(`package.json: "${key}" already loads .env — ok`); continue; }
  if (s.startsWith('tsx watch ')) pkg.scripts[key] = `tsx watch ${FLAG} ` + s.slice('tsx watch '.length);
  else if (s.startsWith('tsx ')) pkg.scripts[key] = `tsx ${FLAG} ` + s.slice('tsx '.length);
  else { warn(`package.json: "${key}" has an unexpected script — edit manually`); continue; }
  log(`package.json: "${key}" now loads .env  →  ${pkg.scripts[key]}`);
  touches++;
}
pkg.version = '1.0.1';
write('package.json', JSON.stringify(pkg, null, 2) + '\n');

// ---------- 2. env.ts: empty string for an optional var = "not set" ----------
let envTs = read(path.join('src', 'config', 'env.ts'));
const OLD = 'z.string().url().optional()';
if (envTs.includes('emptyToUndefined')) {
  log('env.ts: empty-string handling already present — ok');
} else if (envTs.includes(OLD)) {
  // Order matters: replace the field usages FIRST, then insert the helper —
  // inserting before replacing would rewrite the helper's own body into a
  // self-reference (z.preprocess(emptyToUndefined, optionalUrl)).
  envTs = envTs.split(OLD).join('optionalUrl');
  const HELPER = [
    '',
    '// .env files only hold strings — an optional variable left as `VAR=` must',
    '// count as "not set", not fail URL validation (empty string is falsy, so the',
    '// consumers below already treat it as absent).',
    'const emptyToUndefined = (v: unknown) => (typeof v === \'string\' && v.trim() === \'\' ? undefined : v);',
    'const optionalUrl = z.preprocess(emptyToUndefined, z.string().url().optional());',
    '',
  ].join('\n');
  envTs = envTs.replace('const envSchema = z.object({', HELPER + 'const envSchema = z.object({');
  write(path.join('src', 'config', 'env.ts'), envTs);
  log('env.ts: 3 optional URL fields now accept "VAR=" (empty = not set)');
  touches++;
} else {
  warn('env.ts: pattern not found — this copy is neither v1.0.0 nor v1.0.1, check manually');
}

// ---------- 3. .env: create it if missing (never overwrite) ----------
if (fs.existsSync(file('.env'))) {
  log('.env: already exists — left untouched');
} else {
  const secret = crypto.randomBytes(32).toString('hex');
  write('.env', [
    'NODE_ENV=development',
    'PORT=3000',
    'LOG_LEVEL=info',
    '',
    '# Local MongoDB started by: docker compose up -d mongo  (repo root)',
    'MONGODB_URI=mongodb://localhost:27017/yirfo',
    '',
    '# Generated for this machine — openssl rand -hex 32 equivalent.',
    'JWT_ACCESS_SECRET=' + secret,
    'ACCESS_TOKEN_TTL=15m',
    'REFRESH_TTL_DAYS=30',
    '',
    'CORS_ORIGINS=',
    'RATE_LIMIT_AUTH_MAX=30',
    'RATE_LIMIT_GLOBAL_MAX=600',
    'AVG_CONSULTATION_MINUTES=10',
    '',
  ].join('\n'));
  log('.env: created (JWT secret generated, not shown here)');
  touches++;
}

console.log(
  touches === 0
    ? 'Nothing needed changing — this folder was already fixed. Try:  npm run seed'
    : 'Done. Now run:  npm run seed   then   npm run dev   (MongoDB must be up: docker compose up -d mongo)'
);

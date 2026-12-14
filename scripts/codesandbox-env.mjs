import crypto from 'node:crypto';
import fs from 'node:fs';

// CodeSandbox/devenv helper: the app needs a session secret before it can
// start. Write a .env once, and never overwrite an existing one.
const file = '.env';

if (fs.existsSync(file)) {
  console.log('.env already exists; leaving it unchanged.');
  process.exit(0);
}

const secret = crypto.randomBytes(32).toString('hex');
const lines = [
  'PORT=3000',
  'NODE_ENV=development',
  `SESSION_SECRET=${secret}`,
  'DATA_DIR=./data',
  'MAX_FILE_MB=25',
  'QUOTA_MB=500',
  '',
];

fs.writeFileSync(file, lines.join('\n'));
console.log('Created .env with a random SESSION_SECRET.');

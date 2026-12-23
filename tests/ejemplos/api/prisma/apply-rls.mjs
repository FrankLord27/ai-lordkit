// Aplica prisma/rls.sql usando la misma cuenta migradora definida en DATABASE_URL.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sql = fs.readFileSync(path.join(__dirname, 'rls.sql'), 'utf8');
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL es obligatoria para aplicar rls.sql');
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query(sql);
} finally {
  await client.end();
}

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

/**
 * Integration tests need a real, THROWAWAY PostgreSQL database:
 *   TEST_DATABASE_URL=postgresql://user:pass@localhost:5432/paysplit_test npm run test:e2e
 * The public schema is dropped and rebuilt from prisma/migrations on every run.
 */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

export async function resetDatabase(url: string) {
  if (!/test|localhost|127\.0\.0\.1/.test(url)) {
    throw new Error('Refusing to reset a database whose URL does not look like a test/local database.');
  }
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
    const dir = join(__dirname, '..', '..', 'prisma', 'migrations');
    for (const name of readdirSync(dir)
      .filter((d) => /^\d+_/.test(d))
      .sort()) {
      await client.query(readFileSync(join(dir, name, 'migration.sql'), 'utf8'));
    }
  } finally {
    await client.end();
  }
}

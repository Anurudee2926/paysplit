// Prisma CLI configuration (used by `prisma generate` and `prisma migrate`).
import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // Migrations should use a DIRECT (non-pooled) connection on Neon; the app itself uses DATABASE_URL.
    url: process.env['DIRECT_DATABASE_URL'] || process.env['DATABASE_URL'],
  },
});

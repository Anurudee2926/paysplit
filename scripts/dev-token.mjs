// LOCAL TESTING ONLY: mints a short-lived token signed with JWT_SECRET so you can
// call the API from Postman/curl without a frontend. Production tokens come from
// the identity provider (e.g. Supabase Auth), never from this script.
//   usage: node scripts/dev-token.mjs <user-id> [email]
import { createHmac } from 'node:crypto';
import 'dotenv/config';

const [sub = 'dev-user-1', email = `${sub}@example.com`] = process.argv.slice(2);
const secret = process.env.JWT_SECRET;
if (!secret) { console.error('Set JWT_SECRET in .env first.'); process.exit(1); }

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, email, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
console.log(`${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`);

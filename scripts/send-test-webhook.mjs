// LOCAL TESTING ONLY: sends a correctly signed HePaid-style webhook to your API,
// e.g. to confirm a transfer when the sandbox cannot reach your laptop.
//
//   node scripts/send-test-webhook.mjs transfer.succeeded <transferReference> [apiUrl]
//   node scripts/send-test-webhook.mjs transfer.failed    <transferReference> [apiUrl]
//   node scripts/send-test-webhook.mjs ping               -                   [apiUrl]
//
// Uses HEPAID_WEBHOOK_SECRET from .env, exactly like HePaid signs real deliveries:
//   HePaid-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>." + raw body>
import 'dotenv/config';
import { createHmac, randomUUID } from 'node:crypto';

const [type = 'ping', reference = '-', apiUrl = `http://localhost:${process.env.PORT ?? 3000}`] = process.argv.slice(2);
const secret = process.env.HEPAID_WEBHOOK_SECRET;
if (!secret) {
  console.error('Set HEPAID_WEBHOOK_SECRET in .env first.');
  process.exit(1);
}

const statusByType = { 'transfer.succeeded': 'Succeeded', 'transfer.failed': 'Failed', 'transfer.reversed': 'Reversed' };
const data = statusByType[type]
  ? { id: `tr_${reference}`, reference, status: statusByType[type], amount: 0, fee: 0, currency: 'NGN', failureReason: type === 'transfer.succeeded' ? null : 'Test failure' }
  : { message: 'Hello from HePaid', endpointId: 'local' };

const body = JSON.stringify({ id: `evt_${randomUUID()}`, type, createdAt: new Date().toISOString(), mode: 'Test', data });
const t = Math.floor(Date.now() / 1000);
const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');

const res = await fetch(`${apiUrl}/webhooks/hepaid`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'HePaid-Signature': `t=${t},v1=${v1}` },
  body,
});
console.log(res.status, await res.text());

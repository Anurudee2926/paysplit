// Imported FIRST by the e2e specs so these values exist before the app module loads.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://unused:unused@localhost:5432/unused';
process.env.JWT_SECRET = 'e2e-secret-0123456789abcdef';
process.env.HEPAID_SECRET_KEY = 'hp_test_sk_e2e';
process.env.HEPAID_BASE_URL = 'https://hepaid.test/v1';
process.env.HEPAID_WEBHOOK_SECRET = 'whsec_e2e';
process.env.PII_HASH_SECRET = 'e2e-pii-secret-0123456789abcdef0123';
process.env.SCHEDULER_ENABLED = 'false';
process.env.CRON_SECRET = 'e2e-cron-secret-0123456789abcd';
process.env.ENABLE_PAYIN_SIMULATION = 'true';
process.env.KYC_PROVIDER = 'dojah';
process.env.DOJAH_BASE_URL = 'https://sandbox.dojah.test';
process.env.DOJAH_APP_ID = 'app_e2e';
process.env.DOJAH_SECRET_KEY = 'sk_e2e';
delete process.env.SUPABASE_URL;
delete process.env.SMTP_HOST;

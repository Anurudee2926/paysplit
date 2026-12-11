import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';

/**
 * Settings shared by the real server (main.ts), the OpenAPI export script and
 * the end-to-end tests, so all three behave the same way.
 */
export function setupApp(app: INestApplication) {
  const express = app as NestExpressApplication;
  // Behind Render/Railway/etc. the client IP is in X-Forwarded-For (needed for rate limits + audit).
  express.set('trust proxy', 1);
  express.disable('x-powered-by');
  // Up to ~6 MB JSON so a KYC selfie fits; rawBody is kept for webhook signatures.
  express.useBodyParser('json', { limit: '6mb' });

  app.use(
    helmet({
      // The API serves JSON (and Swagger UI at /docs), so a strict page CSP is not needed here.
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
    }),
  );

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true, // strip unknown fields
      forbidNonWhitelisted: true, // …and reject requests that send them
      transform: true, // turn query strings into numbers/dates as declared in DTOs
    }),
  );

  const origins = process.env.CORS_ORIGIN?.split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  app.enableCors({
    origin: origins?.length ? origins : false,
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', 'X-Request-Id'],
    exposedHeaders: ['X-Request-Id', 'Idempotent-Replayed'],
  });
  app.enableShutdownHooks();
}

export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('PaySplit API')
    .setDescription(
      [
        "PaySplit routes a user's salary into savings wallets and transfers to people, by rules the user defines, every pay cycle.",
        '',
        '**Conventions**',
        '- Money is always a whole number of **kobo** sent as a **string** (₦1 = "100"). Percentages are **basis points** (1000 = 10%).',
        '- Authenticate with `Authorization: Bearer <accessToken>` from `POST /auth/signin`.',
        '- Endpoints that move money require an `Idempotency-Key` header; re-sending the same key returns the first result.',
        '- Errors look like `{ "statusCode": 400, "message": "…" }` (`message` may be a list for validation errors).',
        '- Typical flow: sign up → sign in → `POST /kyc/start` (Didit page) or `POST /kyc/verify` (Dojah/Prembly) → `POST /collection-account` → wallets / beneficiaries / split rules → salary arrives (or `POST /collection-account/test-pay-ins` in the sandbox) → split runs → history, balances, receipts.',
      ].join('\n'),
    )
    .setVersion('1.0.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
    .build();
  return SwaggerModule.createDocument(app, config, {
    operationIdFactory: (controllerKey, methodKey) => `${controllerKey.replace(/Controller$/, '')}_${methodKey}`,
  });
}

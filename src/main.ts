/**
 * Entry point: this is the first file that runs (`node dist/main`).
 * It builds the Nest application from AppModule, applies shared settings,
 * serves the API docs, and starts listening for HTTP requests.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { buildOpenApi, setupApp } from './setup-app';

async function bootstrap() {
  // rawBody: keep the exact bytes of each request so webhook signatures can be checked.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true, bufferLogs: false });
  setupApp(app);

  const document = buildOpenApi(app);
  SwaggerModule.setup('docs', app, document, {
    jsonDocumentUrl: 'openapi.json',
    swaggerOptions: { persistAuthorization: true },
  });

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  new Logger('Bootstrap').log(`PaySplit API listening on :${port} (docs at /docs)`);
}

void bootstrap();

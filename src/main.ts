
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
  rawBody: true,
});

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.enableCors({
    origin: process.env.CORS_ORIGIN?.split(',') ?? false,
  });

  app.enableShutdownHooks();

  const config = new DocumentBuilder()
    .setTitle('PaySplit API')
    .setDescription('Salary allocation and wallet management API')
    .setVersion('1.0')
    .addBearerAuth()
    .build();

 const document = SwaggerModule.createDocument(app, config, {
  operationIdFactory: (controllerKey, methodKey) => methodKey,
});

SwaggerModule.setup('api', app, document, {
  swaggerOptions: {
    persistAuthorization: true,
  },
});

  await app.listen(process.env.PORT ?? 3000, '0.0.0.0');
}

void bootstrap();

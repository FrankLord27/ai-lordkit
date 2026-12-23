import 'reflect-metadata';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { cleanupOpenApiDoc } from 'nestjs-zod';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { configureHttpSecurity } from './http-security.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get(ConfigService);
  configureHttpSecurity(
    app,
    config.getOrThrow<string>('NODE_ENV'),
    config.getOrThrow<string>('WEB_ORIGIN'),
    config.getOrThrow<false | string[]>('TRUSTED_PROXY'),
  );

  if (config.getOrThrow<string>('NODE_ENV') !== 'production') {
    const documentConfig = new DocumentBuilder()
      .setTitle('App API')
      .setVersion('1.0')
      .addTag('auth')
      .addCookieAuth('session')
      .build();
    const document = SwaggerModule.createDocument(app, documentConfig);
    SwaggerModule.setup('docs', app, cleanupOpenApiDoc(document));
  }

  await app.listen(
    config.getOrThrow<number>('PORT'),
    config.getOrThrow<string>('HOST'),
  );
}

await bootstrap();

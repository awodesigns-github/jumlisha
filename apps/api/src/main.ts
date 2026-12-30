import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'] });
app.setGlobalPrefix('api');
// The website has another address than the server when both are hosted.
if (process.env.WEB_ORIGIN) app.enableCors({ origin: process.env.WEB_ORIGIN });
app.enableShutdownHooks();
await app.listen(Number(process.env.PORT ?? 3300), process.env.HOST ?? '127.0.0.1');

import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module.js';

const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
app.setGlobalPrefix('api');
app.use(cookieParser());
// Behind a proxy, the network address of a request comes from it. Set to the number of proxies.
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY));
// The website has another address than the server when both are hosted.
if (process.env.WEB_ORIGIN) app.enableCors({ origin: process.env.WEB_ORIGIN });
if (process.env.NODE_ENV === 'production') {
  console.warn('No SMS provider is chosen yet: sign-in codes and invitation links go to the server log.');
}
app.enableShutdownHooks();
await app.listen(Number(process.env.PORT ?? 3300), process.env.HOST ?? '127.0.0.1');

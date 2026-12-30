import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import { settings } from './settings.js';
import { AppModule } from './app.module.js';

// Only JSON bodies: no form bodies, so a plain HTML form on another site cannot post here.
const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'], bodyParser: false });
app.setGlobalPrefix('api');
app.use((request: Request, response: Response, next: NextFunction) => {
  const changes = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
  const hasBody = (request.headers['content-length'] ?? '0') !== '0' || request.headers['transfer-encoding'] !== undefined;
  if (changes && hasBody && !request.is('application/json')) {
    response.status(415).json({ code: 'invalid' });
    return;
  }
  next();
});
app.useBodyParser('json', { limit: '100kb' });
app.use(cookieParser());
// Behind a proxy, the network address of a request comes from it. Set to the number of proxies.
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY));
// The website has another address than the server when both are hosted.
if (process.env.WEB_ORIGIN) app.enableCors({ origin: process.env.WEB_ORIGIN });
if (!settings.mail && !settings.logMessages) console.warn('No email server (SMTP_URL) is set up: codes and invitation links cannot be sent.');
app.enableShutdownHooks();
await app.listen(Number(process.env.PORT ?? 3300), process.env.HOST ?? '127.0.0.1');

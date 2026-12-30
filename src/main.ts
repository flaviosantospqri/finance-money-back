import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { toNodeHandler } from 'better-auth/node';
import { json, urlencoded } from 'express';
import { AppModule, ObserveInstrument } from './app.module.js';
import { auth } from './auth/auth.js';
import { TenantContext } from './tenancy/tenant-context.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    instrument: ObserveInstrument,
    bodyParser: false,
  });
  // The admin plugin is used only by the controlled provisioning CLI in this
  // stage. Its HTTP management endpoints are intentionally unavailable.
  app.use('/api/auth/admin', (_req: Request, res: Response) => res.sendStatus(404));
  app.use('/api/auth', toNodeHandler(auth));
  app.use(json({ limit: '1mb' }));
  app.use(urlencoded({ extended: true, limit: '1mb' }));
  app.use((_req: Request, _res: Response, next: NextFunction) => TenantContext.run(next));
  const requestLogger = new Logger('HTTP');
  app.use((req: Request, res: Response, next: NextFunction) => {
    const path = req.path.replace(
      /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi,
      ':id',
    );
    const requestId = req.get('Rndr-Id') ?? req.get('cf-ray');
    const requestLabel = `${req.method} ${path}${requestId ? ` requestId=${requestId}` : ''}`;
    const startedAt = Date.now();

    requestLogger.log(`Incoming ${requestLabel}`);
    res.once('finish', () => {
      requestLogger.log(
        `Completed ${requestLabel} status=${res.statusCode} durationMs=${Date.now() - startedAt}`,
      );
    });
    next();
  });
  const allowedOrigins = [
    'http://localhost:5173',
    'https://finance-money-front.vercel.app',
    ...(process.env.FRONTEND_ORIGIN ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  ];
  app.enableCors({ origin: [...new Set(allowedOrigins)], credentials: true });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(process.env.PORT ?? 3000, '0.0.0.0');
}
await bootstrap();

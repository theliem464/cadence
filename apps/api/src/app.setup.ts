import cookieParser from 'cookie-parser';
import { json, urlencoded } from 'express';
import helmet from 'helmet';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AllExceptionsFilter } from './common/errors.filter';
import { requestIdMiddleware } from './common/http';
import { cfg } from './config';

/** Cấu hình dùng chung cho main.ts và test (supertest). */
export function configureApp(app: NestExpressApplication): NestExpressApplication {
  app.set('trust proxy', cfg.trustProxy ? 1 : false);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
        },
      },
      crossOriginResourcePolicy: { policy: 'same-site' },
      referrerPolicy: { policy: 'no-referrer' },
    }),
  );
  app.use(requestIdMiddleware);
  app.use(json({ limit: '3mb' }));
  app.use(urlencoded({ extended: true, limit: '1mb' }));
  app.use(cookieParser());
  app.enableCors({
    origin: (origin, cb) => {
      // Không ném lỗi trong CORS middleware (tránh 500); request lạ sẽ bị OriginCsrfGuard chặn với 403 chuẩn.
      if (!origin || cfg.corsOrigins.includes(origin)) cb(null, true);
      else cb(null, false);
    },
    credentials: true,
  });
  app.setGlobalPrefix(cfg.apiPrefix, { exclude: ['healthz', 'readyz'] });
  app.useGlobalFilters(new AllExceptionsFilter());

  if (!cfg.isProd) {
    const builder = new DocumentBuilder()
      .setTitle('Cadence API')
      .setDescription('Nền tảng Ghi chú & Đặt lịch — OpenAPI sinh tự động từ NestJS')
      .setVersion('1.0')
      .addCookieAuth('access_token')
      .addBearerAuth();
    const document = SwaggerModule.createDocument(app, builder.build());
    SwaggerModule.setup('api/docs', app, document, {
      jsonDocumentUrl: `${cfg.apiPrefix}/openapi.json`,
    });
  }
  return app;
}
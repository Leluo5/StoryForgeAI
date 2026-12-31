import type { INestApplication } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import express from 'express';
import { env } from './config/env';
import { HttpEnvelopeFilter } from './common/http-exception.filter';
import { createHttpMetricsMiddleware } from './ops/http-metrics';

// JSON body 上限：默认 100kb 无法承载「2 万字 + 500 锚点」章节的全量替换 /changes 请求
//（M-Ed-3 T09 性能基准 seed），显式放宽到 5mb。文件上传走 multer，与本 limit 无关。
const BODY_LIMIT = '5mb';

export function configureApp(app: INestApplication): void {
  // R-1：HTTP 指标中间件挂最前（先于 body parser 与全部路由，含 404），响应 finish 时按路由模式计数
  app.use(createHttpMetricsMiddleware());
  app.setGlobalPrefix('api/v1');
  // main.ts 关闭了默认 bodyParser（bodyParser: false），此处显式挂载 json/urlencoded，
  // 行为与 Nest 默认一致，仅 limit 放大；urlencoded 不影响 multer 的 multipart 处理。
  app.use(express.json({ limit: BODY_LIMIT }));
  app.use(express.urlencoded({ extended: true, limit: BODY_LIMIT }));
  app.use(cookieParser());
  app.useGlobalFilters(new HttpEnvelopeFilter());
  app.enableCors({ origin: env.WEB_ORIGIN, credentials: true });
}

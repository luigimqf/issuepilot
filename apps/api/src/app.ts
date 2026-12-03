import "reflect-metadata";
import { ConsoleLogger, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";

/** Prefixo de todas as rotas: o ALB manda `/api/*` para a API (ADR-0006). */
export const API_PREFIX = "api";

export async function createApp(): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule, {
    // Logs em JSON estruturado (infra/README.md › Observabilidade).
    logger: new ConsoleLogger({ json: true }),
  });
  app.setGlobalPrefix(API_PREFIX);
  app.enableShutdownHooks();
  return app;
}

import "reflect-metadata";
import {
  ConsoleLogger,
  type INestApplication,
  type LoggerService,
  type LogLevel,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { z } from "zod";
import { AppModule } from "./app.module.js";
import { ErrorFilter } from "./common/errors/error.filter.js";
import type { AppConfig } from "./config.js";
import type { InfraOverrides } from "./infra/infra.module.js";
import { APP_CONFIG } from "./infra/tokens.js";

/** Prefixo de todas as rotas: o ALB manda `/api/*` para a API (ADR-0006). */
export const API_PREFIX = "api";

// Mensagens padrão de validação em pt-BR; as da spec vêm dos próprios schemas (packages/contracts).
z.config(z.locales.pt());

/**
 * Limite do corpo JSON de toda a API. O padrão do Express (100 KB) não comporta o `CLAUDE.md` local que o
 * plugin envia (até 200 000 caracteres, feature 008). Acima do limite, 413 PAYLOAD_TOO_LARGE.
 */
export const JSON_BODY_LIMIT = "1mb";

/** Configuração comum à aplicação real e à dos testes. */
export function configureApp<T extends INestApplication>(app: T): T {
  app.setGlobalPrefix(API_PREFIX);
  // Mantém o corpo cru dos webhooks (`rawBody: true` na criação da aplicação).
  (app as unknown as NestExpressApplication).useBodyParser("json", { limit: JSON_BODY_LIMIT });
  app.useGlobalFilters(new ErrorFilter());
  app.enableShutdownHooks();
  // IP do cliente (limite por IP do device flow): só vale o X-Forwarded-For posto pelos proxies confiáveis.
  const { trustProxyHops } = app.get<AppConfig>(APP_CONFIG);
  const http = app.getHttpAdapter().getInstance() as { set?(name: string, value: unknown): void };
  http.set?.("trust proxy", trustProxyHops);
  return app;
}

export async function createApp(
  options: InfraOverrides & { logger?: LoggerService | LogLevel[] | false } = {},
): Promise<INestApplication> {
  const { logger, ...overrides } = options;
  const app = await NestFactory.create(AppModule.register(overrides), {
    // Logs em JSON estruturado (infra/README.md › Observabilidade).
    logger: logger ?? new ConsoleLogger({ json: true }),
    // Erro na inicialização (ex. IDENTITY_PROVIDER=fake fora de teste) rejeita em vez de abortar o processo.
    abortOnError: false,
    // Corpo cru para verificar a assinatura dos webhooks (POST /webhooks/github).
    rawBody: true,
  });
  return configureApp(app);
}

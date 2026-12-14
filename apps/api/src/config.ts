// Configuração da API a partir do ambiente (.env.example lista todas as variáveis).
import { CLAUDE_MD_CONSISTENCY_DEFAULT_DELAY_MS, isPluginVersion } from "@issue-pilot/domain";
import { masterKeyConfigFromEnv, type MasterKeyConfig } from "@issue-pilot/integrations";

export interface AppConfig {
  databaseUrl: string;
  redisUrl: string;
  /** Token estático do Platform Admin; sem ele, as rotas /platform/* recusam tudo. */
  platformAdminToken: string | null;
  /** Console (destino dos redirecionamentos do callback OAuth). */
  appUrl: string;
  apiUrl: string;
  /** Base pública das rotas de webhook (`<base>/webhooks/...`); padrão `apiUrl`. Local: túnel HTTPS. */
  webhookBaseUrl: string;
  masterKey: MasterKeyConfig;
  /** Prefixo das filas do BullMQ; o worker que consome usa o mesmo (`QUEUE_PREFIX`). */
  queuePrefix: string;
  cli: {
    /** Vida dos códigos do device flow no Redis (`CLI_DEVICE_CODE_TTL_SECONDS`). */
    deviceCodeTtlSeconds: number;
    /** Intervalo mínimo entre consultas do mesmo `deviceCode` (`interval` do RFC 8628). */
    pollIntervalSeconds: number;
    /** Validade do token de CLI, renovada no uso (`CLI_TOKEN_TTL_DAYS`). */
    tokenTtlDays: number;
  };
  rateLimits: {
    perTokenPerMinute: number;
    deviceFlowPerIpPerMinute: number;
    deviceApprovalPerUserPerMinute: number;
    knowledgeSearchPerUserPerMinute: number;
    /** Validações de conflito com as regras por usuário (cada texto novo é uma chamada paga à Claude API). */
    ruleConflictPerUserPerMinute: number;
    /** Prefixo das chaves do limitador no Redis (os testes usam um por execução). */
    keyPrefix: string;
  };
  /** Proxies confiáveis à frente da API (ALB; Caddy no compose): de onde vem o IP do cliente. */
  trustProxyHops: number;
  /**
   * Espera do job da checagem `CLAUDE.md` × regra (`CLAUDE_MD_CONSISTENCY_DELAY_MS`): pushes seguidos viram
   * um job só. Padrão de 60 s; 0 nos testes.
   */
  claudeMdConsistencyDelayMs: number;
  /** Menor versão do plugin aceita (`PLUGIN_MIN_VERSION`, `x.y.z`); abaixo dela, a saúde bloqueia. */
  pluginMinVersion: string;
  /** Espera máxima pela entrada na pipeline pedida ao worker (feature 010, ADR-0013). */
  issueIntakeWaitMs: number;
  /** Espera pelo contexto da spec lido no issue tracker pelo worker (`ISSUE_CONTEXT_WAIT_MS`; ADR-0014). */
  issueContextWaitMs: number;
  /** Espera pela validação de conflito no worker (`RULE_CONFLICT_WAIT_MS`; ADR-0014). */
  ruleConflictWaitMs: number;
}

function pluginMinVersion(env: NodeJS.ProcessEnv): string {
  const value = env.PLUGIN_MIN_VERSION?.trim() || "0.1.0";
  if (!isPluginVersion(value)) {
    throw new Error("Variável PLUGIN_MIN_VERSION inválida: esperado o formato x.y.z.");
  }
  return value;
}

function intEnv(env: NodeJS.ProcessEnv, name: string, fallback: number, min = 1): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`Variável ${name} inválida: esperado um inteiro a partir de ${min}.`);
  }
  return value;
}

const trimSlash = (url: string) => url.replace(/\/+$/, "");

/**
 * O cliente HTTP do MCP server desiste em 30 s: a espera pela validação de conflito precisa terminar antes,
 * para o dev ver o 503 da API e não um erro de rede.
 */
const RULE_CONFLICT_MAX_WAIT_MS = 29_000;

function ruleConflictWaitMs(env: NodeJS.ProcessEnv): number {
  const value = intEnv(env, "RULE_CONFLICT_WAIT_MS", 25_000);
  if (value > RULE_CONFLICT_MAX_WAIT_MS) {
    throw new Error(
      `Variável RULE_CONFLICT_WAIT_MS inválida: no máximo ${RULE_CONFLICT_MAX_WAIT_MS} (o cliente do MCP server desiste em 30 s).`,
    );
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error("Variável DATABASE_URL não definida (veja .env.example).");
  const apiUrl = trimSlash(env.API_URL || "http://localhost:3000/api");
  return {
    databaseUrl,
    redisUrl: env.REDIS_URL || "redis://localhost:6379",
    platformAdminToken: env.PLATFORM_ADMIN_TOKEN || null,
    appUrl: trimSlash(env.APP_URL || "http://localhost:3000"),
    apiUrl,
    webhookBaseUrl: trimSlash(env.WEBHOOK_BASE_URL || apiUrl),
    // A chave em si só é validada no primeiro uso: a API sobe sem ela e só a criptografia falha.
    masterKey: masterKeyConfigFromEnv(env),
    queuePrefix: env.QUEUE_PREFIX || "bull",
    cli: {
      deviceCodeTtlSeconds: intEnv(env, "CLI_DEVICE_CODE_TTL_SECONDS", 600),
      pollIntervalSeconds: intEnv(env, "CLI_DEVICE_POLL_INTERVAL_SECONDS", 5, 0),
      tokenTtlDays: intEnv(env, "CLI_TOKEN_TTL_DAYS", 90),
    },
    rateLimits: {
      perTokenPerMinute: intEnv(env, "RATE_LIMIT_PER_TOKEN_PER_MINUTE", 600),
      deviceFlowPerIpPerMinute: intEnv(env, "RATE_LIMIT_DEVICE_FLOW_PER_IP_PER_MINUTE", 10),
      deviceApprovalPerUserPerMinute: intEnv(
        env,
        "RATE_LIMIT_DEVICE_APPROVAL_PER_USER_PER_MINUTE",
        10,
      ),
      knowledgeSearchPerUserPerMinute: intEnv(
        env,
        "KNOWLEDGE_SEARCH_RATE_LIMIT_PER_USER_PER_MINUTE",
        30,
      ),
      ruleConflictPerUserPerMinute: intEnv(env, "RULE_CONFLICT_RATE_LIMIT_PER_USER_PER_MINUTE", 20),
      keyPrefix: env.RATE_LIMIT_KEY_PREFIX || "",
    },
    trustProxyHops: intEnv(env, "TRUST_PROXY_HOPS", 0, 0),
    claudeMdConsistencyDelayMs: intEnv(
      env,
      "CLAUDE_MD_CONSISTENCY_DELAY_MS",
      CLAUDE_MD_CONSISTENCY_DEFAULT_DELAY_MS,
      0,
    ),
    pluginMinVersion: pluginMinVersion(env),
    issueIntakeWaitMs: intEnv(env, "ISSUE_INTAKE_WAIT_MS", 8_000),
    issueContextWaitMs: intEnv(env, "ISSUE_CONTEXT_WAIT_MS", 8_000),
    ruleConflictWaitMs: ruleConflictWaitMs(env),
  };
}

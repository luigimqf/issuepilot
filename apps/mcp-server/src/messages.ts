// Textos do CLI (specs/features/007-login-cli-mcp/spec.md › Textos da interface). O MCP server escolhe o
// texto pelo código de erro da API; nos demais erros, mostra a mensagem da própria API (pt-BR).
import { CLI_MESSAGES, CONFIG_HEALTH_MESSAGES } from "@issue-pilot/contracts";
import { ApiRequestError, ApiUnavailableError } from "./api-client.js";

export const MESSAGES = {
  loginInstruction: (verificationUri: string, userCode: string) =>
    `Abra ${verificationUri} e informe o código ${userCode}.`,
  connected: (tenant: string, email: string) => `Conectado a ${tenant} como ${email}.`,
  linked: (project: string) => `Repositório vinculado ao projeto ${project}.`,
  notLinked:
    "Este repositório não está vinculado a nenhum projeto. Peça a um Tech Lead ou Admin para vinculá-lo no console.",
  codeExpired: CLI_MESSAGES.expiredDeviceCode,
  pending: CLI_MESSAGES.authorizationPending,
  noLoginInProgress: "Nenhum login em andamento. Rode /issue-pilot:login.",
  notLoggedIn: CLI_MESSAGES.invalidToken,
  tokenRevoked: CLI_MESSAGES.tokenRevoked,
  tokenExpired: CLI_MESSAGES.tokenExpired,
  tenantSuspended: "O acesso da empresa ao Issue-Pilot está suspenso. Fale com o administrador.",
  noPipelinePermission: "Seu papel não permite executar a pipeline neste projeto.",
  toolUnavailable: "Esta ferramenta ainda não está disponível nesta versão do plugin.",
  apiUnavailable: "Não foi possível falar com o Issue-Pilot. Confira a conexão e tente de novo.",
  unexpected: "Erro inesperado no plugin. Tente de novo.",
  noRules: "Nenhuma regra ativa.",
  // Feature 009 (ferramentas `transition_issue` e `add_issue_comment`).
  transitioned: (issueKey: string, state: string) => `Tarefa ${issueKey} agora está em ${state}.`,
  commentQueued: (issueKey: string) =>
    `Comentário enviado para a tarefa ${issueKey}. Ele aparece no Jira em instantes.`,
  noChunks: "Nenhum trecho encontrado.",
  // Feature 011 (ferramentas da spec): textos de apoio, fora da tabela da spec.
  notGitRepository:
    "Esta pasta não é um repositório Git. Abra o Claude Code na pasta do repositório da tarefa.",
  claudeMdCommitUnknown:
    "Não encontrei o commit do CLAUDE.md deste repositório. Rode /issue-pilot:doc para ver como resolver.",
} as const;

/** Ferramentas de leitura só exigem login; as de pipeline exigem `pipeline.execute` no projeto. */
export type ToolKind = "read" | "pipeline";

/** Erro com o texto pronto para o dev. */
export class ToolError extends Error {
  constructor(readonly text: string) {
    super(text);
    this.name = "ToolError";
  }
}

const BY_CODE: Record<string, string> = {
  UNAUTHORIZED: MESSAGES.notLoggedIn,
  TOKEN_REVOKED: MESSAGES.tokenRevoked,
  TOKEN_EXPIRED: MESSAGES.tokenExpired,
  TENANT_SUSPENDED: MESSAGES.tenantSuspended,
  // Pendência bloqueante na saúde da configuração (feature 008): `spec` e `dev` recusam rodar.
  CONFIG_INCOMPLETE: CONFIG_HEALTH_MESSAGES.blocking,
};

/** Texto que o dev vê para um erro. Nunca leva detalhes internos (pilha, endereço, token). */
export function errorText(error: unknown, kind: ToolKind): string {
  if (error instanceof ToolError) return error.text;
  if (error instanceof ApiUnavailableError) return MESSAGES.apiUnavailable;
  if (error instanceof ApiRequestError) {
    const known = BY_CODE[error.code];
    if (known) return known;
    if (error.status === 403 && kind === "pipeline") return MESSAGES.noPipelinePermission;
    return error.apiMessage || MESSAGES.unexpected;
  }
  return MESSAGES.unexpected;
}

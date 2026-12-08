// Fila e jobs da base de conhecimento (spec 006). A API enfileira a ingestão e o worker processa; os nomes
// e o formato dos jobs ficam aqui, sem I/O, para os dois lados usarem os mesmos.

export const KNOWLEDGE_QUEUE = "knowledge";
/** Extrai, divide, gera embeddings e indexa uma versão de documento. */
export const KNOWLEDGE_INGEST_JOB = "knowledge.ingest";
/** Pede regras candidatas à IA a partir de uma versão indexada. */
export const KNOWLEDGE_RULES_SUGGEST_JOB = "knowledge.rules.suggest";
/** A cada 10 minutos: reenfileira ingestões paradas e sugestões que ficaram sem rodar. */
export const KNOWLEDGE_INGESTION_SWEEP_JOB = "knowledge.ingestion.sweep";

export interface KnowledgeIngestJobData {
  tenantId: string;
  documentId: string;
  versionId: string;
}

export interface KnowledgeRulesSuggestJobData {
  tenantId: string;
  versionId: string;
}

/**
 * Opções dos jobs no BullMQ: 3 tentativas com espera crescente (30 s e 1 minuto), para uma instabilidade
 * curta do fornecedor não derrubar a ingestão. O job sai da fila ao terminar, com sucesso ou não, porque o
 * id é por versão e a varredura precisa poder reenfileirar a mesma versão.
 */
export const KNOWLEDGE_INGEST_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential", delay: 30_000 },
  removeOnComplete: true,
  removeOnFail: true,
} as const;

export const KNOWLEDGE_RULES_SUGGEST_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential", delay: 60_000 },
  removeOnComplete: true,
  removeOnFail: true,
} as const;

/** Versão `pending` há mais tempo que isso é reenfileirada pela varredura (o enfileiramento falhou). */
export const KNOWLEDGE_PENDING_STALE_MS = 5 * 60_000;
/** Versão `processing` há mais tempo que isso é retomada (o worker caiu no meio). */
export const KNOWLEDGE_PROCESSING_STALE_MS = 15 * 60_000;
/**
 * Teto de vezes que o worker assume a mesma versão. O caminho normal usa até 3 (as tentativas do job). Uma
 * versão que derruba o worker no meio fica em `processing`, e a varredura a retoma a cada 15 minutos: sem
 * teto, ela nunca chegaria a "Falhou" e cada retomada poderia pagar os embeddings de novo.
 */
export const KNOWLEDGE_MAX_INGESTION_CLAIMS = 5;
/**
 * Versão indexada sem sugestão de regras há mais tempo que isso é reenfileirada pela varredura (o
 * enfileiramento logo depois da indexação falhou). O prazo evita concorrer com o caminho normal e dá tempo
 * para a limpeza dos testes marcar o que eles deixam no banco local compartilhado com o worker do compose.
 */
export const KNOWLEDGE_SUGGEST_STALE_MS = 15 * 60_000;

/** Id do job: um por versão (o BullMQ ignora o segundo; não aceita ":" em id próprio). */
export function knowledgeIngestJobId(job: Pick<KnowledgeIngestJobData, "versionId">): string {
  return `knowledge-ingest_${job.versionId}`;
}

export function knowledgeRulesSuggestJobId(
  job: Pick<KnowledgeRulesSuggestJobData, "versionId">,
): string {
  return `knowledge-rules-suggest_${job.versionId}`;
}

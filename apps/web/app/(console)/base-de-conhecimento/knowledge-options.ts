// Opções e textos da tela Base de conhecimento usados pela página (servidor) e pela tela (cliente). Sem
// "use client": constantes exportadas de um módulo de cliente chegam ao servidor como referência.
import {
  INGESTION_STATUSES,
  KNOWLEDGE_DOC_TYPES,
  KNOWLEDGE_MAX_FILE_BYTES,
  KNOWLEDGE_MESSAGES,
  type ApiErrorBody,
  type IngestionStatus,
  type KnowledgeDocType,
  type KnowledgeDocument,
} from "@issue-pilot/contracts";

export const PAGE_SIZE = 20;

/** Endereço do Route Handler que repassa o arquivo à API (o envio não cabe numa server action). */
export const UPLOAD_PATH = "/base-de-conhecimento/upload";

/** Extensões aceitas (o formato de verdade é conferido pela API, pelo conteúdo). */
export const ACCEPTED_EXTENSIONS = [".pdf", ".md", ".markdown"] as const;

/** Filtro de escopo: todos, só os documentos da empresa ou os de um projeto (com os repositórios dele). */
export const TENANT_SCOPE_FILTER = "empresa";

export interface KnowledgeFilters {
  status: IngestionStatus | null;
  docType: KnowledgeDocType | null;
  /** Nulo = todos; `empresa`; ou o id de um projeto. */
  scope: string | null;
  page: number;
}

export const DEFAULT_FILTERS: KnowledgeFilters = {
  status: null,
  docType: null,
  scope: null,
  page: 1,
};

type SearchParams = Record<string, string | string[] | undefined>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const oneOf = <T extends string>(options: readonly T[], value: unknown): T | null =>
  options.find((option) => option === value) ?? null;

/** Lê `?status=&tipo=&escopo=&pagina=`; valor desconhecido cai no padrão. */
export function parseFilters(params: SearchParams): KnowledgeFilters {
  const page = Number(params.pagina);
  const scope = params.escopo;
  return {
    status: oneOf(INGESTION_STATUSES, params.status),
    docType: oneOf(KNOWLEDGE_DOC_TYPES, params.tipo),
    scope:
      typeof scope === "string" && (scope === TENANT_SCOPE_FILTER || UUID.test(scope))
        ? scope
        : null,
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

/** Endereço da tela com os filtros (só os que saem do padrão entram na query). */
export function knowledgeHref(filters: KnowledgeFilters): string {
  const query = new URLSearchParams();
  if (filters.status) query.set("status", filters.status);
  if (filters.docType) query.set("tipo", filters.docType);
  if (filters.scope) query.set("escopo", filters.scope);
  if (filters.page > 1) query.set("pagina", String(filters.page));
  const text = query.toString();
  return text ? `/base-de-conhecimento?${text}` : "/base-de-conhecimento";
}

export const isDefaultFilter = (filters: KnowledgeFilters) =>
  !filters.status && !filters.docType && !filters.scope;

/** Query de `GET /knowledge/documents` para os filtros pedidos. */
export function documentsApiQuery(filters: KnowledgeFilters): string {
  const query = new URLSearchParams({ page: String(filters.page), pageSize: String(PAGE_SIZE) });
  if (filters.status) query.set("ingestionStatus", filters.status);
  if (filters.docType) query.set("docType", filters.docType);
  if (filters.scope === TENANT_SCOPE_FILTER) query.set("scopeType", "tenant");
  else if (filters.scope) query.set("projectId", filters.scope);
  return query.toString();
}

/**
 * Confere formato (pela extensão) e tamanho antes de enviar. Devolve o texto do erro ou nulo. A API
 * confere de novo, pelo conteúdo do arquivo.
 */
export function checkKnowledgeFile(file: { name: string; size: number }): string | null {
  const name = file.name.trim().toLowerCase();
  if (!ACCEPTED_EXTENSIONS.some((extension) => name.endsWith(extension))) {
    return KNOWLEDGE_MESSAGES.unsupportedFormat;
  }
  if (file.size > KNOWLEDGE_MAX_FILE_BYTES) return KNOWLEDGE_MESSAGES.tooLarge;
  return null;
}

const DECIMAL = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });

/** Tamanho do arquivo por extenso: "900 B", "84 KB", "1,2 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${DECIMAL.format(bytes / (1024 * 1024))} MB`;
}

/** Escopo por extenso. Documento de repositório desvinculado é arquivado e não chega à lista. */
export function scopeLabel(document: Pick<KnowledgeDocument, "scopeType" | "scopeName">): string {
  if (document.scopeType === "tenant") return "Toda a empresa";
  if (document.scopeType === "project") {
    return document.scopeName ? `Projeto ${document.scopeName}` : "Projeto";
  }
  return document.scopeName ? `Repositório ${document.scopeName}` : "Repositório";
}

export const documentCount = (total: number) =>
  total === 1 ? "1 documento" : `${total} documentos`;

/** Na fila ou indexando: a tela se atualiza sozinha enquanto houver documento assim. */
export const isBusy = (status: IngestionStatus) => status === "pending" || status === "processing";

/** Intervalo da atualização automática da lista. */
export const REFRESH_INTERVAL_MS = 3000;

/** Aviso de que uma versão anterior segue na busca enquanto a atual não foi indexada (ou falhou). */
export function inUseNotice(
  document: Pick<KnowledgeDocument, "currentVersion" | "indexedVersion">,
  currentStatus: IngestionStatus,
): string | null {
  const { currentVersion, indexedVersion } = document;
  if (indexedVersion === null || indexedVersion >= currentVersion) return null;
  return currentStatus === "failed"
    ? `A versão ${indexedVersion} continua respondendo às buscas.`
    : `A versão ${indexedVersion} continua respondendo às buscas até a versão ${currentVersion} ser indexada.`;
}

/** Aviso de quem tem `knowledge.upload` só em alguns projetos. */
export function restrictedNotice(projectNames: readonly string[]): string {
  const names = new Intl.ListFormat("pt-BR", { type: "conjunction" }).format(projectNames);
  const scope =
    projectNames.length === 1
      ? `do projeto ${names} e dos repositórios dele`
      : `dos projetos ${names} e dos repositórios deles`;
  return `Você envia documentos ${scope}. Os documentos da empresa aparecem só para leitura.`;
}

// Textos do mockup aprovado (design/telas/base-de-conhecimento.html, 2026-12-07), fora da tabela
// "Textos da interface" da spec. Os da tabela vêm de KNOWLEDGE_MESSAGES.
export const KNOWLEDGE_TEXTS = {
  help: "Documentos da empresa que a IA usa como contexto, sempre citando o documento e a versão.",
  readOnly:
    "Você pode consultar os documentos, mas só Admin, Tech Lead e PO podem enviar, versionar ou arquivar.",
  dropHelp: "PDF ou Markdown (.md), até 20 MB por arquivo.",
  dropping: "Solte o arquivo para enviar.",
  autoRefresh: "A lista se atualiza sozinha enquanto houver documento na fila ou indexando.",
  empty: "Nenhum documento ainda.",
  emptyHelp: "Envie políticas, guias e decisões da empresa. A IA passa a citá-los nas specs.",
  noMatch: "Nenhum documento com esses filtros.",
  uploadTitle: "Enviar documento",
  titleHelp: "É o nome que aparece nas citações. Por padrão, o nome do arquivo.",
  docTypeHelp:
    "De documentos de Compliance, Regras de negócio, Arquitetura e Guia de código a IA também sugere regras, que ficam para aprovação na tela Regras.",
  scopeHelp:
    "A busca só usa o documento para os repositórios em que ele vale: todos, os do projeto ou só o repositório escolhido.",
  repositoriesHelp: "Repositórios vinculados ao projeto escolhido.",
  inUse: "Em uso na busca",
  versionFileHelp:
    "PDF ou Markdown, até 20 MB. O formato pode ser diferente do da versão anterior.",
  versionHelp:
    "A versão atual continua respondendo às buscas até a nova ser indexada. Título, tipo e escopo do documento não mudam.",
  archive:
    "O documento sai desta lista e da busca. As regras sugeridas a partir dele que ainda não foram decididas são recusadas; as regras já aprovadas continuam valendo. Não é possível desfazer.",
  uploaded: "Documento enviado. A indexação começa em instantes.",
  versionUploaded: "Nova versão enviada.",
  archived: "Documento arquivado.",
  /** Envio sem resposta legível da API ou sem rede (spec, tabela da revisão independente). */
  uploadFailed: "Erro inesperado. Tente de novo em instantes.",
} as const;

export type SendResult = { ok: true } | { ok: false; status: number; error: ApiErrorBody };

/**
 * Envia o multipart ao Route Handler do console, que repassa à API com a sessão do usuário: documento novo
 * ou, com `documentId`, nova versão. O erro da API volta como veio; sem resposta legível ou sem rede, o
 * texto da falha inesperada.
 */
export async function sendKnowledgeFile(
  form: FormData,
  documentId?: string,
  fetchFn: typeof fetch = fetch,
): Promise<SendResult> {
  const unexpected: ApiErrorBody = {
    code: "INTERNAL_ERROR",
    message: KNOWLEDGE_TEXTS.uploadFailed,
  };
  try {
    const response = await fetchFn(
      documentId ? `${UPLOAD_PATH}?documentId=${encodeURIComponent(documentId)}` : UPLOAD_PATH,
      { method: "POST", body: form },
    );
    if (response.ok) return { ok: true };
    const body = (await response.json().catch(() => null)) as ApiErrorBody | null;
    return { ok: false, status: response.status, error: body?.message ? body : unexpected };
  } catch {
    return { ok: false, status: 0, error: unexpected };
  }
}

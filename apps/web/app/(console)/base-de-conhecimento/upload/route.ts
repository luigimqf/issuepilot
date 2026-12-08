// Envio de arquivo à base de conhecimento (feature 006). O navegador não fala direto com a API (a sessão
// fica no servidor do console) e um arquivo de 20 MB não cabe numa server action: este Route Handler repassa
// o multipart, sem ler o corpo, para POST /knowledge/documents ou, com `?documentId=`, para
// POST /knowledge/documents/{id}/versions. A resposta da API volta como veio (status e JSON).
import {
  KNOWLEDGE_MAX_FILE_BYTES,
  KNOWLEDGE_MESSAGES,
  type ApiErrorBody,
} from "@issue-pilot/contracts";
import { apiBaseUrl } from "@/lib/env";
import { getSessionToken } from "@/lib/session";

/** Folga para os campos de texto e as bordas do multipart, além do arquivo. */
const MAX_BODY_BYTES = KNOWLEDGE_MAX_FILE_BYTES + 1024 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const failure = (status: number, error: ApiErrorBody) => Response.json(error, { status });

/** API inalcançável: o mesmo texto do erro inesperado da API (INTERNAL_ERROR). */
const UPLOAD_FAILED_MESSAGE = "Erro inesperado. Tente de novo em instantes.";

/** Como nas server actions do Next: pedido de outra origem não usa a sessão do usuário. */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) {
    return failure(403, { code: "FORBIDDEN", message: "Você não tem permissão para esta ação." });
  }
  const token = await getSessionToken();
  if (!token) return failure(401, { code: "UNAUTHORIZED", message: "Faça login para continuar." });

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.startsWith("multipart/form-data") || !request.body) {
    const message = KNOWLEDGE_MESSAGES.noFile;
    return failure(400, {
      code: "VALIDATION_ERROR",
      message,
      details: [{ field: "file", message }],
    });
  }
  // Acima do limite, o corpo nem é repassado (o proxy do Next corta o que passa de `proxyClientMaxBodySize`).
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return failure(413, { code: "PAYLOAD_TOO_LARGE", message: KNOWLEDGE_MESSAGES.tooLarge });
  }

  const documentId = new URL(request.url).searchParams.get("documentId");
  if (documentId !== null && !UUID.test(documentId)) {
    return failure(404, { code: "NOT_FOUND", message: "Não encontrado." });
  }
  const path = documentId ? `/knowledge/documents/${documentId}/versions` : "/knowledge/documents";

  try {
    const upstream = await fetch(`${apiBaseUrl()}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": contentType },
      body: request.body,
      // Corpo em fluxo: o arquivo não é carregado inteiro na memória do console.
      duplex: "half",
      cache: "no-store",
    } as RequestInit);
    return new Response(await upstream.text(), {
      status: upstream.status,
      headers: { "content-type": upstream.headers.get("content-type") ?? "application/json" },
    });
  } catch (error) {
    // API fora do ar ou conexão cortada no meio do envio. Só o tipo do erro no log: a mensagem do `fetch`
    // pode trazer o endereço interno da API.
    console.error(`Envio à base de conhecimento falhou: ${(error as Error)?.name ?? "erro"}`);
    return failure(502, { code: "INTERNAL_ERROR", message: UPLOAD_FAILED_MESSAGE });
  }
}

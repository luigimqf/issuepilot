// Storage dos arquivos da base de conhecimento atrás de uma interface (constituição: S3; MinIO no local).

export interface DocumentStorage {
  /** Grava o arquivo na chave (`tenants/{tenantId}/knowledge/{documentId}/{version}`). */
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array>;
}

/**
 * O storage não respondeu ou o objeto não existe. Falha passageira para a ingestão (o job tenta de novo).
 * A mensagem é fixa: o erro do fornecedor pode trazer a chave, que leva o id do tenant.
 */
export class StorageUnavailableError extends Error {
  constructor(operation: "put" | "get") {
    super(
      operation === "put"
        ? "Não foi possível gravar o arquivo no storage."
        : "Não foi possível ler o arquivo do storage.",
    );
    this.name = "StorageUnavailableError";
  }
}

-- Varredura da ingestão (feature 006, achados da revisão):
-- - a sugestão de regras só é reenfileirada para versão indexada há mais de `suggest_before`: o caminho
--   normal (o worker enfileira logo depois de indexar) não concorre com a varredura, e documentos deixados
--   por testes no banco local compartilhado não viram chamadas à Claude API no meio da execução;
-- - a ingestão de versão de documento arquivado não é reenfileirada (o worker não a assume mais).
DROP FUNCTION knowledge_versions_to_sweep(timestamptz, timestamptz, text[]);--> statement-breakpoint
CREATE FUNCTION knowledge_versions_to_sweep(
  pending_before timestamptz,
  processing_before timestamptz,
  suggest_before timestamptz,
  suggestion_doc_types text[]
)
RETURNS TABLE (tenant_id uuid, document_id uuid, version_id uuid, kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT v.tenant_id, v.document_id, v.id, 'ingest'
  FROM knowledge_document_versions v
  JOIN knowledge_documents d ON d.tenant_id = v.tenant_id AND d.id = v.document_id
  WHERE d.archived_at IS NULL
    AND ((v.ingestion_status = 'pending' AND v.updated_at < pending_before)
      OR (v.ingestion_status = 'processing' AND v.updated_at < processing_before))
  UNION ALL
  SELECT v.tenant_id, v.document_id, v.id, 'suggest'
  FROM knowledge_document_versions v
  JOIN knowledge_documents d ON d.tenant_id = v.tenant_id AND d.id = v.document_id
  WHERE v.ingestion_status = 'indexed'
    AND v.rules_suggested_at IS NULL
    AND v.updated_at < suggest_before
    AND d.archived_at IS NULL
    AND d.indexed_version = v.version
    AND d.doc_type::text = ANY (suggestion_doc_types)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION knowledge_versions_to_sweep(timestamptz, timestamptz, timestamptz, text[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION knowledge_versions_to_sweep(timestamptz, timestamptz, timestamptz, text[]) TO app_user;

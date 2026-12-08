-- Reversão da 0010_knowledge_sweep_grace (pnpm db:migrate:down): volta à varredura da 0009, sem o prazo da
-- sugestão e sem o filtro de documento arquivado na ingestão. Não apaga dados.
DROP FUNCTION IF EXISTS knowledge_versions_to_sweep(timestamptz, timestamptz, timestamptz, text[]);
CREATE FUNCTION knowledge_versions_to_sweep(
  pending_before timestamptz,
  processing_before timestamptz,
  suggestion_doc_types text[]
)
RETURNS TABLE (tenant_id uuid, document_id uuid, version_id uuid, kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT v.tenant_id, v.document_id, v.id, 'ingest'
  FROM knowledge_document_versions v
  WHERE (v.ingestion_status = 'pending' AND v.updated_at < pending_before)
     OR (v.ingestion_status = 'processing' AND v.updated_at < processing_before)
  UNION ALL
  SELECT v.tenant_id, v.document_id, v.id, 'suggest'
  FROM knowledge_document_versions v
  JOIN knowledge_documents d ON d.tenant_id = v.tenant_id AND d.id = v.document_id
  WHERE v.ingestion_status = 'indexed'
    AND v.rules_suggested_at IS NULL
    AND d.archived_at IS NULL
    AND d.indexed_version = v.version
    AND d.doc_type::text = ANY (suggestion_doc_types)
$$;
REVOKE ALL ON FUNCTION knowledge_versions_to_sweep(timestamptz, timestamptz, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION knowledge_versions_to_sweep(timestamptz, timestamptz, text[]) TO app_user;

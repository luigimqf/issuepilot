-- Reversão da 0009_knowledge (pnpm db:migrate:down). Destrutiva: apaga documentos, versões e trechos da base
-- de conhecimento (os arquivos no storage ficam). As regras sugeridas mantêm `source_document_version_id`,
-- de novo sem FK. Só com aprovação humana fora do ambiente local (AGENTS.md › Nunca).
DROP FUNCTION IF EXISTS knowledge_versions_to_sweep(timestamptz, timestamptz, text[]);
ALTER TABLE rules DROP CONSTRAINT IF EXISTS rules_source_document_version_fk;
DROP TABLE IF EXISTS knowledge_chunks;
DROP TABLE IF EXISTS knowledge_document_versions;
DROP TABLE IF EXISTS knowledge_documents;
DROP TYPE IF EXISTS ingestion_status;
DROP TYPE IF EXISTS knowledge_doc_type;

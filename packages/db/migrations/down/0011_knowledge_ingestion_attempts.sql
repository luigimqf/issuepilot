-- Reversão da 0011_knowledge_ingestion_attempts (pnpm db:migrate:down): tira o contador de vezes que o worker
-- assumiu a versão. Só o contador se perde; documentos, versões e trechos ficam.
ALTER TABLE knowledge_document_versions DROP COLUMN IF EXISTS ingestion_attempts;

-- Reversão da 0018_issue_content_hash (pnpm db:migrate:down). Apaga só o hash do conteúdo: a próxima entrada de
-- cada tarefa volta a gravar a data do tracker a cada passagem (o comportamento de antes da correção).
ALTER TABLE issues DROP COLUMN IF EXISTS external_content_sha256;

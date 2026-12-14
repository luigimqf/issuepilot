ALTER TABLE "issues" ADD COLUMN "external_content_sha256" text;--> statement-breakpoint
-- Parte manual (correção da terceira revisão da feature 011).
-- Hash do conteúdo da tarefa no tracker (título, descrição, tipo e prioridade), gravado pela entrada no worker:
-- `external_updated_at` só muda quando ele muda (o `updated` do Jira muda também com status, labels,
-- responsável e comentários). Nulo nas tarefas que já existem: a primeira entrada grava o hash e a data do
-- tracker, como antes. Os grants de `issues` são da tabela inteira; a coluna nova não pede grant próprio.
COMMENT ON COLUMN issues.external_content_sha256 IS 'SHA-256 do título, descrição, tipo e prioridade lidos do tracker (feature 011)';

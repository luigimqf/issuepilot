ALTER TABLE "issues" ADD COLUMN "dor_result" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "external_sync_requested_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_dor_result_check" CHECK ("issues"."dor_result" is null or "issues"."dor_result" in ('passed', 'missing_fields', 'no_template'));--> statement-breakpoint
-- Parte manual (feature 010).
-- As tarefas que já existem ficam com o pedido de sincronização na hora da última mudança (era o que a
-- varredura comparava). `FORCE ROW LEVEL SECURITY` vale para o dono (migrator) e a policy exige
-- `app.tenant_id`: sem desligar o FORCE, o UPDATE não alteraria nenhuma linha. Desliga, preenche e religa na
-- mesma transação.
ALTER TABLE issues NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE issues SET external_sync_requested_at = updated_at;--> statement-breakpoint
ALTER TABLE issues FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- Varredura das sincronizações: tarefas `pending` cujo pedido de sincronização é anterior a `before` (o job
-- não entrou na fila). Até a 0014 comparava `updated_at`, que a entrada da feature 010 passa a mudar a cada
-- edição vinda do tracker (cada edição adiaria a varredura daquela tarefa).
CREATE OR REPLACE FUNCTION issues_pending_sync(before timestamptz)
RETURNS TABLE (tenant_id uuid, issue_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.tenant_id, i.id FROM issues i
  WHERE i.external_sync_status = 'pending' AND i.external_sync_requested_at < before
  ORDER BY i.external_sync_requested_at
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION issues_pending_sync(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION issues_pending_sync(timestamptz) TO app_user;

DROP INDEX "users_tenant_id_issue_tracker_account_id_idx";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "issue_tracker_account_name" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "issue_tracker_auto_link_disabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "first_steps_dismissed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "first_steps_acknowledged" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "external_assignee_id" text;--> statement-breakpoint
-- Parte manual (feature 016, ADR-0016): corrige os dados antes do índice único. Reversão:
-- migrations/down/0020_linked_accounts.sql.
-- `users` e `issues` têm FORCE ROW LEVEL SECURITY, que vale para o dono (migrator): sem desligá-lo, estes UPDATEs
-- não alterariam nenhuma linha, e sem erro. Desliga, corrige e religa na mesma transação.
ALTER TABLE users NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE issues NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Conta do responsável atual, antes de soltar contas: é o que o mantém responsável quando fica sem vínculo.
UPDATE issues SET external_assignee_id = u.issue_tracker_account_id
  FROM users u
  WHERE u.tenant_id = issues.tenant_id AND u.id = issues.assignee_user_id
    AND u.issue_tracker_account_id IS NOT NULL;--> statement-breakpoint
-- Usuário desativado não fica com a conta (o Admin já não a edita: ela ficaria presa a quem saiu).
UPDATE users SET issue_tracker_account_id = NULL
  WHERE status = 'deactivated' AND issue_tracker_account_id IS NOT NULL;--> statement-breakpoint
-- Conta repetida no mesmo tenant (o Admin digitava o id): fica com o usuário mais antigo.
UPDATE users SET issue_tracker_account_id = NULL
  WHERE issue_tracker_account_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM users older
    WHERE older.tenant_id = users.tenant_id
      AND older.issue_tracker_account_id = users.issue_tracker_account_id
      AND (older.created_at, older.id) < (users.created_at, users.id)
  );--> statement-breakpoint
ALTER TABLE users FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE issues FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "users_tracker_account_key" ON "users" USING btree ("tenant_id","issue_tracker_account_id") WHERE "users"."issue_tracker_account_id" is not null;

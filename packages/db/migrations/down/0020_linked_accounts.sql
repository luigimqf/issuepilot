-- Reversão da 0020_linked_accounts (pnpm db:migrate:down). Perde o nome das contas, quem saiu do vínculo
-- automático e os primeiros passos marcados. As contas que a 0020 soltou (desativados e repetidos) não voltam.
DROP INDEX IF EXISTS users_tracker_account_key;
CREATE INDEX users_tenant_id_issue_tracker_account_id_idx ON users USING btree (tenant_id, issue_tracker_account_id);
ALTER TABLE issues DROP COLUMN IF EXISTS external_assignee_id;
ALTER TABLE users
  DROP COLUMN IF EXISTS issue_tracker_account_name,
  DROP COLUMN IF EXISTS issue_tracker_auto_link_disabled_at,
  DROP COLUMN IF EXISTS first_steps_dismissed_at,
  DROP COLUMN IF EXISTS first_steps_acknowledged;

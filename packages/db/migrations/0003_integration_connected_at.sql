ALTER TABLE "integrations" ADD COLUMN "connected_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint

-- Backfill: integrações existentes recebem a data de criação. O FORCE RLS vale para o migrator: define o
-- tenant antes de atualizar (mesmo padrão do backfill da 0002).
DO $$
DECLARE
  tenant record;
BEGIN
  FOR tenant IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', tenant.id::text, true);
    UPDATE integrations SET connected_at = created_at WHERE tenant_id = tenant.id;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

-- Reverte 0003_integration_connected_at.
ALTER TABLE "integrations" DROP COLUMN IF EXISTS "connected_at";

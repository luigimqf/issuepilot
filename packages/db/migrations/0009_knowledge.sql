CREATE TYPE "public"."ingestion_status" AS ENUM('pending', 'processing', 'indexed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."knowledge_doc_type" AS ENUM('compliance', 'business_rules', 'architecture', 'code_guide', 'glossary', 'adr', 'api_docs');--> statement-breakpoint
CREATE TABLE "knowledge_chunks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"document_version_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"heading" text,
	"content" text NOT NULL,
	"embedding" vector(1024) NOT NULL,
	"scope_type" "scope_type" NOT NULL,
	"scope_id" uuid,
	"doc_type" "knowledge_doc_type" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_chunks_version_ordinal_key" UNIQUE("tenant_id","document_version_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "knowledge_document_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"storage_key" text NOT NULL,
	"file_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"ingestion_status" "ingestion_status" DEFAULT 'pending' NOT NULL,
	"ingestion_error" text,
	"rules_suggested_at" timestamp with time zone,
	"uploaded_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_document_versions_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "knowledge_document_versions_document_version_key" UNIQUE("tenant_id","document_id","version")
);
--> statement-breakpoint
CREATE TABLE "knowledge_documents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"title" text NOT NULL,
	"doc_type" "knowledge_doc_type" NOT NULL,
	"scope_type" "scope_type" NOT NULL,
	"scope_id" uuid,
	"current_version" integer DEFAULT 1 NOT NULL,
	"indexed_version" integer,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_documents_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "knowledge_documents_scope_check" CHECK (("knowledge_documents"."scope_type" = 'tenant') = ("knowledge_documents"."scope_id" is null))
);
--> statement-breakpoint
ALTER TABLE "knowledge_chunks" ADD CONSTRAINT "knowledge_chunks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_chunks" ADD CONSTRAINT "knowledge_chunks_document_version_fk" FOREIGN KEY ("tenant_id","document_version_id") REFERENCES "public"."knowledge_document_versions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_document_versions" ADD CONSTRAINT "knowledge_document_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_document_versions" ADD CONSTRAINT "knowledge_document_versions_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."knowledge_documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_document_versions" ADD CONSTRAINT "knowledge_document_versions_uploaded_by_fk" FOREIGN KEY ("tenant_id","uploaded_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "knowledge_chunks_embedding_idx" ON "knowledge_chunks" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "knowledge_chunks_tenant_id_scope_idx" ON "knowledge_chunks" USING btree ("tenant_id","scope_type","scope_id");--> statement-breakpoint
CREATE INDEX "knowledge_document_versions_tenant_id_document_idx" ON "knowledge_document_versions" USING btree ("tenant_id","document_id");--> statement-breakpoint
CREATE INDEX "knowledge_documents_tenant_id_scope_idx" ON "knowledge_documents" USING btree ("tenant_id","scope_type","scope_id");--> statement-breakpoint

-- ───── Parte manual (RLS, policies, FK das regras sugeridas e lookup sem tenant) ─────

-- RLS forçado com o padrão nullif (AGENTS.md): '' depois de uma transação com set_config local.
ALTER TABLE "knowledge_documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "knowledge_documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "knowledge_documents"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "knowledge_document_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "knowledge_document_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "knowledge_document_versions"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "knowledge_chunks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "knowledge_chunks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "knowledge_chunks"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- Regra sugerida pela IA aponta para a versão do documento de origem (pendência da 005). NOT VALID: a FK vale
-- para toda linha nova ou alterada; não confere as regras sugeridas de teste que já existem nos bancos locais,
-- gravadas pela 005 com ids de versão inventados. Não há dados de produção.
ALTER TABLE "rules" ADD CONSTRAINT "rules_source_document_version_fk"
  FOREIGN KEY ("tenant_id", "source_document_version_id")
  REFERENCES "knowledge_document_versions" ("tenant_id", "id") NOT VALID;--> statement-breakpoint

-- Varredura da ingestão (worker): antes de conhecer o tenant, só os ids das versões paradas (`pending` ou
-- `processing` além do prazo) e das versões indexadas que ainda não passaram pela sugestão de regras.
-- FORCE RLS vale para o dono: a função definer precisa de policy.
CREATE POLICY security_definer_lookup ON knowledge_documents FOR SELECT TO migrator USING (true);--> statement-breakpoint
CREATE POLICY security_definer_lookup ON knowledge_document_versions FOR SELECT TO migrator USING (true);--> statement-breakpoint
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
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION knowledge_versions_to_sweep(timestamptz, timestamptz, text[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION knowledge_versions_to_sweep(timestamptz, timestamptz, text[]) TO app_user;

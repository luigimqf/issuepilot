// Perfil da empresa (feature 004): uma linha por tenant, criada no primeiro salvamento. Toda função recebe a
// transação de `withTenant`: o RLS garante o tenant.
import { sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import {
  companyProfiles,
  type DefinitionCriterionJson,
  type GlossaryEntryJson,
} from "../schema/profiles.js";

export type CompanyProfileRow = typeof companyProfiles.$inferSelect;

export interface CompanyProfileValues {
  /** Usado só se a linha ainda não existe. */
  id: string;
  tenantId: string;
  companyDescription: string | null;
  domainGlossary: GlossaryEntryJson[];
  definitionOfReady: DefinitionCriterionJson[];
  definitionOfDone: DefinitionCriterionJson[];
  prStandard: string | null;
}

export async function findCompanyProfile(tx: Tx): Promise<CompanyProfileRow | null> {
  const [row] = await tx.select().from(companyProfiles);
  return row ?? null;
}

/** Cria o perfil do tenant ou substitui todos os campos do que já existe. */
export async function upsertCompanyProfile(
  tx: Tx,
  values: CompanyProfileValues,
): Promise<CompanyProfileRow> {
  const { id: _id, tenantId: _tenantId, ...fields } = values;
  const [row] = await tx
    .insert(companyProfiles)
    .values(values)
    .onConflictDoUpdate({
      target: companyProfiles.tenantId,
      set: { ...fields, updatedAt: sql`now()` },
    })
    .returning();
  return row!;
}

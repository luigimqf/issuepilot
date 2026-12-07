// Grava as regras de exemplo num tenant existente (`pnpm db:seed:rules --tenant <slug>`; spec 005, Q7).
// Ator `system`, regras ativas na versão 1, com `rule.version_created`. Não repete título que o tenant já
// tem numa regra de escopo `tenant` (em qualquer status). Não enfileira a checagem de consistência: a
// varredura diária do worker confere essas regras.
import { appendEvent, rulesRepo, type DbClient } from "@issue-pilot/db";
import { ruleEventPayload } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { EXAMPLE_RULES } from "./examples.js";

export interface SeedExampleRulesResult {
  created: string[];
  skipped: string[];
}

const SEED_ACTOR = "db:seed:rules";
const comparable = (title: string) => title.trim().toLowerCase();

export async function seedExampleRules(
  db: DbClient,
  tenantId: string,
): Promise<SeedExampleRulesResult> {
  return db.withTenant(tenantId, async (tx) => {
    const existing = new Set<string>();
    for (let page = 1; ; page += 1) {
      const { rows } = await rulesRepo.listRules(tx, { projectIds: null, page, pageSize: 100 });
      for (const row of rows) {
        if (row.scopeType === "tenant") existing.add(comparable(row.title));
      }
      if (rows.length < 100) break;
    }

    const result: SeedExampleRulesResult = { created: [], skipped: [] };
    for (const example of EXAMPLE_RULES) {
      if (existing.has(comparable(example.title))) {
        result.skipped.push(example.title);
        continue;
      }
      const rule = await rulesRepo.insertRule(tx, {
        id: uuidv7(),
        versionId: uuidv7(),
        tenantId,
        scopeType: "tenant",
        scopeId: null,
        ...example,
        createdBy: null,
      });
      await appendEvent(tx, {
        tenantId,
        eventType: "rule.version_created",
        actorType: "system",
        actorId: SEED_ACTOR,
        ruleVersionIds: [rule.currentVersionId],
        payload: ruleEventPayload(rule, { source: "seed" }),
      });
      result.created.push(example.title);
    }
    return result;
  });
}

// Quem enxerga quais projetos: atribuição no tenant inteiro vê todos; atribuições restritas veem só os seus
// (contracts/modelo-de-dados.md › Project; spec 003).
import type { EffectivePermission } from "../identity/permissions.js";

/** `null` = todos os projetos do tenant; senão os ids visíveis, em ordem estável e sem repetição. */
export function projectsVisibleTo(permissions: readonly EffectivePermission[]): string[] | null {
  if (permissions.some((p) => p.projectId === null)) return null;
  return [...new Set(permissions.map((p) => p.projectId!))].sort();
}

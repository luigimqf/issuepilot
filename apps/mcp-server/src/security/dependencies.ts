// O que a branch mudou nas dependências (feature 013, P10): os arquivos que dá para verificar, os que não dá e os
// pacotes de cada lado. Só os arquivos mudados são lidos; sem nenhum, não há o que consultar.
import type { GitWorkspace } from "../git-workspace.js";
import {
  dependencyFile,
  dependencyPart,
  governingLockfiles,
  type LockedPackage,
  readLockfile,
  scannerReads,
} from "./lockfiles.js";

export interface DependencyChange {
  /** Lidos por inteiro pela verificação própria. */
  checked: string[];
  /** Conhecidos pelo nome que a verificação própria não lê, ou lê só em parte. */
  notChecked: string[];
  head: LockedPackage[];
  base: LockedPackage[];
}

/** O mesmo, com o osv-scanner no lugar da verificação própria. */
export function withScanner(
  change: DependencyChange,
): Pick<DependencyChange, "checked" | "notChecked"> {
  return {
    checked: [...change.checked, ...change.notChecked.filter(scannerReads)].sort(),
    notChecked: change.notChecked.filter((file) => !scannerReads(file)),
  };
}

export async function readDependencyChange(
  git: GitWorkspace,
  root: string,
  base: string,
): Promise<DependencyChange> {
  const changed = (await git.changedFiles(root, base)).filter((file) => dependencyFile(file));
  const change: DependencyChange = { checked: [], notChecked: [], head: [], base: [] };
  if (changed.length === 0) return change;

  const files = await git.files(root);
  const inHead = new Set(files);
  for (const file of changed.sort()) {
    const kind = dependencyFile(file);
    if (kind === "lockfile") {
      const before = await git.fileAt(root, base, file);
      try {
        // O apagado entra também: trocar ou renomear um lockfile não torna novas as dependências antigas.
        if (before !== null) change.base.push(...readLockfile(file, before).packages);
      } catch {
        // Ilegível na base: o que está no HEAD conta como novo.
      }
      if (!inHead.has(file)) continue;
      try {
        const now = readLockfile(file, (await git.fileAt(root, "HEAD", file)) ?? "");
        change.head.push(...now.packages);
        (now.complete ? change.checked : change.notChecked).push(file);
      } catch {
        change.notChecked.push(file);
      }
    } else if (inHead.has(file)) {
      if (kind === "unsupported" || (await isUncovered(file))) change.notChecked.push(file);
    }
  }
  return change;

  /** Manifesto com dependências mudadas e sem lockfile que responda por elas. */
  async function isUncovered(manifest: string): Promise<boolean> {
    const [before, now] = await Promise.all([
      git.fileAt(root, base, manifest),
      git.fileAt(root, "HEAD", manifest),
    ]);
    if (dependencyPart(manifest, before) === dependencyPart(manifest, now)) return false;
    const locks = governingLockfiles(manifest, files);
    if (locks.length === 0) return true;
    // No `package.json` dá para saber que as dependências mudaram: o lockfile precisa ter mudado junto.
    return manifest.endsWith("package.json") && !locks.some((lock) => changed.includes(lock));
  }
}

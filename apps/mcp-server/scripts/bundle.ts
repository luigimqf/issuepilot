// pnpm --filter @issue-pilot/mcp-server bundle — empacota o MCP server num arquivo único dentro do plugin, e o
// programa do hook PreToolUse em outro (feature 013)
// (ADR-0010): o `.mcp.json` o inicia com `node ${CLAUDE_PLUGIN_ROOT}/server/main.js`, sem `pnpm install` na
// máquina do dev. A saída (`plugin/server/`) é gerada e fica fora do Git.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const outdir = resolve(root, "../../plugin/server");
export const BUNDLE_FILE = resolve(outdir, "main.js");
export const HOOK_FILE = resolve(outdir, "hook.js");

export async function bundle(): Promise<void> {
  await build({
    entryPoints: [resolve(root, "src/main.ts"), resolve(root, "src/hook.ts")],
    outdir,
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    // Dependências em CommonJS chamam `require` para os módulos do Node: num bundle ESM ele precisa existir.
    banner: {
      js: 'import { createRequire as __createRequire } from "node:module";\nconst require = __createRequire(import.meta.url);',
    },
    legalComments: "none",
    logLevel: "warning",
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await bundle();
  console.log(`MCP server empacotado em ${BUNDLE_FILE}; hook em ${HOOK_FILE}`);
}

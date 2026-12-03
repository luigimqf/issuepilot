// Gera app/theme.css (variáveis CSS do tema shadcn/ui) a partir de design/tokens.json.
// pnpm --filter @issue-pilot/web theme:generate — o teste tests/theme.test.ts falha se o CSS divergir dos tokens.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const tokensPath = resolve(import.meta.dirname, "../../../design/tokens.json");
export const themePath = resolve(import.meta.dirname, "../app/theme.css");

const kebab = (name) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export function renderTheme(tokens) {
  const colors = (palette) =>
    Object.entries(palette)
      .map(([name, value]) => `  --${kebab(name)}: ${value.toLowerCase()};`)
      .join("\n");
  const radius = Object.entries(tokens.radius)
    .map(([name, value]) => `  --radius-${name}: ${value};`)
    .join("\n");
  return `/* Gerado por scripts/generate-theme.mjs a partir de design/tokens.json. Não edite à mão. */
:root {
${colors(tokens.color)}
  --font-sans: ${tokens.font.sans};
  --font-mono: ${tokens.font.mono};
${radius}
  --spacing: ${tokens.spacingBase};
  color-scheme: light;
}

.dark {
${colors(tokens.colorDark)}
  color-scheme: dark;
}
`;
}

export function generate() {
  const tokens = JSON.parse(readFileSync(tokensPath, "utf8"));
  return renderTheme(tokens);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  writeFileSync(themePath, generate());
  console.log(`Tema gerado em ${themePath}`);
}

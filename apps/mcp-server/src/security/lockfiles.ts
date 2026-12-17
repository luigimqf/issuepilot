// Arquivos de dependências que a verificação própria lê (feature 013, P10): de cada um, o ecossistema (no nome do
// osv.dev), o pacote e a versão. Dependência local, de Git ou do próprio workspace fica de fora: não está numa base
// pública. Formato inesperado é erro, nunca "sem dependências": quem chama o relata como não verificado.
import path from "node:path";
import { z } from "zod";

export interface LockedPackage {
  ecosystem: string;
  name: string;
  version: string;
}

export interface LockfileContent {
  packages: LockedPackage[];
  /** Falso se o arquivo não diz a versão de tudo (ex. `requirements.txt` com versão solta). */
  complete: boolean;
}

class LockfileFormatError extends Error {}

const expectFormat = (matches: boolean) => {
  if (!matches) throw new LockfileFormatError("Formato inesperado.");
};

// ── JavaScript ──

/** Endereço que não é de um registro de pacotes. */
const NOT_REGISTRY = /^(?:git|ssh|file:|link:|https?:\/\/(?:codeload\.)?github\.com\/)/;

const npmLockfile = z.object({
  lockfileVersion: z.number(),
  packages: z
    .record(
      z.string(),
      z.object({
        name: z.string().optional(),
        version: z.string().optional(),
        resolved: z.union([z.string(), z.boolean()]).optional(),
        link: z.boolean().optional(),
      }),
    )
    .optional(),
  dependencies: z.record(z.string(), z.unknown()).optional(),
});
const npmV1Entry = z.object({
  version: z.string().optional(),
  dependencies: z.record(z.string(), z.unknown()).optional(),
});

function npmV1(dependencies: Record<string, unknown>): LockedPackage[] {
  return Object.entries(dependencies).flatMap(([key, raw]) => {
    const entry = npmV1Entry.parse(raw);
    const nested = npmV1(entry.dependencies ?? {});
    const alias = /^npm:(.+)@([^@]+)$/.exec(entry.version ?? "");
    const name = alias?.[1] ?? key;
    const version = alias?.[2] ?? entry.version ?? "";
    return /^\d/.test(version) ? [{ ecosystem: "npm", name, version }, ...nested] : nested;
  });
}

function npm(content: string): LockfileContent {
  const lock = npmLockfile.parse(JSON.parse(content));
  if (!lock.packages) return { packages: npmV1(lock.dependencies ?? {}), complete: true };
  const packages = Object.entries(lock.packages).flatMap(([key, entry]) => {
    const at = key.lastIndexOf("node_modules/");
    if (at < 0 || entry.link || !entry.version) return [];
    if (typeof entry.resolved === "string" && NOT_REGISTRY.test(entry.resolved)) return [];
    const name = entry.name ?? key.slice(at + "node_modules/".length);
    return [{ ecosystem: "npm", name, version: entry.version }];
  });
  return { packages, complete: true };
}

function pnpm(content: string): LockfileContent {
  const format = /^lockfileVersion: '?(\d+)/m.exec(content);
  expectFormat(format !== null);
  // v5: `/nome/1.0.0_par`; v6: `/nome@1.0.0(par)`; v9: `nome@1.0.0`.
  const entry =
    format![1] === "5"
      ? /^\/((?:@[^/]+\/)?[^/]+)\/(\d[^_(]*)/
      : /^\/?((?:@[^/]+\/)?[^@/]+)@(\d[^(]*)/;
  const packages: LockedPackage[] = [];
  let inside = false;
  for (const line of content.split("\n")) {
    if (/^\S/.test(line)) inside = line.startsWith("packages:");
    const key = inside ? /^ {2}(\S.*?):(?: \{\})?\s*$/.exec(line)?.[1] : undefined;
    const found = key && entry.exec(key.replace(/^'(.*)'$/, "$1"));
    if (found) packages.push({ ecosystem: "npm", name: found[1]!, version: found[2]! });
  }
  return { packages, complete: true };
}

/** Blocos de um `yarn.lock`: o cabeçalho (sem os dois-pontos) e as linhas recuadas. */
function yarnBlocks(content: string): Array<{ header: string; body: string }> {
  return content
    .split(/\n(?=[^\s#])/)
    .map((block) => {
      const end = block.indexOf(":\n");
      return { header: block.slice(0, Math.max(0, end)), body: block.slice(end + 1) };
    })
    .filter(({ header }) => header !== "" && !header.startsWith("#"));
}

function yarn(content: string): LockfileContent {
  const berry = /^__metadata:/m.test(content);
  expectFormat(berry || content.includes("# yarn lockfile v1"));
  const packages = yarnBlocks(content).flatMap(({ header, body }): LockedPackage[] => {
    if (berry) {
      const found = /^ {2}resolution: "?(@?[^@"]+)@npm:([^"\n]+)"?$/m.exec(body);
      return found ? [{ ecosystem: "npm", name: found[1]!, version: found[2]! }] : [];
    }
    const version = /^ {2}version "?([^"\n]+)"?$/m.exec(body)?.[1];
    const resolved = /^ {2}resolved "?([^"\n]+)"?$/m.exec(body)?.[1];
    if (!version || !resolved || NOT_REGISTRY.test(resolved)) return [];
    const descriptor = header.split(", ")[0]!.replace(/^"|"$/g, "");
    const name = /@npm:(@?[^@]+)@/.exec(descriptor)?.[1] ?? /^@?[^@]+/.exec(descriptor)![0];
    return [{ ecosystem: "npm", name, version }];
  });
  return { packages, complete: true };
}

// ── Python, Rust (TOML gerado por ferramenta) ──

/** PEP 503: maiúsculas, `_` e `.` não distinguem um pacote. */
const pythonName = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");

/** Os blocos `[[package]]`: nome, versão e as linhas de origem. */
function tomlPackages(content: string) {
  return content
    .split(/^\[\[package\]\]\s*$/m)
    .slice(1)
    .map((raw) => {
      const block = raw.split(/^\[metadata/m)[0]!;
      const own = block.split(/^\[/m)[0]!;
      const value = (key: string) => new RegExp(`^${key} = "([^"]*)"`, "m").exec(own)?.[1];
      return {
        name: value("name") ?? "",
        version: value("version") ?? "",
        source: /^source = (.+)$/m.exec(own)?.[1] ?? "",
        /** Poetry: a origem vem numa tabela própria, só quando não é o PyPI. */
        sourceType: /^\[package\.source\]\s+type = "([^"]*)"/m.exec(block)?.[1],
      };
    });
}

function uv(content: string): LockfileContent {
  expectFormat(/^version = \d/m.test(content) && /^requires-python = /m.test(content));
  const packages = tomlPackages(content)
    .filter((item) => item.version && item.source.includes("registry ="))
    .map((item) => ({ ecosystem: "PyPI", name: pythonName(item.name), version: item.version }));
  return { packages, complete: true };
}

function poetry(content: string): LockfileContent {
  expectFormat(/^\[metadata\]/m.test(content));
  const outside = new Set(["git", "directory", "file", "url"]);
  const packages = tomlPackages(content)
    .filter((item) => item.version && !outside.has(item.sourceType ?? ""))
    .map((item) => ({ ecosystem: "PyPI", name: pythonName(item.name), version: item.version }));
  return { packages, complete: true };
}

function cargo(content: string): LockfileContent {
  expectFormat(/^version = \d/m.test(content) || /^\[\[package\]\]/m.test(content));
  const packages = tomlPackages(content)
    .filter((item) => /^"(?:registry|sparse)\+/.test(item.source))
    .map((item) => ({ ecosystem: "crates.io", name: item.name, version: item.version }));
  return { packages, complete: true };
}

function requirements(content: string): LockfileContent {
  const packages: LockedPackage[] = [];
  let complete = true;
  for (const raw of content.replace(/\\\n/g, " ").split("\n")) {
    const line = raw
      .replace(/(^|\s)#.*$/, "")
      .replace(/\s--\w.*$/, "")
      .trim();
    // Opções (`-r`, `--index-url`), pacote local ou por endereço.
    if (!line || /^[-./]/.test(line) || line.includes("://")) continue;
    const pinned =
      /^([A-Za-z0-9][\w.-]*)\s*(?:\[[^\]]*\])?\s*={2,3}\s*([^\s;*,]+)\s*(?:;.*)?$/.exec(line);
    if (pinned) {
      packages.push({ ecosystem: "PyPI", name: pythonName(pinned[1]!), version: pinned[2]! });
    } else complete = false;
  }
  return { packages, complete };
}

// ── Go, Ruby, PHP, .NET ──

const goVersion = (version: string) => version.replace(/^v/, "");

function goMod(content: string): LockfileContent {
  expectFormat(/^module\s+\S/m.test(content));
  const required = new Map<string, string>();
  const replaced: Array<{ from: string; version?: string; to: string; toVersion?: string }> = [];
  let block = "";
  for (const raw of content.split("\n")) {
    const line = raw.replace(/\/\/.*$/, "").trim();
    if (line === ")") block = "";
    const opening = /^(\w+)\s*\($/.exec(line);
    if (opening) block = opening[1]!;
    const single = /^(require|replace)\s+([^(].*)$/.exec(line);
    const directive = single?.[1] ?? block;
    const words = (single?.[2] ?? (opening ? "" : line)).split(/\s+/).filter(Boolean);
    if (directive === "require" && words.length === 2) required.set(words[0]!, words[1]!);
    const arrow = words.indexOf("=>");
    if (directive === "replace" && arrow > 0 && words.length > arrow + 1) {
      replaced.push({
        from: words[0]!,
        ...(arrow === 2 ? { version: words[1]! } : {}),
        to: words[arrow + 1]!,
        ...(words[arrow + 2] ? { toVersion: words[arrow + 2]! } : {}),
      });
    }
  }
  const packages = [...required].flatMap(([name, version]): LockedPackage[] => {
    const other = replaced.find(
      (item) => item.from === name && (!item.version || item.version === version),
    );
    if (!other) return [{ ecosystem: "Go", name, version: goVersion(version) }];
    // Sem versão, o destino é uma pasta.
    return other.toVersion
      ? [{ ecosystem: "Go", name: other.to, version: goVersion(other.toVersion) }]
      : [];
  });
  // A partir do Go 1.17, o go.mod lista também as dependências indiretas.
  const go = /^go\s+(\d+)\.(\d+)/m.exec(content);
  const complete = go !== null && (Number(go[1]) > 1 || Number(go[2]) >= 17);
  return { packages, complete };
}

function gemfile(content: string): LockfileContent {
  expectFormat(/^(?:GEM|PATH|GIT|DEPENDENCIES)$/m.test(content));
  const packages: LockedPackage[] = [];
  let section = "";
  for (const line of content.split("\n")) {
    if (/^\S/.test(line)) section = line.trim();
    const found = section === "GEM" ? /^ {4}(\S+) \(([^)]+)\)$/.exec(line) : null;
    // `1.15.2-x86_64-linux`: a plataforma não faz parte da versão.
    if (found) {
      packages.push({ ecosystem: "RubyGems", name: found[1]!, version: found[2]!.split("-")[0]! });
    }
  }
  return { packages, complete: true };
}

const composerPackage = z.object({ name: z.string(), version: z.string() });
const composerLockfile = z.object({
  packages: z.array(composerPackage),
  "packages-dev": z.array(composerPackage).nullish(),
});

function composer(content: string): LockfileContent {
  const lock = composerLockfile.parse(JSON.parse(content));
  const packages = [...lock.packages, ...(lock["packages-dev"] ?? [])]
    .map((item) => ({
      ecosystem: "Packagist",
      name: item.name.toLowerCase(),
      version: item.version.replace(/^v(?=\d)/, ""),
    }))
    // `dev-main`: um commit, não uma versão publicada.
    .filter((item) => /^\d/.test(item.version));
  return { packages, complete: true };
}

const nugetLockfile = z.object({
  version: z.number(),
  dependencies: z.record(
    z.string(),
    z.record(z.string(), z.object({ type: z.string(), resolved: z.string().optional() })),
  ),
});

function nuget(content: string): LockfileContent {
  const lock = nugetLockfile.parse(JSON.parse(content));
  const packages = Object.values(lock.dependencies).flatMap((framework) =>
    Object.entries(framework).flatMap(([name, entry]) =>
      entry.type !== "Project" && entry.resolved
        ? [{ ecosystem: "NuGet", name, version: entry.resolved }]
        : [],
    ),
  );
  return { packages, complete: true };
}

// ── Que arquivo é ──

const READERS: ReadonlyArray<[RegExp, (content: string) => LockfileContent]> = [
  [/^(?:package-lock|npm-shrinkwrap)\.json$/, npm],
  [/^pnpm-lock\.yaml$/, pnpm],
  [/^yarn\.lock$/, yarn],
  [/^uv\.lock$/, uv],
  [/^poetry\.lock$/, poetry],
  [/^requirements.*\.txt$/i, requirements],
  [/^go\.mod$/, goMod],
  [/^Cargo\.lock$/, cargo],
  [/^Gemfile\.lock$/, gemfile],
  [/^composer\.lock$/, composer],
  [/^packages\.lock\.json$/, nuget],
];

/** Manifesto → os lockfiles que respondem por ele. */
const MANIFESTS: ReadonlyArray<[RegExp, RegExp]> = [
  [
    /^package\.json$/,
    /^(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/,
  ],
  [/^pyproject\.toml$/, /^(?:uv\.lock|poetry\.lock|pdm\.lock|requirements.*\.txt)$/],
  [/^Cargo\.toml$/, /^Cargo\.lock$/],
  [/^(?:Gemfile|.+\.gemspec)$/, /^Gemfile\.lock$/],
  [/^composer\.json$/, /^composer\.lock$/],
  [/^(?:.+\.(?:cs|fs|vb)proj|Directory\.(?:Packages|Build)\.props)$/, /^packages\.lock\.json$/],
];

/** Conhecidos pelo nome e não lidos aqui: estes, o osv-scanner lê. */
const SCANNER_ONLY =
  /^(?:pom\.xml|(?:buildscript-)?gradle\.lockfile|verification-metadata\.xml|Pipfile\.lock|pdm\.lock|pubspec\.lock|mix\.lock|conan\.lock|bun\.lock|renv\.lock)$/;
/** E estes, nem ele. */
const UNREADABLE =
  /^(?:build\.gradle(?:\.kts)?|.+\.versions\.toml|build\.sbt|Pipfile|setup\.py|environment\.ya?ml|pubspec\.yaml|mix\.exs|Package\.(?:swift|resolved)|Podfile(?:\.lock)?|conanfile\.(?:txt|py)|vcpkg\.json|bun\.lockb|deno\.lock|packages\.config|paket\.lock)$/;

const baseName = (file: string) => path.posix.basename(file);
const readerOf = (file: string) => READERS.find(([name]) => name.test(baseName(file)))?.[1];

export type DependencyFileKind = "lockfile" | "manifest" | "unsupported";

export function dependencyFile(file: string): DependencyFileKind | null {
  if (/(?:^|\/)node_modules\//.test(file)) return null;
  const name = baseName(file);
  if (readerOf(file)) return "lockfile";
  if (MANIFESTS.some(([manifest]) => manifest.test(name))) return "manifest";
  return SCANNER_ONLY.test(name) || UNREADABLE.test(name) ? "unsupported" : null;
}

/** O osv-scanner lê o arquivo? */
export const scannerReads = (file: string): boolean =>
  readerOf(file) !== undefined || SCANNER_ONLY.test(baseName(file));

/** Lockfiles que respondem por um manifesto: na pasta dele ou acima (workspace). */
export function governingLockfiles(manifest: string, files: readonly string[]): string[] {
  const locks = MANIFESTS.find(([name]) => name.test(baseName(manifest)))?.[1];
  if (!locks) return [];
  const candidates = files.filter((file) => locks.test(baseName(file)));
  // `Directory.*.props` vale para os projetos das pastas abaixo, onde ficam os lockfiles deles.
  if (manifest.endsWith(".props")) return candidates;
  const directory = path.posix.dirname(manifest);
  return candidates.filter((file) => {
    const above = path.posix.dirname(file);
    return above === "." || above === directory || directory.startsWith(`${above}/`);
  });
}

const packageJson = z.object({
  dependencies: z.unknown().optional(),
  devDependencies: z.unknown().optional(),
  optionalDependencies: z.unknown().optional(),
});

/** A parte do manifesto que fala de dependências, para não avisar quando só o resto mudou. */
export function dependencyPart(manifest: string, content: string | null): string {
  if (content === null) return "";
  const name = baseName(manifest);
  if (name === "package.json") {
    try {
      return JSON.stringify(packageJson.parse(JSON.parse(content)));
    } catch {
      return content;
    }
  }
  if (/proj$|\.props$/.test(name)) {
    return (content.match(/<Package(?:Reference|Version)\b[^>]*>/g) ?? []).join("\n");
  }
  return content;
}

/** Lança se o conteúdo não está no formato esperado. */
export function readLockfile(file: string, content: string): LockfileContent {
  const reader = readerOf(file);
  if (!reader) throw new LockfileFormatError("Arquivo não suportado.");
  const text = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  // Conflito de merge por resolver.
  expectFormat(!/^<{7} /m.test(text));
  const { packages, complete } = reader(text);
  const unique = new Map(
    packages.map((item) => [[item.ecosystem, item.name, item.version].join("\0"), item]),
  );
  return { packages: [...unique.values()], complete };
}

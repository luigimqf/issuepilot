// Leitura dos arquivos de dependências (feature 013, P10). Os exemplos de fixtures/lockfiles foram gerados pelas
// ferramentas reais (npm, pnpm 7 a 9, yarn 1 e 4, uv, Poetry) ou reduzidos de projetos públicos (Cargo: ripgrep;
// Gemfile: sinatra-recipes; Composer: composer; NuGet: bitwarden/server). O nome não é o do lockfile para o
// GitHub não tomar as versões vulneráveis de exemplo por dependências nossas.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { dependencyFile, readLockfile } from "../src/security/lockfiles.js";

const fixture = (name: string) =>
  readFileSync(resolve(import.meta.dirname, "fixtures/lockfiles", name), "utf8");

const read = (path: string, content: string) => {
  const result = readLockfile(path, content);
  return {
    complete: result.complete,
    packages: result.packages.map((p) => `${p.ecosystem} ${p.name} ${p.version}`).sort(),
  };
};

const NPM = ["npm @sindresorhus/is 4.6.0", "npm left-pad 1.3.0", "npm minimist 1.2.0"];

describe("JavaScript: pacote de escopo e apelido entram; local e de Git ficam de fora", () => {
  it.each([
    ["package-lock.json", "npm-v1.json"],
    ["web/package-lock.json", "npm-v2.json"],
    ["npm-shrinkwrap.json", "npm-v3.json"],
    ["pnpm-lock.yaml", "pnpm-v5.txt"],
    ["pnpm-lock.yaml", "pnpm-v6.txt"],
    ["pnpm-lock.yaml", "pnpm-v9.txt"],
    ["yarn.lock", "yarn-classico.txt"],
    ["yarn.lock", "yarn-berry.txt"],
  ])("%s (%s)", (path, name) => {
    expect(read(path, fixture(name))).toEqual({ complete: true, packages: NPM });
    // No Windows o arquivo pode ter CRLF.
    expect(read(path, fixture(name).split("\n").join("\r\n")).packages).toEqual(NPM);
  });

  it("pnpm com dependência de par (peer) e npm v1 aninhado", () => {
    const six = "lockfileVersion: '6.0'\n\npackages:\n\n  /a@1.0.0(b@2.0.0):\n    dev: false\n";
    expect(read("pnpm-lock.yaml", six).packages).toEqual(["npm a 1.0.0"]);
    const five = "lockfileVersion: 5.4\n\npackages:\n\n  /@x/a/1.0.0_b@2.0.0:\n    dev: false\n";
    expect(read("pnpm-lock.yaml", five).packages).toEqual(["npm @x/a 1.0.0"]);
    const nested = JSON.stringify({
      lockfileVersion: 1,
      dependencies: { a: { version: "1.0.0", dependencies: { b: { version: "2.0.0" } } } },
    });
    expect(read("package-lock.json", nested).packages).toEqual(["npm a 1.0.0", "npm b 2.0.0"]);
  });
});

describe("outras linguagens", () => {
  it("Python: uv, Poetry e requirements fixado; o próprio projeto fica de fora", () => {
    const expected = ["PyPI jinja2 2.11.2", "PyPI markupsafe 3.0.4"];
    expect(read("uv.lock", fixture("uv.txt"))).toEqual({ complete: true, packages: expected });
    expect(read("poetry.lock", fixture("poetry.txt"))).toEqual({
      complete: true,
      packages: expected,
    });
    const requirements = [
      "# comentário",
      "--index-url https://pypi.org/simple",
      "Jinja2[i18n]==2.11.2 ; python_version > '3' \\",
      "    --hash=sha256:abc",
      "Markup_Safe===3.0.4  # fixado",
      "-r outro.txt",
      "",
    ].join("\n");
    expect(read("requirements.txt", requirements)).toEqual({
      complete: true,
      packages: ["PyPI jinja2 2.11.2", "PyPI markup-safe 3.0.4"],
    });
  });

  it("requirements sem todas as versões fixadas: lê as fixadas e avisa que está incompleto", () => {
    for (const loose of ["flask", "flask>=2", "flask==2.*"]) {
      expect(read("requirements-dev.txt", `jinja2==2.11.2\n${loose}\n`)).toEqual({
        complete: false,
        packages: ["PyPI jinja2 2.11.2"],
      });
    }
  });

  it("Go: require em bloco e em linha, replace e módulo local", () => {
    const mod = [
      "module github.com/acme/app",
      "",
      "go 1.22",
      "",
      "require github.com/spf13/pflag v1.0.5",
      "require (",
      "\tgolang.org/x/text v0.3.5 // indirect",
      "\tgithub.com/acme/local v0.0.0",
      "\tgithub.com/old/mod v1.0.0",
      ")",
      "replace github.com/acme/local => ../local",
      "replace (",
      "\tgithub.com/old/mod v1.0.0 => github.com/new/mod v1.2.0",
      ")",
    ].join("\n");
    expect(read("go.mod", mod)).toEqual({
      complete: true,
      packages: [
        "Go github.com/new/mod 1.2.0",
        "Go github.com/spf13/pflag 1.0.5",
        "Go golang.org/x/text 0.3.5",
      ],
    });
    // Antes do Go 1.17, o go.mod não lista as indiretas.
    expect(read("go.mod", mod.replace("go 1.22", "go 1.15")).complete).toBe(false);
  });

  it("Rust: só o que vem do registro", () => {
    expect(read("Cargo.lock", fixture("cargo.txt"))).toEqual({
      complete: true,
      packages: ["crates.io aho-corasick 1.1.2", "crates.io anyhow 1.0.79"],
    });
  });

  it("Ruby: só a seção GEM, sem a plataforma na versão", () => {
    const result = read("Gemfile.lock", fixture("gemfile.txt"));
    expect(result.complete).toBe(true);
    expect(result.packages).toContain("RubyGems nokogiri 1.14.3");
    expect(result.packages).toContain("RubyGems rack 3.2.9");
    const mixed = [
      "PATH",
      "  remote: .",
      "  specs:",
      "    meu (0.1.0)",
      "",
      "GEM",
      "  remote: https://rubygems.org/",
      "  specs:",
      "    nokogiri (1.15.2-x86_64-linux)",
      "      racc (~> 1.4)",
      "",
      "DEPENDENCIES",
      "  meu!",
    ].join("\n");
    expect(read("Gemfile.lock", mixed).packages).toEqual(["RubyGems nokogiri 1.15.2"]);
  });

  it("PHP e .NET", () => {
    const php = read("composer.lock", fixture("composer.json"));
    expect(php.complete).toBe(true);
    expect(php.packages).toContain("Packagist composer/ca-bundle 1.4.0");
    expect(php.packages).toHaveLength(3);
    const dotnet = read("src/packages.lock.json", fixture("nuget.json"));
    expect(dotnet.packages).toContain("NuGet AspNetCoreRateLimit 4.0.2");
    // Direct e Transitive; os do tipo Project são do próprio repositório.
    expect(dotnet.packages).toHaveLength(4);
  });
});

describe("o que não dá para ler", () => {
  it("conteúdo em formato inesperado é erro, nunca 'sem dependências'", () => {
    for (const path of [
      "package-lock.json",
      "pnpm-lock.yaml",
      "yarn.lock",
      "uv.lock",
      "poetry.lock",
      "Cargo.lock",
      "Gemfile.lock",
      "composer.lock",
      "packages.lock.json",
      "go.mod",
    ]) {
      expect(() => readLockfile(path, "<<<<<<< HEAD\nqualquer coisa\n"), path).toThrow();
      expect(() => readLockfile(path, "{}"), path).toThrow();
    }
  });

  it("classifica pelo nome do arquivo", () => {
    expect(dependencyFile("web/package-lock.json")).toBe("lockfile");
    expect(dependencyFile("requirements-dev.txt")).toBe("lockfile");
    expect(dependencyFile("package.json")).toBe("manifest");
    expect(dependencyFile("src/App.csproj")).toBe("manifest");
    for (const path of ["pom.xml", "app/build.gradle", "build.gradle.kts", "bun.lock", "Pipfile"]) {
      expect(dependencyFile(path), path).toBe("unsupported");
    }
    for (const path of ["src/pix.ts", "notas.txt", "node_modules/a/package.json"]) {
      expect(dependencyFile(path), path).toBeNull();
    }
  });
});

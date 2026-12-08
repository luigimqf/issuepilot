// Guarda do token de CLI na máquina do dev (ADR-0010): cofre do sistema por comando do SO, com arquivo de
// permissão restrita como alternativa.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createTokenStore,
  FallbackTokenStore,
  FileTokenStore,
  KeychainTokenStore,
  type CommandRunner,
  type TokenStore,
} from "../src/token-store/index.js";

const API_URL = "https://app.exemplo.test/api";
const TOKEN = `ipcli_${"t".repeat(43)}`;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ip-mcp-store-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("cofre em arquivo", () => {
  it("grava, lê e apaga o token", async () => {
    const store = new FileTokenStore(join(dir, "config"), API_URL);
    expect(await store.get()).toBeNull();
    await store.set(TOKEN);
    expect(await store.get()).toBe(TOKEN);
    const file = join(dir, "config", "credentials.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ apiUrl: API_URL, token: TOKEN });
    await store.clear();
    expect(existsSync(file)).toBe(false);
    expect(await store.get()).toBeNull();
    await store.clear();
  });

  it.skipIf(process.platform === "win32")(
    "arquivo só para o dono (0600) em pasta 0700",
    async () => {
      const store = new FileTokenStore(join(dir, "config"), API_URL);
      await store.set(TOKEN);
      expect(statSync(join(dir, "config", "credentials.json")).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, "config")).mode & 0o777).toBe(0o700);
    },
  );

  it("token gravado para outra API não é usado (nunca vai para outro servidor)", async () => {
    await new FileTokenStore(dir, API_URL).set(TOKEN);
    expect(await new FileTokenStore(dir, "https://outro.exemplo.test/api").get()).toBeNull();
  });

  it("arquivo corrompido conta como sem token", async () => {
    writeFileSync(join(dir, "credentials.json"), "{nao-e-json");
    expect(await new FileTokenStore(dir, API_URL).get()).toBeNull();
  });
});

interface Call {
  command: string;
  args: string[];
  stdin?: string;
}

function recorder(reply: (call: Call) => { code: number; stdout?: string }) {
  const calls: Call[] = [];
  const run: CommandRunner = async (command, args, stdin) => {
    const call = { command, args, stdin };
    calls.push(call);
    const result = reply(call);
    return { code: result.code, stdout: result.stdout ?? "" };
  };
  return { calls, run };
}

describe("cofre do sistema: comandos por plataforma", () => {
  const argvOf = (calls: Call[]) => calls.map((c) => [c.command, ...c.args].join(" ")).join("\n");

  it("macOS: Keychain pelo `security`, com o token só no stdin", async () => {
    const { calls, run } = recorder((call) =>
      call.args[0] === "find-generic-password" ? { code: 0, stdout: `${TOKEN}\n` } : { code: 0 },
    );
    const store = new KeychainTokenStore("darwin", API_URL, dir, run);
    await store.set(TOKEN);
    expect(calls[0]).toMatchObject({ command: "security", args: ["-i"] });
    expect(calls[0]!.stdin).toContain(TOKEN);
    expect(calls[0]!.stdin).toContain("add-generic-password");
    expect(await store.get()).toBe(TOKEN);
    expect(calls[1]!.args).toEqual([
      "find-generic-password",
      "-s",
      "issue-pilot",
      "-a",
      API_URL,
      "-w",
    ]);
    await store.clear();
    expect(calls[2]!.args.slice(0, 5)).toEqual([
      "delete-generic-password",
      "-s",
      "issue-pilot",
      "-a",
      API_URL,
    ]);
    expect(argvOf(calls)).not.toContain(TOKEN);
  });

  it("Linux: Secret Service pelo `secret-tool`, com o token só no stdin", async () => {
    const { calls, run } = recorder((call) =>
      call.args[0] === "lookup" ? { code: 0, stdout: TOKEN } : { code: 0 },
    );
    const store = new KeychainTokenStore("linux", API_URL, dir, run);
    await store.set(TOKEN);
    expect(calls[0]).toMatchObject({ command: "secret-tool", stdin: TOKEN });
    expect(calls[0]!.args).toEqual([
      "store",
      "--label=Issue-Pilot",
      "service",
      "issue-pilot",
      "account",
      API_URL,
    ]);
    expect(await store.get()).toBe(TOKEN);
    await store.clear();
    expect(calls[2]!.args).toEqual(["clear", "service", "issue-pilot", "account", API_URL]);
    expect(argvOf(calls)).not.toContain(TOKEN);
  });

  it("Windows: DPAPI pelo PowerShell, com o token só no stdin e o arquivo cifrado", async () => {
    const { calls, run } = recorder((call) =>
      call.stdin === TOKEN ? { code: 0, stdout: "Y2lmcmFkbw==\n" } : { code: 0, stdout: TOKEN },
    );
    const store = new KeychainTokenStore("win32", API_URL, dir, run);
    await store.set(TOKEN);
    expect(calls[0]!.command).toBe("powershell.exe");
    expect(calls[0]!.stdin).toBe(TOKEN);
    const saved = readFileSync(join(dir, "credentials.dpapi"), "utf8");
    expect(JSON.parse(saved)).toEqual({ apiUrl: API_URL, protected: "Y2lmcmFkbw==" });
    expect(saved).not.toContain(TOKEN);
    expect(await store.get()).toBe(TOKEN);
    expect(calls[1]!.stdin).toBe("Y2lmcmFkbw==");
    await store.clear();
    expect(existsSync(join(dir, "credentials.dpapi"))).toBe(false);
    expect(argvOf(calls)).not.toContain(TOKEN);
  });

  it("item ausente no cofre: sem token; comando que falha ao gravar: erro", async () => {
    const { run } = recorder(() => ({ code: 44 }));
    for (const platform of ["darwin", "linux"] as const) {
      const store = new KeychainTokenStore(platform, API_URL, dir, run);
      expect(await store.get()).toBeNull();
      await expect(store.set(TOKEN)).rejects.toThrow();
    }
  });

  it("plataforma sem cofre conhecido: erro ao gravar (o chamador cai para o arquivo)", async () => {
    const { run } = recorder(() => ({ code: 0 }));
    const store = new KeychainTokenStore("freebsd", API_URL, dir, run);
    await expect(store.set(TOKEN)).rejects.toThrow();
    expect(await store.get()).toBeNull();
  });
});

describe("cofre do sistema com o arquivo como alternativa", () => {
  const memory = (fail = false): TokenStore & { value: string | null } => ({
    value: null,
    async get() {
      if (fail) throw new Error("cofre indisponível");
      return this.value;
    },
    async set(token) {
      if (fail) throw new Error("cofre indisponível");
      this.value = token;
    },
    async clear() {
      if (fail) throw new Error("cofre indisponível");
      this.value = null;
    },
  });

  it("cofre disponível: o token fica só nele", async () => {
    const primary = memory();
    const file = new FileTokenStore(dir, API_URL);
    await file.set("ipcli_antigo");
    const store = new FallbackTokenStore(primary, file);
    await store.set(TOKEN);
    expect(primary.value).toBe(TOKEN);
    expect(await file.get()).toBeNull();
    expect(await store.get()).toBe(TOKEN);
  });

  it("cofre indisponível: grava e lê do arquivo", async () => {
    const file = new FileTokenStore(dir, API_URL);
    const store = new FallbackTokenStore(memory(true), file);
    await store.set(TOKEN);
    expect(await file.get()).toBe(TOKEN);
    expect(await store.get()).toBe(TOKEN);
    await store.clear();
    expect(await store.get()).toBeNull();
  });

  it("apaga dos dois", async () => {
    const primary = memory();
    const file = new FileTokenStore(dir, API_URL);
    primary.value = TOKEN;
    await file.set(TOKEN);
    await new FallbackTokenStore(primary, file).clear();
    expect(primary.value).toBeNull();
    expect(await file.get()).toBeNull();
  });
});

describe("escolha do cofre", () => {
  it("ISSUE_PILOT_TOKEN_STORE=file usa só o arquivo", async () => {
    const store = createTokenStore({ tokenStore: "file", configDir: dir, apiUrl: API_URL });
    expect(store).toBeInstanceOf(FileTokenStore);
  });

  it("keychain (padrão) usa o cofre do sistema com o arquivo como alternativa", async () => {
    const store = createTokenStore({ tokenStore: "keychain", configDir: dir, apiUrl: API_URL });
    expect(store).toBeInstanceOf(FallbackTokenStore);
  });

  it.runIf(process.platform === "win32")(
    "Windows de verdade: o DPAPI cifra, decifra e apaga",
    async () => {
      const store = new KeychainTokenStore("win32", API_URL, dir);
      await store.set(TOKEN);
      const saved = readFileSync(join(dir, "credentials.dpapi"), "utf8");
      expect(saved).not.toContain(TOKEN);
      expect(await store.get()).toBe(TOKEN);
      await store.clear();
      expect(await store.get()).toBeNull();
    },
    30_000,
  );
});

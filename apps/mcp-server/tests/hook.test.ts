// Hook `PreToolUse` do plugin (feature 013, Q11): o que conta como push ou abertura de PR, e a decisão.
import { GATE_MESSAGES } from "@issue-pilot/contracts";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ApiRequestError, ApiUnavailableError } from "../src/api-client.js";
import { findPublications } from "../src/hook/command.js";
import { decideHook, type HookDeps } from "../src/hook/decide.js";

const CWD = "/repos/payments";

describe("detecção na linha de comando", () => {
  const found = (command: string) => findPublications(command, CWD);

  it.each([
    ["git push", { dir: CWD, refs: [] }],
    ["git push -u origin feat/PAG-42", { dir: CWD, refs: ["feat/PAG-42"] }],
    ["git push origin HEAD:feat/PAG-42", { dir: CWD, refs: ["HEAD", "feat/PAG-42"] }],
    ["git push origin +refs/heads/feat/PAG-42", { dir: CWD, refs: ["feat/PAG-42"] }],
    ["git.exe push", { dir: CWD, refs: [] }],
    ['git -C "/outro repo" push', { dir: path.resolve("/outro repo"), refs: [] }],
    ["git -c http.proxy=x --no-pager push origin main", { dir: CWD, refs: ["main"] }],
    ["cd sub && git push", { dir: path.resolve(CWD, "sub"), refs: [] }],
    ["pnpm test; git push", { dir: CWD, refs: [] }],
    ["GIT_SSH_COMMAND=ssh git push", { dir: CWD, refs: [] }],
    ["(git push)", { dir: CWD, refs: [] }],
    ["echo $(git push)", { dir: CWD, refs: [] }],
    ['bash -c "git push origin x"', { dir: CWD, refs: ["x"] }],
    ["powershell -Command 'git push'", { dir: CWD, refs: [] }],
    ["& git push", { dir: CWD, refs: [] }],
    ["gh pr create --draft --head feat/PAG-42", { dir: CWD, refs: ["feat/PAG-42"] }],
    ["gh pr create --fill", { dir: CWD, refs: [] }],
    ["gh api repos/acme/payments/pulls -f title=x", { dir: CWD, refs: [] }],
  ])("%s", (command, expected) => {
    expect(found(command)).toEqual([expect.objectContaining(expected)]);
  });

  it.runIf(process.platform === "win32")("caminho do Git Bash vira o do Windows", () => {
    expect(found("cd /d/repos/payments && git push")[0]!.dir.toUpperCase()).toBe(
      "D:\\REPOS\\PAYMENTS",
    );
  });

  it("push de todas as branches", () => {
    expect(found("git push --all origin")).toEqual([expect.objectContaining({ all: true })]);
    expect(found("git push --mirror")).toEqual([expect.objectContaining({ all: true })]);
  });

  it.each([
    "git status",
    "git stash push -m x",
    'git commit -m "git push depois"',
    "echo 'git push'",
    "git log --grep push",
    "gh pr view 12",
    "gh pr list",
    "gh api repos/acme/payments/pulls",
    "pnpm push",
    "cat <<'EOF' > notas.md\ngit push\nEOF",
    "# git push",
    "",
  ])("não é: %s", (command) => {
    expect(found(command)).toEqual([]);
  });
});

describe("decisão", () => {
  const BRANCH = "feat/PAG-42-pix";
  type Status = Awaited<ReturnType<HookDeps["status"]>>;
  const status = (over: Partial<Status> = {}): Status => ({
    state: "implementing",
    gateIteration: 1,
    branchName: BRANCH,
    ...over,
  });

  const run = async (
    command: string,
    options: {
      branch?: string | null;
      branches?: string[];
      status?: (key: string) => Promise<Status>;
      hasSpec?: boolean;
      tool?: string;
    } = {},
  ) => {
    const asked: string[] = [];
    const result = await decideHook(
      {
        hook_event_name: "PreToolUse",
        cwd: CWD,
        tool_name: options.tool ?? "Bash",
        tool_input: { command },
      },
      {
        currentBranch: async () => (options.branch === undefined ? BRANCH : options.branch),
        localBranches: async () => options.branches ?? [],
        hasLocalSpec: async () => options.hasSpec ?? true,
        status: async (key) => {
          asked.push(key);
          return (options.status ?? (async () => status()))(key);
        },
      },
    );
    return { result, asked };
  };

  it("comando comum ou outra ferramenta: libera sem consultar nada", async () => {
    expect(await run("git status")).toEqual({ result: null, asked: [] });
    expect(await run("git push", { tool: "Read" })).toEqual({ result: null, asked: [] });
    expect(await decideHook(null, {} as HookDeps)).toBeNull();
    expect(await decideHook({ tool_name: "Bash" }, {} as HookDeps)).toBeNull();
  });

  it.each([
    ["implementing", 1, 2],
    ["quality_check", 2, 2],
    ["escalated", 3, 3],
    ["spec_review", 0, 1],
  ] as const)("em %s bloqueia citando a iteração", async (state, gateIteration, shown) => {
    const { result, asked } = await run("git push", {
      status: async () => status({ state, gateIteration }),
    });
    expect(result).toBe(GATE_MESSAGES.pushBlocked(shown));
    expect(asked).toEqual(["PAG-42"]);
  });

  it.each(["impl_review", "pr_draft", "in_code_review", "done"] as const)(
    "em %s libera",
    async (state) => {
      expect((await run("git push", { status: async () => status({ state }) })).result).toBeNull();
    },
  );

  it("também no PowerShell, pela referência do comando e pelo --head do PR", async () => {
    const blocked = GATE_MESSAGES.pushBlocked(2);
    expect((await run("git push", { tool: "PowerShell" })).result).toBe(blocked);
    const onMain = { branch: "main" };
    expect((await run(`git push origin ${BRANCH}`, onMain)).result).toBe(blocked);
    expect((await run(`gh pr create --head ${BRANCH}`, onMain)).result).toBe(blocked);
    expect((await run("git push --all", { ...onMain, branches: ["main", BRANCH] })).result).toBe(
      blocked,
    );
  });

  it("pasta que não dá para resolver (variável do shell): vale a pasta da sessão", async () => {
    const result = await decideHook(
      { cwd: CWD, tool_name: "Bash", tool_input: { command: 'cd "$REPO" && git push' } },
      {
        currentBranch: async (dir) => (dir === CWD ? BRANCH : null),
        localBranches: async () => [],
        hasLocalSpec: async () => true,
        status: async () => status(),
      },
    );
    expect(result).toBe(GATE_MESSAGES.pushBlocked(2));
  });

  it("branch que não é de tarefa, ou que a tarefa não usa: libera", async () => {
    expect(await run("git push", { branch: "main" })).toEqual({ result: null, asked: [] });
    expect(await run("git push", { branch: null })).toEqual({ result: null, asked: [] });
    const other = await run("git push", {
      branch: "spike/PAG-42-teste",
      status: async () => status(),
    });
    expect(other.result).toBeNull();
    const none = await run("git push", { status: async () => status({ branchName: null }) });
    expect(none.result).toBeNull();
  });

  it("chave em minúsculas na branch: consulta a tarefa certa", async () => {
    const branch = "ana/pag-42-pix";
    const { result, asked } = await run("git push", {
      branch,
      status: async () => status({ branchName: branch }),
    });
    expect(asked).toEqual(["PAG-42"]);
    expect(result).toBe(GATE_MESSAGES.pushBlocked(2));
  });

  it("tarefa que o servidor não conhece (404): libera", async () => {
    const notFound = async () => {
      throw new ApiRequestError(404, "NOT_FOUND", "Tarefa não encontrada.");
    };
    expect((await run("git push", { status: notFound })).result).toBeNull();
  });

  it("sem resposta do servidor ou sem login: bloqueia só se a spec da tarefa está no repositório", async () => {
    for (const error of [
      new ApiUnavailableError(),
      new ApiRequestError(401, "TOKEN_EXPIRED", "x"),
      new Error("sem login"),
    ]) {
      const fails = async () => {
        throw error;
      };
      expect((await run("git push", { status: fails })).result).toBe(
        GATE_MESSAGES.pushUnverified("PAG-42"),
      );
      expect((await run("git push", { status: fails, hasSpec: false })).result).toBeNull();
    }
  });
});

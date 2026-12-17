// Hook `PreToolUse` do plugin (feature 013, Q11): o que conta como push ou abertura de PR, e a decisão.
import { GATE_MESSAGES } from "@issue-pilot/contracts";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ApiRequestError, ApiUnavailableError } from "../src/api-client.js";
import { findPublications } from "../src/hook/command.js";
import { decideHook, HOOK_DEADLINES_MS, type HookDeps } from "../src/hook/decide.js";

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
    ["gh -R acme/payments pr create --fill", { dir: CWD, refs: [] }],
    ["gh --repo=acme/payments pr create --fill", { dir: CWD, refs: [] }],
    ["git push origin @", { dir: CWD, refs: ["HEAD"] }],
    ["git push origin @:feat/PAG-42", { dir: CWD, refs: ["HEAD", "feat/PAG-42"] }],
    // O valor só existe quando o shell roda: conta como a branch atual.
    ['git push -u origin "$(git rev-parse --abbrev-ref HEAD)"', { dir: CWD, refs: ["HEAD"] }],
    ['git push origin "$BRANCH"', { dir: CWD, refs: ["HEAD"] }],
    ["git push origin $env:BRANCH", { dir: CWD, refs: ["HEAD", "BRANCH"] }],
    ['git push origin "HEAD:refs/heads/$BRANCH"', { dir: CWD, refs: ["HEAD", "HEAD"] }],
    ['git push origin "`git branch --show-current`"', { dir: CWD, refs: ["HEAD"] }],
    ["timeout 60 git push", { dir: CWD, refs: [] }],
    ["env -i PATH=/bin git push", { dir: CWD, refs: [] }],
    ["sudo -u ana nice -n 10 git push origin x", { dir: CWD, refs: ["x"] }],
    ["for i in 1 2 3; do git push && break; done", { dir: CWD, refs: [] }],
    ["if ! git push; then exit 1; fi", { dir: CWD, refs: [] }],
    ["git push \\\n  origin feat/PAG-42", { dir: CWD, refs: ["feat/PAG-42"] }],
    ["git push \\\r\n  origin feat/PAG-42", { dir: CWD, refs: ["feat/PAG-42"] }],
    ["git push `\n  origin feat/PAG-42", { dir: CWD, refs: ["feat/PAG-42"] }],
    ["# nota \\\ngit push", { dir: CWD, refs: [] }],
    ["x=`git rev-parse HEAD `\ngit push", { dir: CWD, refs: [] }],
    // Redirecionamento não é argumento do comando.
    ["git push origin 2>&1", { dir: CWD, refs: [] }],
    ["git push origin 2>&1 | tail -5", { dir: CWD, refs: [] }],
    ["git push > out.log", { dir: CWD, refs: [] }],
    ["git push origin >>out.log 2> err.txt", { dir: CWD, refs: [] }],
    ["git push origin &> out.log", { dir: CWD, refs: [] }],
    ["git push origin *> $null", { dir: CWD, refs: [], all: false }],
    ["git push >| out.log origin feat/PAG-42", { dir: CWD, refs: ["feat/PAG-42"] }],
    ["2>&1 git push origin feat/PAG-42 < /dev/null", { dir: CWD, refs: ["feat/PAG-42"] }],
    ["git push origin v2>out.log", { dir: CWD, refs: ["v2"] }],
    ['git push -o "a > b" origin x', { dir: CWD, refs: ["x"] }],
    // No `gh api`, `-H` é um cabeçalho HTTP, e a branch vem no campo `head`.
    ['gh api -H "Accept: application/json" repos/a/b/pulls -f title=x', { dir: CWD, refs: [] }],
    [
      "gh api repos/a/b/pulls -f head=feat/PAG-42 -f base=main",
      { dir: CWD, refs: ["feat/PAG-42"] },
    ],
    [
      "gh api repos/a/b/pulls --raw-field=head=ana:feat/PAG-42",
      { dir: CWD, refs: ["feat/PAG-42"] },
    ],
    ["gh pr create -H feat/PAG-42", { dir: CWD, refs: ["feat/PAG-42"] }],
    // Shell dentro do shell.
    ['bash -ec "git push origin x"', { dir: CWD, refs: ["x"] }],
    ["bash -euo pipefail -c 'git push origin x'", { dir: CWD, refs: ["x"] }],
    ['bash -c "git push origin \\"feat/PAG-42\\""', { dir: CWD, refs: ["feat/PAG-42"] }],
    ["cmd /c git push", { dir: CWD, refs: [] }],
    ["cmd //c git push", { dir: CWD, refs: [] }],
    ['powershell -exec bypass -c "git push origin x"', { dir: CWD, refs: ["x"] }],
    ['pwsh -NoProfile -Comm "git push origin x"', { dir: CWD, refs: ["x"] }],
    ["eval git push origin x", { dir: CWD, refs: ["x"] }],
    ["eval 'git push origin x'", { dir: CWD, refs: ["x"] }],
    ["Invoke-Expression 'git push'", { dir: CWD, refs: [] }],
    ["iex 'git push'", { dir: CWD, refs: [] }],
    // `<<<` e `<<` entre aspas não abrem heredoc; sem o fechamento, também não.
    ["grep x <<<abc\ngit push origin x", { dir: CWD, refs: ["x"] }],
    ['echo "a <<EOF"\ngit push origin x', { dir: CWD, refs: ["x"] }],
    ["echo 'a <<EOF'\ngit push origin x", { dir: CWD, refs: ["x"] }],
    ["echo $((1<<n))\ngit push origin x", { dir: CWD, refs: ["x"] }],
    ["cat <<EOF > a.md\nit's\nEOF\ngit push origin x", { dir: CWD, refs: ["x"] }],
    [
      'git commit -m "$(cat <<\'EOF\'\nfix: it\'s "isso"\nEOF\n)" && git push origin x',
      { dir: CWD, refs: ["x"] },
    ],
    // Commit da branch, e a forma curta da referência.
    ["git push origin feat/PAG-42~0:wip", { dir: CWD, refs: ["feat/PAG-42", "wip"] }],
    ["git push origin HEAD^:wip", { dir: CWD, refs: ["HEAD", "wip"] }],
    ["git push origin heads/feat/PAG-42", { dir: CWD, refs: ["feat/PAG-42"] }],
    ["git push --tags origin feat/PAG-42", { dir: CWD, refs: ["feat/PAG-42"] }],
    ["git push --follow-tags", { dir: CWD, refs: [] }],
    ["git push --repo origin", { dir: CWD, refs: [] }],
    ["git push origin :velha feat/PAG-42", { dir: CWD, refs: ["feat/PAG-42"] }],
    [
      "gh api graphql -f query='mutation { createPullRequest(input: {headRefName: \"feat/PAG-42\"}) { clientMutationId } }'",
      { dir: CWD, refs: ["feat/PAG-42"] },
    ],
    [
      "gh api graphql -f query='mutation($h: String!) { createPullRequest(input: {headRefName: $h}) { id } }' -f h=x",
      { dir: CWD, refs: [] },
    ],
  ])("%s", (command, expected) => {
    expect(found(command)).toEqual([expect.objectContaining(expected)]);
  });

  it("no PowerShell, a barra invertida não é escape e a crase é", () => {
    const inPowerShell = (command: string) => findPublications(command, CWD, "powershell");
    for (const command of [
      'Set-Location "C:\\repos\\"; git push origin x',
      'Write-Output "diz `"oi`""; git push origin x',
      "git commit -m @'\nfix: it's\n'@; git push origin x",
    ]) {
      expect(inPowerShell(command), command).toEqual([expect.objectContaining({ refs: ["x"] })]);
    }
    expect(inPowerShell("git commit -m @'\nit's\ngit push\n'@")).toEqual([]);
  });

  it.runIf(process.platform === "win32")("caminho do Git Bash vira o do Windows", () => {
    expect(found("cd /d/repos/payments && git push")[0]!.dir.toUpperCase()).toBe(
      "D:\\REPOS\\PAYMENTS",
    );
  });

  it("push de todas as branches", () => {
    expect(found("git push --all origin")).toEqual([expect.objectContaining({ all: true })]);
    expect(found("git push --mirror")).toEqual([expect.objectContaining({ all: true })]);
    // `:` sozinho sobe todas as que já existem no remoto.
    expect(found("git push origin :")).toEqual([expect.objectContaining({ all: true })]);
    expect(found("git push origin 'refs/heads/*:refs/heads/*'")).toEqual([
      expect.objectContaining({ all: true }),
    ]);
  });

  it.each([
    "git status",
    "git stash push -m x",
    'git commit -m "git push depois"',
    "echo 'git push'",
    "git log --grep push",
    "gh pr view 12",
    "gh pr list",
    "gh -R acme/payments pr list",
    "command -v git",
    "timeout 60 git fetch",
    "gh api repos/acme/payments/pulls",
    "pnpm push",
    "cat <<'EOF' > notas.md\ngit push\nEOF",
    "echo x > git push",
    'gh api -H "Accept: application/json" repos/a/b/pulls',
    "# git push",
    "",
    // Não publica a branch: só as tags, ou a remoção de uma branch do remoto.
    "git push --tags",
    "git push origin --tags",
    "git push origin --delete feat/PAG-42",
    "git push -d origin feat/PAG-42",
    "git push origin :feat/PAG-42",
    "gh api graphql -f query='{ viewer { login } }'",
    "cat <<'EOF'\nit's\ngit push\nEOF",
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
      hasSpec?: boolean | ((key: string, branch: string) => boolean);
      tool?: string;
      input?: Record<string, unknown>;
    } = {},
  ) => {
    const asked: string[] = [];
    const result = await decideHook(
      {
        hook_event_name: "PreToolUse",
        cwd: CWD,
        tool_name: options.tool ?? "Bash",
        tool_input: options.input ?? { command },
      },
      {
        currentBranch: async () => (options.branch === undefined ? BRANCH : options.branch),
        localBranches: async () => options.branches ?? [],
        hasLocalSpec: async (_dir, key, branch) =>
          typeof options.hasSpec === "function"
            ? options.hasSpec(key, branch)
            : (options.hasSpec ?? true),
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

  it("branch que vem de uma expressão do shell: confere a atual", async () => {
    for (const command of [
      'git push -u origin "$(git rev-parse --abbrev-ref HEAD)"',
      'git push origin "$BRANCH"',
      "git push origin @",
    ]) {
      expect((await run(command)).result, command).toBe(GATE_MESSAGES.pushBlocked(2));
      expect((await run(command, { branch: "main" })).result, command).toBeNull();
    }
  });

  it("redirecionamento e cabeçalho do gh não escondem a branch", async () => {
    for (const command of [
      "git push origin 2>&1",
      "git push > out.log",
      `gh api -H "Accept: application/json" repos/a/b/pulls -f head=${BRANCH} -f base=main`,
    ]) {
      expect((await run(command)).result, command).toBe(GATE_MESSAGES.pushBlocked(2));
    }
    const fromMain = `gh api repos/a/b/pulls -f head=${BRANCH} -f base=main`;
    expect((await run(fromMain, { branch: "main" })).result).toBe(GATE_MESSAGES.pushBlocked(2));
  });

  it("chave depois de sublinhado: acha a tarefa, e o projeto com sublinhado na chave também", async () => {
    const known = (key: string, branch: string) => async (asked: string) => {
      if (asked === key) return status({ branchName: branch });
      throw new ApiRequestError(404, "NOT_FOUND", "Tarefa não encontrada.");
    };
    for (const [key, branch] of [
      ["PAG-42", "feat_PAG-42"],
      ["PAG-42", "ana/fix_pag-42"],
      ["MEU_PROJ-7", "feat_MEU_PROJ-7-pix"],
    ] as const) {
      const { result } = await run("git push", { branch, status: known(key, branch) });
      expect(result, branch).toBe(GATE_MESSAGES.pushBlocked(2));
    }
  });

  it("várias branches: consulta as tarefas ao mesmo tempo, uma vez cada", async () => {
    let open = 0;
    let most = 0;
    const { result, asked } = await run("git push --all", {
      branches: ["feat/PAG-1", "feat/PAG-2", "feat/PAG-2-b", BRANCH],
      status: async () => {
        open += 1;
        most = Math.max(most, open);
        await new Promise((resolve) => setTimeout(resolve, 5));
        open -= 1;
        return status();
      },
    });
    expect(result).toBe(GATE_MESSAGES.pushBlocked(2));
    expect([...asked].sort()).toEqual(["PAG-1", "PAG-2", "PAG-42"]);
    expect(most).toBe(3);
  });

  it("a spec local é procurada junto com a consulta ao servidor, para caber no prazo", async () => {
    const order: string[] = [];
    const result = await decideHook(
      { cwd: CWD, tool_name: "Bash", tool_input: { command: "cd sub && git push" } },
      {
        currentBranch: async () => BRANCH,
        localBranches: async () => [],
        hasLocalSpec: async () => {
          order.push("spec");
          return true;
        },
        status: async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          order.push("status");
          throw new ApiUnavailableError();
        },
      },
    );
    expect(result).toBe(GATE_MESSAGES.pushUnverified("PAG-42"));
    expect(order).toEqual(["spec", "spec", "status"]);
  });

  it("os prazos somados cabem no do hooks.json, com folga para o processo subir", () => {
    const hooks = JSON.parse(
      readFileSync(path.resolve(import.meta.dirname, "../../../plugin/hooks/hooks.json"), "utf8"),
    ) as { hooks: { PreToolUse: Array<{ hooks: Array<{ timeout: number }> }> } };
    const limit = hooks.hooks.PreToolUse[0]!.hooks[0]!.timeout * 1_000;
    const { git, status } = HOOK_DEADLINES_MS;
    // A branch atual; depois, o servidor e a spec local (duas leituras do Git) ao mesmo tempo.
    expect(git + Math.max(status, 2 * git)).toBeLessThanOrEqual(limit - 3_000);
  });

  it("PR ou gravação na branch por um MCP server do GitHub", async () => {
    const blocked = GATE_MESSAGES.pushBlocked(2);
    const onMain = { branch: "main" };
    const pr = { tool: "mcp__github__create_pull_request" };
    expect((await run("", { ...onMain, ...pr, input: { head: BRANCH } })).result).toBe(blocked);
    const fork = { head: `acme:${BRANCH}` };
    expect((await run("", { ...onMain, ...pr, input: fork })).result).toBe(blocked);
    for (const name of ["push_files", "create_or_update_file", "delete_file"]) {
      const tool = `mcp__plugin_github_github__${name}`;
      expect((await run("", { ...onMain, tool, input: { branch: BRANCH } })).result).toBe(blocked);
      expect(await run("", { tool, input: { branch: "main" } })).toEqual({
        result: null,
        asked: [],
      });
    }
    const other = { tool: "mcp__github__get_file_contents", input: { branch: BRANCH } };
    expect(await run("", other)).toEqual({ result: null, asked: [] });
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
      // Fora da branch da tarefa, a spec só existe no commit dela.
      const { result } = await run(`git push origin ${BRANCH}`, {
        branch: "main",
        status: fails,
        hasSpec: (key, branch) => key === "PAG-42" && branch === BRANCH,
      });
      expect(result).toBe(GATE_MESSAGES.pushUnverified("PAG-42"));
    }
  });
});

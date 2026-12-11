import { expect, test } from "@playwright/test";
import { CliSession } from "../support/mcp-client.js";

// O MCP server compilado sobe por stdio, como o plugin o inicia (feature 007; a 008 acrescentou `get_config_health` e `create_claude_md_draft`).

const TOOLS = [
  "add_issue_comment",
  "approve_checkpoint",
  "check_rule_conflict",
  "create_claude_md_draft",
  "get_config_health",
  "get_issue",
  "get_issue_context",
  "get_issue_status",
  "get_rules",
  "list_issues",
  "login_start",
  "login_wait",
  "open_pull_request",
  "record_gate_result",
  "restore_spec",
  "save_spec",
  "search_knowledge",
  "transition_issue",
];

test("o MCP server responde por stdio e registra as dezoito ferramentas", async () => {
  const cli = await CliSession.start();
  try {
    expect(cli.serverInfo()?.name).toBe("issue-pilot");
    expect(await cli.toolNames()).toEqual(TOOLS);
  } finally {
    await cli.close();
  }
});

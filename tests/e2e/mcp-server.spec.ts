import { expect, test } from "@playwright/test";
import { CliSession } from "../support/mcp-client.js";

// O MCP server compilado sobe por stdio, como o plugin o inicia (feature 007).

const TOOLS = [
  "add_issue_comment",
  "check_rule_conflict",
  "get_issue_context",
  "get_rules",
  "list_issues",
  "login_start",
  "login_wait",
  "open_pull_request",
  "record_gate_result",
  "save_spec",
  "search_knowledge",
  "transition_issue",
];

test("o MCP server responde por stdio e registra as doze ferramentas", async () => {
  const cli = await CliSession.start();
  try {
    expect(cli.serverInfo()?.name).toBe("issue-pilot");
    expect(await cli.toolNames()).toEqual(TOOLS);
  } finally {
    await cli.close();
  }
});

import { expect, test } from "@playwright/test";
import { CliSession } from "../support/mcp-client.js";

// O MCP server compilado sobe por stdio, como o plugin o inicia (feature 007; a 008 acrescentou `get_config_health` e `create_claude_md_draft`; a 012, `submit_feedback` e `request_override`; a 013, as quatro da implementação e dos gates).

const TOOLS = [
  "add_issue_comment",
  "approve_checkpoint",
  "check_rule_conflict",
  "complete_plan_task",
  "create_claude_md_draft",
  "get_config_health",
  "get_issue",
  "get_issue_context",
  "get_issue_status",
  "get_pull_request_context",
  "get_rules",
  "list_issues",
  "login_start",
  "login_wait",
  "open_pull_request",
  "record_gate_result",
  "request_override",
  "restore_spec",
  "run_security_scan",
  "save_spec",
  "search_knowledge",
  "start_implementation",
  "start_quality_gates",
  "submit_feedback",
  "transition_issue",
];

test("o MCP server responde por stdio e registra as 25 ferramentas", async () => {
  const cli = await CliSession.start();
  try {
    expect(cli.serverInfo()?.name).toBe("issue-pilot");
    expect(await cli.toolNames()).toEqual(TOOLS);
  } finally {
    await cli.close();
  }
});

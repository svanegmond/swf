/**
 * Every built-in operation: the agent's tool and the browser's method of the same name. The browser, the drills and the
 * supervisor call a method only by one of these names, so renaming or deleting an operation is a compile error at each
 * caller. test/operation-surface.test.ts fails until this list equals the operations a booted factory serves. Module
 * operations (harness_engineering/) are not here; INTEGRATION_OPERATION_NAMES lists the few a shipped caller names.
 */
export const OPERATION_NAMES = [
  // factory
  "agent_get", "config_delete", "config_describe", "config_get", "config_set", "context_compact", "context_info",
  "conversation_archive", "conversation_branch", "conversation_branches", "conversation_send", "entries_list", "entries_summary",
  "factory_reload", "factory_status", "harness_list", "inbox_list", "inbox_withdraw", "models_catalog", "prompt_read", "prompt_write",
  "prompts_list", "prompts_reset", "prompts_set", "session_new", "skills_list", "skills_read", "snippets_delete",
  "snippets_get", "snippets_list", "snippets_set", "surface_push", "tasks_list", "traces_report", "workspace_delete",
  "workspace_git_diff", "workspace_git_status", "workspace_list", "workspace_read", "workspace_upload", "workspace_write",
  // subagent
  "background_send", "background_spawn", "background_status", "background_stop", "subagent_run",
  // cron
  "cron_delete", "cron_history", "cron_run", "cron_set", "cron_status",
  // pages
  "pages_create", "pages_delete", "pages_list", "pages_mkdir", "pages_read", "pages_update",
  // team
  "room_close", "room_list", "room_read", "room_rename", "team_agents", "team_answer", "team_ask", "team_members",
  "team_reset", "team_send", "team_state", "team_status",
] as const;

export type OperationName = (typeof OPERATION_NAMES)[number];

/** Operations of shipped integrations/ modules that the browser calls. They exist only where the module is installed. */
export const INTEGRATION_OPERATION_NAMES = ["mcp_connect"] as const;

export type IntegrationOperationName = (typeof INTEGRATION_OPERATION_NAMES)[number];

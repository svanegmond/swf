/**
 * Every built-in operation: the agent's tool and the browser's method of the same name. The browser, the tests and the
 * supervisor call a method only by one of these names, so renaming or deleting an operation is a compile error at each
 * caller. Nothing checks the list against the operations a booted factory serves; `python3 docs/repo-map/proof/lists.py
 * operation-names` prints them, so compare when adding or removing one. Module operations (harness_engineering/) are not here;
 * INTEGRATION_OPERATION_NAMES lists the few a shipped caller names.
 */
const OPERATION_NAMES = [
  // factory
  "agent_get", "bar_mark", "config_delete", "config_describe", "config_get", "config_set", "context_compact", "context_info",
  "collection_act", "collection_changed", "collection_read", "collections_list", "conversation_archive", "conversation_branch", "conversation_branches", "conversation_rewrite", "conversation_run", "conversation_send", "entries_list", "entries_summary",
  "factory_reload", "factory_status", "harness_list", "inbox_list", "inbox_withdraw", "models_catalog", "operations_list",
  "prompts_list", "prompts_reset", "prompts_set", "session_new", "skills_list", "skills_read", "snippets_delete",
  "snippets_get", "snippets_list", "snippets_set", "surface_push", "tasks_list", "traces_report", "workspace_delete",
  "workspace_git_diff", "workspace_git_status", "workspace_list", "workspace_read", "workspace_upload", "workspace_write",
  // subagent
  "helper_send", "helper_start", "helper_stop",
  // cron
  "cron_delete", "cron_history", "cron_report", "cron_run", "cron_set", "cron_status",
  // pages
  "pages_create", "pages_delete", "pages_list", "pages_mkdir", "pages_read", "pages_update",
  // team
  "room_close", "room_list", "room_read", "room_rename", "team_agents", "team_answer", "team_ask", "team_members",
  "team_posts", "team_reset", "team_seen", "team_send", "team_state", "team_status",
] as const;

export type OperationName = (typeof OPERATION_NAMES)[number];

/** Operations of shipped integrations/ modules that the browser calls. They exist only where the module is installed. */
const INTEGRATION_OPERATION_NAMES = ["remote_mcp_connect"] as const;

export type IntegrationOperationName = (typeof INTEGRATION_OPERATION_NAMES)[number];

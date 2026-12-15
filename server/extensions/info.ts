/** What each extension is for, shown on the Harness cards. Extensions in harness_engineering/ describe themselves. */
export const EXTENSION_INFO: Record<string, { title: string; description: string }> = {
  factory: { title: "Factory", description: "The agent's identity, mission and workspace from the swf install, then the workspace's SYSTEM_PROMPT.md, then enabled snippets. Its tools let the agent do anything you can do in this interface: settings, cron, the UI, context, usage, sessions and restarts. Always on." },
  "coding-tools": { title: "Coding tools", description: "pi's default tools: read, write, edit and bash, in the agent's workspace. Switch them off and the agent can no longer touch files or run commands." },
  pages: { title: "Pages", description: "The agent keeps the list of folders and pages on the left current: it can list, read, create, update and delete markdown pages." },
  team: { title: "Team", description: "Shared team and conversation prompt layers, plus Lead's instructions, and the rooms and team tools. On by default; set settings.extensions.team to false to remove them. Prompt sections render only with a non-empty roster." },
  cron: { title: "Cron", description: "The scheduled-job capability: one durable scheduler sends configured job prompts on schedule and survives restarts. An empty job list does not disable this extension; set settings.extensions.cron to false to remove its tools and stop scheduled jobs." },
  subagent: { title: "Subagents", description: "The agent can delegate a task to a cheaper subagent and get its answer back, or keep named subagents working in the background, with the child's transcript shown under the call." },
};

export const BUILT_IN_EXTENSIONS: ReadonlySet<string> = new Set(Object.keys(EXTENSION_INFO));

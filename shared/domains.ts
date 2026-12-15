/** Config domains under `.swf/`. One list for server, agent tools, and the client refresh loop. */
export const DOMAINS = ["settings", "cron", "ui"] as const;
export type Domain = (typeof DOMAINS)[number];

/** The file under the factory root that holds each domain. */
export const DOMAIN_FILES: Record<Domain, string> = {
  settings: ".swf/settings.json",
  cron: ".swf/cron.json",
  ui: ".swf/ui.json",
};

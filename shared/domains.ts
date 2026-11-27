/** Config domains under `.swf/`. One list for server, agent tools, and the client refresh loop. */
export const DOMAINS = ["settings", "cron", "themes", "ui"] as const;
export type Domain = (typeof DOMAINS)[number];

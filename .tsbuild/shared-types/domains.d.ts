/** Config domains under `.swf/`. One list for server, agent tools, and the client refresh loop. */
export declare const DOMAINS: readonly ["settings", "cron", "ui"];
export type Domain = (typeof DOMAINS)[number];
/** The file under the factory root that holds each domain. */
export declare const DOMAIN_FILES: Record<Domain, string>;

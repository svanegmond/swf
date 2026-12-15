/** How queued follow-up submissions drain at turn start. settings.followUpMode accepts only these. */
export declare const QUEUE_MODES: readonly ["all", "one-at-a-time"];
export type QueueMode = (typeof QUEUE_MODES)[number];

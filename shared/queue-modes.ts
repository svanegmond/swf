/** How queued follow-up submissions drain at turn start. settings.followUpMode accepts only these. */
export const QUEUE_MODES = ["all", "one-at-a-time"] as const;
export type QueueMode = (typeof QUEUE_MODES)[number];

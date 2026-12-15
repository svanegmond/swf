/** What a queued follow-up does after a failed run. settings.afterFailedRun accepts only these. */
export const AFTER_FAILED_RUN = ["keep", "continue", "withdraw"] as const;
export type AfterFailedRun = (typeof AFTER_FAILED_RUN)[number];

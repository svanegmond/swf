/** What a queued follow-up does after a failed run. settings.afterFailedRun accepts only these. */
export declare const AFTER_FAILED_RUN: readonly ["keep", "continue", "withdraw"];
export type AfterFailedRun = (typeof AFTER_FAILED_RUN)[number];

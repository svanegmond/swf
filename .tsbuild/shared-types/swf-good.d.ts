/** How far the `swf-good` tag (what `npm run doctor` restores) lags the code root's HEAD. */
export type SwfGoodLag = {
    sha: string;
    behind: number;
    ageMs: number;
    dirty: boolean;
};
/** One quiet sentence, or undefined when the tag is current and the tree is clean. */
export declare function describeLag(lag: SwfGoodLag | null | undefined): string | undefined;

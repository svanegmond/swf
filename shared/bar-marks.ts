import { SURFACE_TONES, type SurfaceTone } from "./protocol.ts";

/** A pill's tone vocabulary is the surface's: one set of tones for every coloured thing. */
export const MARK_TONES = SURFACE_TONES;
type MarkTone = SurfaceTone;

/** Most sub-pills one mark carries and the longest text of one: a mark is a glance, not a message. */
export const MARK_MAX_PILLS = 3;
export const MARK_MAX_TEXT = 24;

/** What an outside writer says about a top-bar pill. `until` is when it stops being true (epoch ms); absent, it stays until cleared. */
export type BarMark = {
  tone?: MarkTone;
  count?: number;
  pills?: { text: string; tone?: MarkTone }[];
  until?: number;
};

/** True while the mark should show: it says something and has not expired. */
export const markIsLive = (mark: BarMark | undefined, now: number): mark is BarMark =>
  mark !== undefined && (mark.until === undefined || mark.until > now) && (mark.tone !== undefined || (mark.count ?? 0) > 0 || (mark.pills?.length ?? 0) > 0);

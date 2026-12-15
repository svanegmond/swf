import type { BarMark } from "./bar-marks.ts";
import type { Domain } from "./domains.ts";
import type { ModelSettings, SeatModel } from "./model-config.ts";
import type { ThemeId } from "./themes.ts";
import type { TypefaceId } from "./typefaces.ts";
import type { AfterFailedRun } from "./after-failed-run.ts";
import type { QueueMode } from "./queue-modes.ts";
import type { BarLane, BarPieceId, HotkeyActionId, SidebarModeId } from "./ui-ids.ts";

import type { CircuitBreakerConfig } from "./team.ts";

type TeamMember = SeatModel & {
  name: string;
  role: string;
  accent?: string;
};

type TeamSettings = {
  operator?: string;
  lead?: SeatModel;
  members: Record<string, TeamMember>;
  circuitBreaker?: CircuitBreakerConfig;
};

export type CompactionPolicy = {
  enabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
  backgroundTokens: number;
};

export type Settings = {
  models: ModelSettings;
  team: TeamSettings;
  maxTurns?: number;
  cwd?: string;
  extensions: Record<string, boolean>;
  skillsDir: string;
  pinnedSkills: string[];
  snippets: Record<string, boolean>;
  compaction: CompactionPolicy;
  afterFailedRun: AfterFailedRun;
  followUpMode?: QueueMode;
  extensionSettings?: Record<string, unknown>;
};

export type CronJob = {
  prompt?: string;
  operation?: string;
  args?: Record<string, unknown>;
  every?: string;
  at?: string;
  cron?: string;
  enabled?: boolean;
  anchor?: number;
  precondition?: string;
  vars?: Record<string, string>;
  runAs?: string;
};

export type CronFile = {
  jobs: Record<string, CronJob>;
};

type UiNavItem = {
  label: string;
  page: string;
};

type UiSidebarConfig = {
  modes?: SidebarModeId[];
  default?: SidebarModeId;
};

export type UiConfig = {
  theme: ThemeId;
  typeface?: TypefaceId;
  title: string;
  nav: UiNavItem[];
  marks?: Record<string, BarMark>;
  panels: { lists: boolean; focus: boolean; agent: boolean };
  bars?: Partial<Record<BarLane, BarPieceId[]>>;
  hotkeys?: Partial<Record<HotkeyActionId, string>>;
  showCronRuns?: boolean;
  sidebar?: UiSidebarConfig;
};

export type ConfigDomainMap = {
  settings: Settings;
  cron: CronFile;
  ui: UiConfig;
};

type ConfigTopic<K extends Domain = Domain> = `config:${K}`;
export type ConfigPush<K extends Domain = Domain> = { document?: ConfigDomainMap[K]; problem?: string };

// Compile-time check: every Domain in shared/domains.ts must appear in ConfigDomainMap.
type _AssertAllDomainsCovered = Domain extends keyof ConfigDomainMap ? (keyof ConfigDomainMap extends Domain ? true : never) : never;
type _ConfigDomainsCheck = _AssertAllDomainsCovered;

import type { Domain } from "./domains.ts";
import type { ModelSettings } from "./model-config.ts";
import type { AfterFailedRun, BarLane, BarPieceId, HotkeyActionId, SidebarModeId } from "./ui-ids.ts";

import type { CircuitBreakerConfig } from "./team.ts";

export type TeamMember = {
  name: string;
  role: string;
  accent?: string;
  preset?: string;
};

export type TeamSettings = {
  operator?: string;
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
  maxTurns: number;
  cwd?: string;
  extensions: Record<string, boolean>;
  skillsDir: string;
  pinnedSkills: string[];
  snippets: Record<string, boolean>;
  compaction: CompactionPolicy;
  afterFailedRun: AfterFailedRun;
  followUpMode?: "all" | "one-at-a-time";
  extensionSettings?: Record<string, unknown>;
};

export type CronJob = {
  prompt: string;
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

export type Theme = {
  vars: Record<string, string>;
  description?: string;
};

export type ThemeMap = Record<string, Theme>;

export type UiNavItem = {
  label: string;
  page: string;
};

export type UiSidebarConfig = {
  modes?: SidebarModeId[];
  default?: SidebarModeId;
};

export type UiConfig = {
  theme: string;
  title: string;
  nav: UiNavItem[];
  panels: { lists: boolean; focus: boolean; agent: boolean };
  bars?: Partial<Record<BarLane, BarPieceId[]>>;
  hotkeys?: Partial<Record<HotkeyActionId, string>>;
  showCronRuns?: boolean;
  sidebar?: UiSidebarConfig;
  cast?: string[];
};

export type ConfigDomainMap = {
  settings: Settings;
  cron: CronFile;
  themes: ThemeMap;
  ui: UiConfig;
};

export type ConfigTopic<K extends Domain = Domain> = `config:${K}`;
export type ConfigPush<K extends Domain = Domain> = { document?: ConfigDomainMap[K]; problem?: string };

// Compile-time check: every Domain in shared/domains.ts must appear in ConfigDomainMap.
type _AssertAllDomainsCovered = Domain extends keyof ConfigDomainMap ? (keyof ConfigDomainMap extends Domain ? true : never) : never;
export type _ConfigDomainsCheck = _AssertAllDomainsCovered;

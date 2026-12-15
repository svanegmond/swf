/** Built-in UI themes. Selected by name in `.swf/ui.json`. */
export const THEME_IDS = ["default", "ember", "paper", "tide", "moss", "ink", "day", "plum", "dune"] as const;
export type ThemeId = (typeof THEME_IDS)[number];

type Theme = {
  description: string;
  vars: Record<string, string>;
};

/** Team accent slots `--slot-1`..`--slot-8`: member N without its own accent takes slot N. None repeats the theme's accent. */
const slots = (...colours: string[]): Record<string, string> => Object.fromEntries(colours.map((colour, index) => [`--slot-${index + 1}`, colour]));

export const THEMES: Record<ThemeId, Theme> = {
  default: {
    description: "Midnight and rose",
    vars: {
      "--bg": "#0d0f14",
      "--bg-panel": "#12151c",
      "--bg-card": "#171b24",
      "--bg-elev": "#1e2330",
      "--fg": "#e6e9f0",
      "--fg-dim": "#8d95a8",
      "--accent": "#f0668c",
      "--accent-fg": "#1a0b12",
      "--accent-soft": "rgba(240, 102, 140, 0.16)",
      "--border": "#232837",
      "--danger": "#ef6a62",
      "--ok": "#5fd08a",
      ...slots("#5cb8ff", "#f2b84b", "#7dd87a", "#c58cff", "#ff8a5c", "#4fd1c5", "#a3e635", "#e6d85a"),
    },
  },
  ember: {
    description: "The original charcoal and amber",
    vars: {
      "--bg": "#14161a", "--bg-panel": "#1b1e24", "--bg-card": "#20242c", "--bg-elev": "#272c36", "--fg": "#d8dde6", "--fg-dim": "#8a93a3",
      "--accent": "#e0a64a", "--accent-fg": "#1d1405", "--accent-soft": "rgba(224, 166, 74, 0.16)", "--border": "#2d323c", "--danger": "#e5655f", "--ok": "#6cc47a",
      ...slots("#5cb8ff", "#a3e635", "#7dd87a", "#c58cff", "#ff8a5c", "#4fd1c5", "#ff7eb6", "#8fa8ff"),
    },
  },
  paper: {
    description: "Light, warm paper",
    vars: {
      "--bg": "#f4f1ea", "--bg-panel": "#fbf9f4", "--bg-card": "#ffffff", "--bg-elev": "#ebe6db", "--fg": "#26231d", "--fg-dim": "#7a7466",
      "--accent": "#c2410c", "--accent-fg": "#ffffff", "--accent-soft": "rgba(194, 65, 12, 0.12)", "--border": "#ddd6c6", "--danger": "#b42318", "--ok": "#2f7d4f",
      ...slots("#0b6bcb", "#a21caf", "#15803d", "#7c3aed", "#4d7c0f", "#0f766e", "#be185d", "#854d0e"),
    },
  },
  tide: {
    description: "Deep water and teal",
    vars: {
      "--bg": "#07141c", "--bg-panel": "#0c1c27", "--bg-card": "#102433", "--bg-elev": "#163044", "--fg": "#d5e6ef", "--fg-dim": "#7f97a8",
      "--accent": "#3ec8c0", "--accent-fg": "#042221", "--accent-soft": "rgba(62, 200, 192, 0.16)", "--border": "#1c3a4a", "--danger": "#ef6a62", "--ok": "#5fd08a",
      ...slots("#5cb8ff", "#f2b84b", "#7dd87a", "#c58cff", "#ff8a5c", "#a3e635", "#ff7eb6", "#e6d85a"),
    },
  },
  moss: {
    description: "Dark green and lime",
    vars: {
      "--bg": "#101610", "--bg-panel": "#161e16", "--bg-card": "#1c261c", "--bg-elev": "#243024", "--fg": "#dce6d8", "--fg-dim": "#8a9a84",
      "--accent": "#8fbf4a", "--accent-fg": "#142006", "--accent-soft": "rgba(143, 191, 74, 0.16)", "--border": "#2c3a2c", "--danger": "#e5655f", "--ok": "#6cc47a",
      ...slots("#5cb8ff", "#f2b84b", "#8fa8ff", "#c58cff", "#ff8a5c", "#4fd1c5", "#ff7eb6", "#e6d85a"),
    },
  },
  ink: {
    description: "Black and ice",
    vars: {
      "--bg": "#07080b", "--bg-panel": "#0e1014", "--bg-card": "#14171d", "--bg-elev": "#1c2028", "--fg": "#f2f4f8", "--fg-dim": "#8b93a3",
      "--accent": "#7aa2ff", "--accent-fg": "#0b1224", "--accent-soft": "rgba(122, 162, 255, 0.16)", "--border": "#262b36", "--danger": "#ef6a62", "--ok": "#5fd08a",
      ...slots("#a3e635", "#f2b84b", "#7dd87a", "#c58cff", "#ff8a5c", "#4fd1c5", "#ff7eb6", "#e6d85a"),
    },
  },
  day: {
    description: "Cool daylight",
    vars: {
      "--bg": "#eef1f5", "--bg-panel": "#f7f8fa", "--bg-card": "#ffffff", "--bg-elev": "#e2e7ee", "--fg": "#1c2430", "--fg-dim": "#5e6b7c",
      "--accent": "#1d4ed8", "--accent-fg": "#ffffff", "--accent-soft": "rgba(29, 78, 216, 0.12)", "--border": "#d3dae4", "--danger": "#b42318", "--ok": "#1f7a45",
      ...slots("#a21caf", "#b45309", "#15803d", "#7c3aed", "#c2410c", "#0f766e", "#be185d", "#854d0e"),
    },
  },
  plum: {
    description: "Dark plum",
    vars: {
      "--bg": "#140f18", "--bg-panel": "#1c1522", "--bg-card": "#241b2c", "--bg-elev": "#2e2338", "--fg": "#efe6f4", "--fg-dim": "#a08eae",
      "--accent": "#d07ad6", "--accent-fg": "#1e0c1f", "--accent-soft": "rgba(208, 122, 214, 0.16)", "--border": "#3a2c46", "--danger": "#ef6a62", "--ok": "#5fd08a",
      ...slots("#5cb8ff", "#f2b84b", "#7dd87a", "#a3e635", "#ff8a5c", "#4fd1c5", "#8fa8ff", "#e6d85a"),
    },
  },
  dune: {
    description: "Warm brown dusk",
    vars: {
      "--bg": "#1c1610", "--bg-panel": "#241c14", "--bg-card": "#2c2218", "--bg-elev": "#362a1e", "--fg": "#f0e6d6", "--fg-dim": "#a89880",
      "--accent": "#e08a4a", "--accent-fg": "#1c1006", "--accent-soft": "rgba(224, 138, 74, 0.16)", "--border": "#3e3226", "--danger": "#e5655f", "--ok": "#6cc47a",
      ...slots("#5cb8ff", "#8fa8ff", "#7dd87a", "#c58cff", "#a3e635", "#4fd1c5", "#ff7eb6", "#e6d85a"),
    },
  },
};

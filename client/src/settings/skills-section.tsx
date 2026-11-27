import { useState } from "react";
import { filterSkills, useSkills } from "../skills.ts";
import { store, useConfig } from "../store.ts";
import { SectionHead } from "../ui.tsx";

/** Pinning is the same config_set call the agent makes. */
const setPinned = (names: string[]) => store.rpc("config_set", { domain: "settings", key: "pinnedSkills", value: names });

export function SkillsSection() {
  const settings = useConfig<{ skillsDir?: string; pinnedSkills?: string[] }>("settings");
  const skills = useSkills();
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const pinned = settings?.pinnedSkills ?? [];
  const shown = filterSkills(skills, query);
  const pinnedTokens = skills.filter((skill) => pinned.includes(skill.name)).reduce((sum, skill) => sum + skill.tokens, 0);
  const toggle = (name: string, on: boolean) => {
    setError("");
    setPinned(on ? [...new Set([...pinned, name])] : pinned.filter((entry) => entry !== name)).catch((caught: Error) => setError(caught.message));
  };
  return (
    <>
      <SectionHead title="Skills">
        Pinned skills join the system prompt on every request (about {pinnedTokens} tokens now). Type /name in the composer to run one for a single turn. Library: <code>{settings?.skillsDir}</code>
      </SectionHead>
      <input className="input" data-field="skills-filter" placeholder="Filter skills" aria-label="Filter skills" value={query} onChange={(event) => setQuery(event.target.value)} />
      {error && <div className="err">{error}</div>}
      <div data-skills-list>
        {shown.map((skill) => (
          <label key={skill.name} className="hk-row" data-skill={skill.name}>
            <input type="checkbox" data-field="skill-pin" checked={pinned.includes(skill.name)} onChange={(event) => toggle(skill.name, event.target.checked)} />
            <span className="mono">{skill.name}</span>
            <span className="label dim">{skill.description}</span>
            <span className="dim small">~{skill.tokens} tok</span>
          </label>
        ))}
        {shown.length === 0 && <div className="empty"><strong>{skills.length === 0 ? "No skills found in the library directory" : "No skills match"}</strong></div>}
      </div>
    </>
  );
}

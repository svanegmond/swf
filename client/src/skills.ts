import { useEffect, useState } from "react";
import { store, useApp, useConfig } from "./store.ts";

type SkillRow = { name: string; description: string; tokens: number };

/** Skills whose name or description contains every word of `query`, in library order. */
export function filterSkills(skills: readonly SkillRow[], query: string): SkillRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return skills.filter((skill) => {
    const haystack = `${skill.name} ${skill.description}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** The skills library, as `skills_list` returns it; read once connected, and again on reconnect or when `skillsDir` changes. */
export function useSkills(): SkillRow[] {
  const dir = useConfig("settings")?.skillsDir;
  const { connected } = useApp();
  const [skills, setSkills] = useState<SkillRow[]>([]);
  useEffect(() => {
    if (!connected) return;
    let live = true;
    void store.read<SkillRow[]>("Could not list skills", "skills_list").then((rows) => live && rows && setSkills(rows));
    return () => void (live = false);
  }, [dir, connected]);
  return skills;
}

const INVOKED = /^<skill name="([a-z0-9][a-z0-9_-]*)">\n([\s\S]*?)\n<\/skill>(?:\n\n([\s\S]*))?$/;

/** A submitted `/name` arrives as `<skill name>body</skill>` then the user's words; the transcript folds the body. */
export function splitInvokedSkill(text: string): { name: string; body: string; rest: string } | null {
  const match = INVOKED.exec(text);
  return match ? { name: match[1]!, body: match[2]!, rest: match[3] ?? "" } : null;
}

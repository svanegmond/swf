import { describe, expect, it } from "vitest";
import { filterSkills, splitInvokedSkill } from "./skills.ts";

const skills = [
  { name: "caveman", description: "Terse voice", tokens: 10 },
  { name: "tdd", description: "Write a failing test first", tokens: 20 },
];

describe("filterSkills", () => {
  it("matches name and description, every word", () => {
    expect(filterSkills(skills, "").map((s) => s.name)).toEqual(["caveman", "tdd"]);
    expect(filterSkills(skills, "cave").map((s) => s.name)).toEqual(["caveman"]);
    expect(filterSkills(skills, "failing TEST").map((s) => s.name)).toEqual(["tdd"]);
    expect(filterSkills(skills, "cave test")).toEqual([]);
  });
});

describe("splitInvokedSkill", () => {
  it("separates the folded body from the user's words", () => {
    expect(splitInvokedSkill('<skill name="tdd">\nBODY\n</skill>\n\nfix it')).toEqual({ name: "tdd", body: "BODY", rest: "fix it" });
    expect(splitInvokedSkill('<skill name="tdd">\nBODY\n</skill>')?.rest).toBe("");
    expect(splitInvokedSkill("plain text")).toBeNull();
  });
});

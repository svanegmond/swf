import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { type Catalog, matrices, plan } from "../deploy/plan.ts";

const catalog = JSON.parse(readFileSync(resolve("deploy/hooks.json"), "utf8")) as Catalog;
const sha = "0123456789abcdef0123456789abcdef01234567";
const main = { ref: "refs/heads/main", sha, checks: { test: "success" } };
const defaults = { branch: "main", required_checks: ["test"], enabled: true };
const three = [
  { id: "hotblack-main", host: "hotblack", hook: "hotblack-main", probe: "hotblack-desk-vhost" },
  { id: "white-unlimiter", host: "white", hook: "white-unlimiter", probe: "loopback-65534" },
  { id: "milliways-laneway", host: "milliways", hook: "milliways-laneway", probe: "loopback-4900" },
];
const decisions = (legs: ReturnType<typeof plan>) => legs.map((l) => [l.id, l.decision, l.reason]);

it("deploys every enabled installation on a main push whose required checks passed, pinned to the pushed SHA", () => {
  const legs = plan({ defaults, installations: three }, catalog, main);
  expect(legs.map((l) => [l.id, l.decision, l.sha, l.wave, l.kind, l.target, l.instance])).toEqual([
    ["hotblack-main", "deploy", sha, "desk", "stage", "gitnorth-deploy@10.147.18.191", "main"],
    ["white-unlimiter", "deploy", sha, "fleet", "forced", "svanegmond@10.147.18.121", "unlimiter"],
    ["milliways-laneway", "deploy", sha, "fleet", "forced", "gitnorth-deploy@10.147.18.46", "laneway"],
  ]);
  expect(matrices(legs)).toEqual({
    desk: { include: [legs[0]] },
    fleet: { include: [legs[1], legs[2]] },
  });
});

it("a hold skips only that installation", () => {
  const installations = [three[0], { ...three[1], enabled: false }, three[2]];
  expect(decisions(plan({ defaults, installations }, catalog, main))).toEqual([
    ["hotblack-main", "deploy", "deploy main at 0123456"],
    ["white-unlimiter", "skip", "held in the registry (enabled: false)"],
    ["milliways-laneway", "deploy", "deploy main at 0123456"],
  ]);
});

it("skips everything off the rule's branch or without its required checks", () => {
  expect(plan({ defaults, installations: three }, catalog, { ...main, ref: "refs/heads/feature" }).map((l) => l.decision)).toEqual(["skip", "skip", "skip"]);
  expect(decisions(plan({ defaults, installations: [three[0]] }, catalog, { ...main, checks: { test: "failure" } }))).toEqual([
    ["hotblack-main", "skip", "required checks not passed: test"],
  ]);
  expect(decisions(plan({ defaults, installations: [{ ...three[0], required_checks: ["test", "lint"] }] }, catalog, main))).toEqual([
    ["hotblack-main", "error", "required checks not in this run: lint"],
  ]);
});

it("a registry entry can only name reviewed hooks and probes that fit its host", () => {
  const legs = plan({
    defaults,
    installations: [
      { ...three[0], id: "a", hook: "rm -rf /" },
      { ...three[0], id: "b", probe: "nope" },
      { ...three[1], id: "c", host: "hotblack" },
      { ...three[1], id: "d", probe: "hotblack-desk-vhost" },
      { ...three[0], id: "e", hook: "toString" },
    ],
  }, catalog, main);
  expect(decisions(legs)).toEqual([
    ["a", "error", "unknown hook rm -rf /"],
    ["b", "error", "unknown probe nope"],
    ["c", "error", "hook white-unlimiter serves white, not hotblack"],
    ["d", "error", "forced hook white-unlimiter needs a loopback probe, got hotblack-desk-vhost"],
    ["e", "error", "unknown hook toString"],
  ]);
  expect(legs.every((l) => l.target === "" && l.secret === "")).toBe(true);
});

it("refuses a SHA that is not a full commit id", () => {
  expect(() => plan({ defaults, installations: three }, catalog, { ...main, sha: "main" })).toThrow(/full commit SHA/);
});

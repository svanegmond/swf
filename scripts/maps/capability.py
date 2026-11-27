#!/usr/bin/env python3
"""Render the capability map edition from docs/maps/capability.md, the beads and the devlog.

Usage: python3 scripts/maps/capability.py [--date YYYY-MM-DD] [--src DIR]

Writes docs/maps/editions/<date>/capability.svg and capability.md. Editions are not committed; recover an old one by
running this at the commit. Prints contradictions; exits 0 either way.
"""
import argparse
import datetime
import html
import json
import math
import os
import re
import subprocess
import sys
from collections import defaultdict

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MAPS = os.path.join(ROOT, "docs", "maps")
LEVELS = ["exists", "demonstrated", "reliable"]
DEST_COLORS = ["#b4541a", "#3c7a3a", "#7a3c74", "#8a6d1c"]


# ---------- inputs ----------

def tables(md_text):
    """Map each '## Heading' to the rows of the first markdown table under it."""
    out, heading, rows, in_table = {}, None, [], False
    for line in md_text.splitlines() + [""]:
        if line.startswith("## "):
            heading, rows, in_table = line[3:].strip(), [], False
            continue
        if line.startswith("|"):
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if all(re.fullmatch(r":?-+:?", c) for c in cells):
                continue
            rows.append(cells)
            in_table = True
        elif in_table and heading and heading not in out:
            out[heading] = [dict(zip(rows[0], r)) for r in rows[1:]]
            in_table = False
    return out


def read_map():
    t = tables(open(os.path.join(MAPS, "capability.md")).read())
    axes = [{"name": r["Axis"], "question": r["Question"], "rungs": [r[str(k)] for k in range(1, 5)]} for r in t["Axes"]]
    today = {(r["Axis"], int(r["Rung"])): {"level": r["Level"], "evidence": r["Evidence"]} for r in t["Today"]}
    dests = []
    for r in t["Destinations"]:
        dests.append({"id": r["Destination"], "project": r["Project"], "bead": r["Roadmap bead"],
                      "target": {a["name"]: int(r[a["name"]]) for a in axes}})
    return axes, today, dests


def read_devlog():
    path = os.path.join(MAPS, "devlog.tsv")
    if not os.path.exists(path):
        return []
    lines = open(path).read().splitlines()
    head = lines[0].split("\t")
    return [dict(zip(head, l.split("\t"))) for l in lines[1:] if l.strip()]


def bd_json(args, cwd):
    r = subprocess.run(["bd", *args, "--json"], cwd=cwd, capture_output=True, text=True)
    if r.returncode != 0 or not r.stdout.strip():
        return None
    return json.loads(r.stdout)


def read_beads():
    tmp = os.path.join("/tmp", f"capability-map-{os.getpid()}.jsonl")
    subprocess.run(["bd", "export", "-o", tmp], cwd=ROOT, capture_output=True, check=True)
    beads = [json.loads(l) for l in open(tmp) if l.strip()]
    os.remove(tmp)
    return [b for b in beads if b.get("_type", "issue") == "issue"]


def parent_of(b):
    for d in b.get("dependencies") or []:
        if d.get("type") == "parent-child":
            return d["depends_on_id"]
    return None


# ---------- model ----------

def classify(beads, dests):
    dest_ids = {d["id"] for d in dests}
    by_id = {b["id"]: b for b in beads}
    groups = {"on_route": defaultdict(list), "upkeep": [], "off_track": []}
    problems = []
    for b in beads:
        if b["status"] == "closed":
            continue
        labels = b.get("labels") or []
        uses = [l.split(":", 1)[1] for l in labels if l.startswith("usecase:")]
        for u in uses:
            if u not in dest_ids:
                problems.append(f"{b['id']} names destination `{u}`, which capability.md does not define.")
        known = [u for u in uses if u in dest_ids]
        if known:
            for u in known:
                groups["on_route"][u].append(b)
        elif "upkeep" in labels:
            groups["upkeep"].append(b)
        else:
            groups["off_track"].append(b)
    return groups, by_id, problems


def resolve_pointers(bead, src_dir, cache):
    out = []
    for ref in (bead.get("external_ref") or "").split(","):
        ref = ref.strip()
        m = re.fullmatch(r"bd:([^:]+):(.+)", ref)
        if not m:
            continue
        repo, pid = m.groups()
        cwd = os.path.join(src_dir, repo)
        if repo not in cache:
            ready = bd_json(["ready", "--limit", "0"], cwd) if os.path.isdir(cwd) else None
            cache[repo] = {"ready": {i["id"] for i in (ready or [])}, "ok": ready is not None}
        shown = bd_json(["show", pid], cwd) if cache[repo]["ok"] else None
        if isinstance(shown, list):
            shown = shown[0] if shown else None
        out.append({"repo": repo, "id": pid, "found": bool(shown),
                    "title": shown["title"] if shown else "", "status": shown["status"] if shown else "missing",
                    "ready": pid in cache[repo]["ready"]})
    return out


def check_today(axes, today, devlog):
    problems = []
    stamps = [r.get("ts", "") for r in devlog]
    names = {a["name"] for a in axes}
    for (axis, rung), cell in sorted(today.items()):
        if axis not in names:
            problems.append(f"Today names axis `{axis}`, which Axes does not define.")
        if cell["level"] not in LEVELS:
            problems.append(f"{axis} {rung}: level `{cell['level']}` is not one of {', '.join(LEVELS)}.")
        for path in re.findall(r"`([^`\s]+/[^`\s]+)`", cell["evidence"]):
            if not os.path.exists(os.path.join(ROOT, path)):
                problems.append(f"{axis} {rung} cites `{path}`, which does not exist.")
        if cell["level"] in ("demonstrated", "reliable"):
            refs = re.findall(r"devlog:(\S+?)[\s,;)]|devlog:(\S+)$", cell["evidence"])
            refs = [a or b for a, b in refs]
            if not refs:
                problems.append(f"{axis} {rung} is `{cell['level']}` with no `devlog:<ts>` evidence.")
            for ref in refs:
                if not any(s.startswith(ref) for s in stamps):
                    problems.append(f"{axis} {rung} cites devlog:{ref}, which matches no devlog row.")
    return problems


def outer_rung(axis, today):
    rungs = [r for (a, r), c in today.items() if a == axis and c["level"] in LEVELS]
    return max(rungs, default=0)


# ---------- svg ----------

W, H = 1560, 820
CX, CY = 570, 410
R0, R1 = 62, 290


def svg(axes, today, dests, groups, by_id, stamp):
    n = len(axes)

    def ang(i):
        return -math.pi / 2 + 2 * math.pi * i / n

    def pt(i, r):
        return CX + r * math.cos(ang(i)), CY + r * math.sin(ang(i))

    def rung_r(k):  # k = 1..4; 0 = core edge
        return R0 if k == 0 else R0 + 34 + (R1 - R0 - 34) * (k - 1) / 3

    e = html.escape
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" font-family="ui-sans-serif,system-ui,-apple-system,sans-serif" '
         f'viewBox="0 0 {W} {H}" role="img" aria-label="Capability map: today and the shape each project needs">',
         f'<rect width="{W}" height="{H}" fill="#faf8f3"/>']
    for k in range(1, 5):
        o.append(f'<circle cx="{CX}" cy="{CY}" r="{rung_r(k):.0f}" fill="none" stroke="#e6e0d3"/>')
    pts = " ".join("%.1f,%.1f" % pt(i, rung_r(outer_rung(a["name"], today))) for i, a in enumerate(axes))
    o.append(f'<polygon points="{pts}" fill="#2d5f8a" fill-opacity=".16" stroke="#2d5f8a" stroke-width="2"/>')
    for j, d in enumerate(dests):
        c = DEST_COLORS[j % len(DEST_COLORS)]
        pts = " ".join("%.1f,%.1f" % pt(i, rung_r(d["target"][a["name"]])) for i, a in enumerate(axes))
        o.append(f'<polygon points="{pts}" fill="none" stroke="{c}" stroke-width="2" stroke-dasharray="7 5"/>')
    o.append(f'<circle cx="{CX}" cy="{CY}" r="{R0}" fill="#1c1b19"/>')
    for dy, t, s, w in ((-6, "core", 15, 700), (12, "one factory", 10.5, 400)):
        o.append(f'<text x="{CX}" y="{CY + dy}" font-size="{s}" font-weight="{w}" text-anchor="middle" fill="#faf8f3">{t}</text>')
    labels = []
    for i, a in enumerate(axes):
        x0, y0 = pt(i, R0)
        x1, y1 = pt(i, R1)
        o.append(f'<line x1="{x0:.1f}" y1="{y0:.1f}" x2="{x1:.1f}" y2="{y1:.1f}" stroke="#bdb6a6"/>')
        th = ang(i)
        right = math.cos(th) >= -0.01
        for k in range(1, 5):
            x, y = pt(i, rung_r(k))
            lvl = today.get((a["name"], k), {}).get("level")
            if lvl == "reliable":
                o.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="9" fill="none" stroke="#2d5f8a" stroke-width="1.5"/>')
            fill = "#2d5f8a" if lvl in ("demonstrated", "reliable") else "#fff"
            stroke = "#2d5f8a" if lvl else "#8c877c"
            o.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="5.5" fill="{fill}" stroke="{stroke}" stroke-width="2"/>')
            lx, ly, anchor = x + (12 if right else -12), y + 4, "start" if right else "end"
            if abs(math.cos(th)) < 0.15:
                lx, anchor = x + 12, "start"
            if abs(math.sin(th)) < 0.3:
                ly = y - 12 if k % 2 else y + 21
            labels.append(f'<text x="{lx:.1f}" y="{ly:.1f}" font-size="11" text-anchor="{anchor}" fill="#1c1b19" '
                     f'paint-order="stroke" stroke="#faf8f3" stroke-width="4" stroke-linejoin="round">{e(a["rungs"][k - 1])}</text>')
        hx, hy = pt(i, R1 + 44)
        anchor = "middle" if abs(math.cos(th)) < 0.3 else ("start" if right else "end")
        if anchor != "middle":
            hx = hx - 26 if right else hx + 26
        if abs(math.sin(th)) < 0.3:
            hy += 44
        o.append(f'<text x="{hx:.1f}" y="{hy:.1f}" font-size="15" font-weight="700" text-anchor="{anchor}" fill="#1c1b19">{e(a["name"])}</text>')
        o.append(f'<text x="{hx:.1f}" y="{hy + 16:.1f}" font-size="11" text-anchor="{anchor}" fill="#5d5a54">{e(a["question"])}</text>')
    o += labels
    # legend
    lx, ly = 24, H - 96
    o.append(f'<g font-size="12" fill="#1c1b19">'
             f'<circle cx="{lx+6}" cy="{ly}" r="5.5" fill="#fff" stroke="#2d5f8a" stroke-width="2"/><text x="{lx+20}" y="{ly+4}">exists: built and tested</text>'
             f'<circle cx="{lx+6}" cy="{ly+20}" r="5.5" fill="#2d5f8a" stroke="#2d5f8a" stroke-width="2"/><text x="{lx+20}" y="{ly+24}">demonstrated: shown working end to end</text>'
             f'<circle cx="{lx+6}" cy="{ly+40}" r="5.5" fill="#2d5f8a" stroke="#2d5f8a" stroke-width="2"/><circle cx="{lx+6}" cy="{ly+40}" r="9" fill="none" stroke="#2d5f8a" stroke-width="1.5"/><text x="{lx+20}" y="{ly+44}">reliable: a project relied on it</text>'
             f'<circle cx="{lx+6}" cy="{ly+60}" r="5.5" fill="#fff" stroke="#8c877c" stroke-width="2"/><text x="{lx+20}" y="{ly+64}">nothing yet</text></g>')
    # right panel
    px, py = 1120, 40
    o.append(f'<text x="{px}" y="{py}" font-size="18" font-weight="700" fill="#1c1b19">Capability map</text>')
    o.append(f'<text x="{px}" y="{py+18}" font-size="11" fill="#5d5a54">{e(stamp)}</text>')
    py += 52
    for j, d in enumerate(dests):
        c = DEST_COLORS[j % len(DEST_COLORS)]
        o.append(f'<line x1="{px}" y1="{py-4}" x2="{px+26}" y2="{py-4}" stroke="{c}" stroke-width="2" stroke-dasharray="7 5"/>')
        o.append(f'<text x="{px+34}" y="{py}" font-size="13" font-weight="700" fill="{c}">{e(d["id"])}</text>')
        o.append(f'<text x="{px+34}" y="{py+15}" font-size="11" fill="#5d5a54">{e(d["project"])} · roadmap {e(d["bead"])}</text>')
        py += 32
        for b in groups["on_route"].get(d["id"], []):
            for p in b.get("_pointers", []):
                mark = "ready" if p["ready"] else p["status"]
                o.append(f'<text x="{px+34}" y="{py}" font-size="11" fill="#1c1b19">{e(p["id"])} {e(p["title"][:44])} · {e(mark)}</text>')
                py += 15
            if b["id"] != d["bead"]:
                o.append(f'<text x="{px+34}" y="{py}" font-size="11" fill="#1c1b19">{e(b["id"])} {e(b["title"][:44])} · {e(b["status"])}</text>')
                py += 15
        py += 14
    o.append(f'<text x="{px}" y="{py}" font-size="13" font-weight="700" fill="#2d5f8a">Upkeep · {len(groups["upkeep"])}</text>')
    o.append(f'<text x="{px}" y="{py+15}" font-size="11" fill="#5d5a54">defects and reliability on existing capability</text>')
    py += 40
    off = groups["off_track"]
    o.append(f'<text x="{px}" y="{py}" font-size="13" font-weight="700" fill="#8c877c">Off track · {len(off)}</text>')
    o.append(f'<text x="{px}" y="{py+15}" font-size="11" fill="#8c877c">open beads no project needs; listed in the guide</text>')
    py += 34
    for title, count in off_track_groups(off, by_id)[:18]:
        o.append(f'<text x="{px}" y="{py}" font-size="11" fill="#a8a296">{count:>2} · {e(title[:58])}</text>')
        py += 15
    o.append("</svg>")
    return "\n".join(o)


def off_track_groups(off, by_id):
    """Group off-track beads under their top-level parent, largest first."""
    counts = defaultdict(int)
    for b in off:
        top = b
        while parent_of(top) and parent_of(top) in by_id:
            top = by_id[parent_of(top)]
        counts[top["title"] if top is not b or parent_of(b) is None else b["title"]] += 1
    return sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))


# ---------- guide ----------

def guide(axes, today, dests, groups, by_id, problems, stamp):
    L = [f"# Capability map, {stamp}", "",
         "Generated by `scripts/maps/capability.py` from [capability.md](../../capability.md), the beads and the devlog. "
         "This is a snapshot for reading. The beads are the plan.", "",
         "![Capability map](capability.svg)", "", "## Today", "",
         "| Axis | Outermost rung | Level there |", "|---|---|---|"]
    for a in axes:
        k = outer_rung(a["name"], today)
        lvl = today.get((a["name"], k), {}).get("level", "nothing")
        L.append(f"| {a['name']} | {k}: {a['rungs'][k-1] if k else '—'} | {lvl} |")
    for d in dests:
        build, prove = [], []
        for a in axes:
            need = d["target"][a["name"]]
            lv = {k: today.get((a["name"], k), {}).get("level") for k in range(1, need + 1)}
            b = [k for k, l in lv.items() if not l]
            p = [k for k, l in lv.items() if l == "exists"]
            if b:
                build.append(f"- {a['name']}: " + "; ".join(f"{k} {a['rungs'][k-1]}" for k in b))
            if p:
                prove.append(f"- {a['name']}: " + "; ".join(f"{k} {a['rungs'][k-1]}" for k in p))
        L += ["", f"## {d['id']} ({d['project']})", "", f"Roadmap bead `{d['bead']}`.", "",
              "Build in swf (rungs with nothing yet):", ""] + (build or ["- nothing"])
        L += ["", "Prove (built, not yet shown working end to end):", ""] + (prove or ["- nothing"])
        L += ["", "On route:", ""]
        for b in groups["on_route"].get(d["id"], []):
            L.append(f"- `{b['id']}` {b['title']} ({b['status']})")
            for p in b.get("_pointers", []):
                state = "ready" if p["ready"] else p["status"]
                L.append(f"  - `{p['repo']}` `{p['id']}` {p['title'] or '(not found)'} ({state})")
    L += ["", "## Upkeep", ""]
    L += [f"- `{b['id']}` {b['title']}" for b in sorted(groups["upkeep"], key=lambda b: (b["priority"], b["id"]))] or ["- none"]
    L += ["", "## Off track", "", "Open beads that no destination needs. Close them, or give one a destination when a project starts needing it.", ""]
    by_group = defaultdict(list)
    for b in groups["off_track"]:
        top = b
        while parent_of(top) and parent_of(top) in by_id:
            top = by_id[parent_of(top)]
        by_group[top["id"]].append(b)
    for tid in sorted(by_group, key=lambda t: (-len(by_group[t]), t)):
        L.append(f"- `{tid}` {by_id[tid]['title']}" + (f": {len(by_group[tid])} beads" if len(by_group[tid]) > 1 else ""))
    L += ["", "## Contradictions", ""]
    L += [f"- {p}" for p in problems] or ["- none"]
    return "\n".join(L) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date", help="edition name; default is today")
    ap.add_argument("--src", default=os.path.expanduser("~/src"))
    args = ap.parse_args()
    axes, today, dests = read_map()
    devlog = read_devlog()
    beads = read_beads()
    groups, by_id, problems = classify(beads, dests)
    cache = {}
    for d in dests:
        if d["bead"] not in by_id:
            problems.append(f"{d['id']}: roadmap bead {d['bead']} does not exist.")
        elif d["bead"] not in [b["id"] for b in groups["on_route"].get(d["id"], [])]:
            problems.append(f"{d['id']}: roadmap bead {d['bead']} lacks label usecase:{d['id']} or is closed.")
        for b in groups["on_route"].get(d["id"], []):
            b["_pointers"] = resolve_pointers(b, args.src, cache)
            problems += [f"{b['id']} points at {p['repo']}:{p['id']}, which was not found." for p in b["_pointers"] if not p["found"]]
    problems += check_today(axes, today, devlog)
    head = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    args.date = args.date or datetime.date.today().isoformat()
    stamp = f"{args.date} · swf {head}"
    out = os.path.join(MAPS, "editions", args.date)
    os.makedirs(out, exist_ok=True)
    open(os.path.join(out, "capability.svg"), "w").write(svg(axes, today, dests, groups, by_id, stamp) + "\n")
    open(os.path.join(out, "capability.md"), "w").write(guide(axes, today, dests, groups, by_id, problems, stamp))
    print(f"edition {out}: on route {sum(len(v) for v in groups['on_route'].values())}, "
          f"upkeep {len(groups['upkeep'])}, off track {len(groups['off_track'])}, contradictions {len(problems)}")
    for p in problems:
        print("  -", p)


if __name__ == "__main__":
    sys.exit(main())

import { describe, expect, it } from "vitest";
import { prettyToolOutput } from "./render-shared.tsx";

describe("prettyToolOutput", () => {
  it("indents a JSON object result", () => {
    expect(prettyToolOutput('{"source":1,"state":"queued"}')).toBe('{\n  "source": 1,\n  "state": "queued"\n}');
  });

  it("indents a JSON array result", () => {
    expect(prettyToolOutput("[1,2]")).toBe("[\n  1,\n  2\n]");
  });

  it("leaves plain text unchanged", () => {
    expect(prettyToolOutput("done: 3 files")).toBe("done: 3 files");
  });

  it("leaves malformed JSON unchanged", () => {
    expect(prettyToolOutput('{"source":')).toBe('{"source":');
  });

  it("leaves bare scalars unchanged", () => {
    expect(prettyToolOutput("42")).toBe("42");
    expect(prettyToolOutput('"text"')).toBe('"text"');
  });
});

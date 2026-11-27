import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { store } from "../store.ts";
import { ChildWorkRow } from "./child-work-row.tsx";

describe("ChildWorkRow focus", () => {
  it("renders Open for an inactive child and hides the action when that child is active", () => {
    store.state = { ...store.state, rootId: 1, activeId: 1, connected: true, everConnected: true };
    const idle = renderToStaticMarkup(createElement(ChildWorkRow, { label: "cron · pulse", conversationId: 7 }, "nested"));
    expect(idle).toContain('data-action="open-child-conv"');
    expect(idle).toContain("Open ›");

    store.state = { ...store.state, activeId: 7 };
    const focused = renderToStaticMarkup(createElement(ChildWorkRow, { label: "cron · pulse", conversationId: 7 }, "nested"));
    expect(focused).not.toContain('data-action="open-child-conv"');
  });

  describe("wire messages", () => {
    const sent: Record<string, unknown>[] = [];
    beforeAll(() => {
      class FakeSocket {
        static OPEN = 1;
        readyState = 1;
        send(data: string) {
          sent.push(JSON.parse(data));
        }
        close() {}
      }
      vi.stubGlobal("WebSocket", FakeSocket);
      vi.stubGlobal("location", { protocol: "http:", host: "test" });
      store.connect();
    });
    afterAll(() => {
      store.setActive(store.state.rootId);
      vi.unstubAllGlobals();
    });

    function wire(act: () => void): Record<string, unknown>[] {
      sent.length = 0;
      act();
      return sent.filter((message) => message.t !== "watch" && message.t !== "unwatch");
    }

    it("carries the active child's conv on submit, abort, continue, and interrupt", () => {
      store.state = { ...store.state, rootId: 1, activeId: 1, connected: true };
      store.setActive(9);
      expect(store.state.activeId).toBe(9);
      expect(wire(() => store.submit("steer me", "steer"))).toEqual([{ t: "submit", content: "steer me", whenBusy: "steer", conv: 9 }]);
      expect(wire(() => store.abort())).toEqual([{ t: "abort", conv: 9 }]);
      expect(wire(() => store.continue())).toEqual([{ t: "continue", conv: 9 }]);
      expect(wire(() => store.interruptSend("again"))).toEqual([{ t: "interrupt", content: "again", conv: 9 }]);
    });

    it("omits conv when the root is active", () => {
      store.setActive(1);
      expect(store.state.activeId).toBe(1);
      expect(wire(() => store.submit("hi"))).toEqual([{ t: "submit", content: "hi" }]);
      expect(wire(() => store.abort())).toEqual([{ t: "abort" }]);
    });
  });
});

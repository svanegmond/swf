import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { defineView } from "../../focus/model.ts";
import { store, useApp } from "../../store.ts";

export const TERMINAL_VIEW_ID = "terminal";

type TermMeta = { pid: number; generation: number; restarted: boolean };

export function TerminalView() {
  const hostRef = useRef<HTMLDivElement>(null);
  const connected = useApp().connected;
  const [problem, setProblem] = useState<string | null>(null);
  const [meta, setMeta] = useState<TermMeta | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !connected) return;
    const rootStyle = getComputedStyle(document.documentElement);
    const mono = rootStyle.getPropertyValue("--mono").trim() || "ui-monospace, monospace";
    const fontSize = Number.parseFloat(rootStyle.getPropertyValue("--fs-sm")) || 12.5;
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: mono,
      fontSize,
      theme: { background: "#0d0f14", foreground: "#e6e9f0", cursor: "#e6e9f0" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    const size = () => {
      fit.fit();
      return {
        cols: term.cols >= 2 ? term.cols : 80,
        rows: term.rows >= 1 ? term.rows : 24,
      };
    };
    let last = size();
    let applied = 0;
    const unsub = store.onTerminal((message) => {
      if (message.t === "term.error") {
        setProblem(message.message);
        return;
      }
      setProblem(null);
      if (message.t === "term.ready") {
        setMeta({ pid: message.pid, generation: message.generation, restarted: message.restarted });
        if (message.generation === applied) return;
        applied = message.generation;
        term.reset();
        if (message.restarted) term.writeln("[new shell]");
        term.write(message.backlog);
        return;
      }
      if (message.t === "term.data") {
        term.write(message.data);
        return;
      }
      term.writeln("[process exited]");
    });
    const onData = term.onData((data) => store.terminalInput(data));
    const observer = new ResizeObserver(() => {
      const next = size();
      if (next.cols === last.cols && next.rows === last.rows) return;
      last = next;
      store.terminalResize(next.cols, next.rows);
    });
    observer.observe(host);
    store.terminalOpen(last.cols, last.rows);
    return () => {
      observer.disconnect();
      onData.dispose();
      unsub();
      store.terminalClose();
      term.dispose();
    };
  }, [connected]);

  return (
    <div
      className={`focus-inner terminal-view${problem ? " has-error" : ""}`}
      data-view="terminal"
      data-terminal-tabs="1"
      data-terminal-pid={meta?.pid ?? ""}
      data-terminal-generation={meta?.generation ?? ""}
      data-terminal-restarted={meta?.restarted ? "true" : "false"}
      aria-label="Terminal"
    >
      {problem ? (
        <div className="empty" data-terminal-error>
          <strong>Terminal unavailable</strong>
          <p>{problem}</p>
        </div>
      ) : null}
      <div ref={hostRef} className="terminal-host" data-terminal-host />
    </div>
  );
}

export const TERMINAL_VIEW = defineView({
  id: TERMINAL_VIEW_ID,
  castLabel: "Terminal",
  title: "Terminal",
  Component: TerminalView,
});

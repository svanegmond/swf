import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { PTY_CLOSE, type PtyClientMessage, type PtyProfile } from "../../../../shared/pty.ts";

type PtyState = "connecting" | "live" | "ended" | "busy" | "idle";

/** A pty session on the factory host (the /pty route), drawn by xterm.js; it follows the panel's size. */
export function PtyView({ profile }: { profile: PtyProfile }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<PtyState>("connecting");
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const style = getComputedStyle(document.documentElement);
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: style.getPropertyValue("--font-code").trim() || "ui-monospace, monospace",
      fontSize: 13,
      theme: { background: style.getPropertyValue("--bg").trim() || "#0b0d10" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    let ws: WebSocket | undefined;
    const send = (message: PtyClientMessage) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(message));
    // Connect after layout has settled, so the pty starts at the size the panel really has.
    const frame = requestAnimationFrame(() => {
      fit.fit();
      const scheme = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${scheme}://${location.host}/pty?profile=${profile}&cols=${term.cols}&rows=${term.rows}`);
      ws.onopen = () => setState("live");
      ws.onmessage = (event) => typeof event.data === "string" && term.write(event.data);
      ws.onclose = (event) => setState(event.code === PTY_CLOSE.busy ? "busy" : event.code === PTY_CLOSE.idle ? "idle" : "ended");
    });
    const typed = term.onData((data) => send({ t: "input", data }));
    const observer = new ResizeObserver(() => {
      if (!ws) return;
      fit.fit();
      send({ t: "resize", cols: term.cols, rows: term.rows });
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      typed.dispose();
      if (ws) ws.onclose = ws.onmessage = ws.onopen = null;
      ws?.close();
      term.dispose();
    };
  }, [profile]);
  return (
    <div className="deck-view pty-view" data-view={profile} data-pty-state={state} aria-label={profile === "bv" ? "bv" : "Terminal"}>
      <div ref={host} className="pty-host" />
      {state === "busy" || state === "idle" || state === "ended" ? (
        <p className="pty-note">{state === "busy" ? "All terminal sessions are in use." : state === "idle" ? "Closed for being idle." : "Session ended."} Reopen the tab to start again.</p>
      ) : null}
    </div>
  );
}

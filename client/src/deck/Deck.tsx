import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { CronStatus } from "../../../shared/protocol.ts";
import { latestEntryIn, unseen, useBranchTree } from "../conversation-nav.ts";
import { useNarrow } from "../layout.ts";
import { useTeamState } from "../rooms.ts";
import { useSheetDrag } from "../sheet.ts";
import { conversationRun } from "../run-state.ts";
import { store, useApp, useConfig } from "../store.ts";
import { useTasks, useTeam, waitingOn } from "../team.ts";
import { Icon } from "../ui.tsx";
import { uiState, useUi } from "../uistate.ts";
import { useContexts, useSpendsToday } from "../usage.ts";
import { Board } from "./Board.tsx";
import { PtyView } from "./pty/PtyView.tsx";
import { CronView } from "./cron/CronView.tsx";
import { boardRows, deckSummary } from "./model.ts";
import { DECK_TABS, type DeckTabId } from "./tabs.ts";

/** Cron state for the Board and the summary line: read on mount, when cron.json changes, and each minute. */
function useCronStatus(): CronStatus | undefined {
  const cron = useConfig("cron");
  const [status, setStatus] = useState<CronStatus>();
  useEffect(() => {
    let current = true;
    const read = () => store.rpc<CronStatus>("cron_status").then((next) => current && setStatus(next)).catch(() => {});
    void read();
    const timer = setInterval(read, 60_000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [cron]);
  return status;
}

/** The newest assistant line of each listed conversation, read again (debounced) when `key` changes. */
function useLatestLines(convs: readonly number[], key: string): Record<number, string> {
  const app = useApp();
  const [lines, setLines] = useState<Record<number, string>>({});
  const list = convs.join(",");
  useEffect(() => {
    if (!app.connected || list === "") return;
    let current = true;
    const timer = setTimeout(() => {
      const fetches = list.split(",").map(Number).map((conv) =>
        store
          .rpc<{ items: { preview: string }[] }>("entries_summary", { conv, kinds: ["pi.assistant"], limit: 1 })
          .then((page): [number, string] | undefined => (page.items[0] ? [conv, page.items[0].preview] : undefined))
          .catch(() => undefined),
      );
      void Promise.all(fetches).then((pairs) => {
        if (current) setLines(Object.fromEntries(pairs.filter((pair) => pair !== undefined)));
      });
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [list, key, app.connected]);
  return lines;
}

function useNow(every: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}

/** Drag handle on the raised Deck's top edge; persists its height. */
function DeckSplitter() {
  return (
    <div
      className="splitter horizontal"
      data-resize="deck"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize the Deck"
      onPointerDown={(event) => {
        event.preventDefault();
        const startY = event.clientY;
        const start = uiState.get().deck.height;
        const target = event.currentTarget;
        target.setPointerCapture(event.pointerId);
        target.classList.add("dragging");
        const onMove = (move: PointerEvent) => uiState.setDeck({ height: start + startY - move.clientY });
        const onUp = () => {
          target.classList.remove("dragging");
          target.releasePointerCapture(event.pointerId);
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      }}
    />
  );
}

/**
 * The Deck: a tray along the bottom, under the Viewer and Talk. Lowered it is one summary line; raised it shows the
 * Board (every conversation at work) or a tool tab. On a phone it rises as a bottom sheet over the panel.
 */
export function Deck() {
  const app = useApp();
  const ui = useUi();
  const narrow = useNarrow();
  const sheetDrag = useSheetDrag(() => uiState.setDeck({ open: false }));
  const team = useTeamState();
  const tree = useBranchTree();
  const tasks = useTasks();
  const { agents } = useTeam();
  const cron = useCronStatus();
  const now = useNow(30_000);
  const { open, tab, height } = ui.deck;
  const input = useMemo(
    () => ({
      agents,
      tree,
      rootId: app.rootId,
      tasks,
      status: team.status,
      decisions: Object.fromEntries(Object.entries(waitingOn(agents, team)).map(([handle, wait]) => [handle, wait.decisions])),
      cron: cron?.jobs,
      run: (conv: number) => conversationRun(app, conv),
      unseen: (conv: number) => unseen(app, conv),
      showFinished: ui.showFinished,
    }),
    [agents, tree, app, tasks, team, cron, ui.showFinished],
  );
  const boardShown = open && tab === "board";
  // helpers and branches say what they do in their newest line, read only while the Board shows
  const workers = boardRows(input).filter((row) => row.kind !== "agent" && row.kind !== "cron" && row.conv !== undefined);
  const latest = useLatestLines(
    boardShown ? workers.map((row) => row.conv!) : [],
    workers.map((row) => `${row.conv}:${row.status}:${tree ? (latestEntryIn(tree, row.conv!) ?? 0) : 0}`).join(","),
  );
  const rows = useMemo(() => boardRows({ ...input, latest }), [input, latest]);
  const summary = deckSummary(rows, now);

  const convs = boardShown ? rows.flatMap((row) => (row.conv === undefined || row.kind === "cron" ? [] : [row.conv])) : [];
  const runs = convs.map((conv) => (conversationRun(app, conv).busy ? 1 : 0)).join("");
  const contexts = useContexts(convs, runs);
  const spends = useSpendsToday(convs, runs);

  const choose = useCallback(
    (id: DeckTabId) => (open && tab === id ? uiState.setDeck({ open: false }) : uiState.openDeck(id)),
    [open, tab],
  );

  const bodies: Record<DeckTabId, () => ReactNode> = {
    board: () => <Board rows={rows} contexts={contexts} spends={spends} activeId={app.activeId} hasArchived={tree?.hasArchived === true} now={now} />,
    cron: () => <CronView />,
    bv: () => <PtyView key="bv" profile="bv" />,
    terminal: () => <PtyView key="shell" profile="shell" />,
  };
  const body = open ? bodies[tab]() : null;

  return (
    <>
      {narrow && open && <div className="deck-scrim" data-deck-scrim onClick={() => uiState.setDeck({ open: false })} />}
      <section className={`deck${open ? " open" : ""}${narrow ? " sheet" : ""}`} data-deck data-open={open} aria-label="Deck">
        {open && !narrow && <DeckSplitter />}
        {narrow && open && <button type="button" className="sheet-handle" data-sheet-handle aria-label="Lower the Deck (drag down or tap)" onClick={() => uiState.setDeck({ open: false })} {...sheetDrag} />}
        <div className="deck-bar" role="tablist" aria-label="Deck tabs">
          {DECK_TABS.map((each) => (
            <button
              key={each.id}
              type="button"
              role="tab"
              className={`deck-tab${open && tab === each.id ? " active" : ""}`}
              data-deck-tab={each.id}
              aria-selected={open && tab === each.id}
              onClick={() => choose(each.id)}
            >
              {each.label}
            </button>
          ))}
          <button type="button" className="deck-summary" data-deck-summary onClick={() => uiState.setDeck({ open: !open })} title={open ? "Lower the Deck" : "Raise the Deck"}>
            {summary}
          </button>
          <button
            type="button"
            className="btn ghost sm icon-btn"
            data-action="deck-toggle"
            aria-expanded={open}
            aria-label={open ? "Lower the Deck" : "Raise the Deck"}
            title={open ? "Lower the Deck" : "Raise the Deck"}
            onClick={() => uiState.setDeck({ open: !open })}
          >
            <Icon name="down" size={14} />
          </button>
        </div>
        {open && (
          <div className="deck-body" role="tabpanel" data-deck-body={tab} style={narrow ? undefined : { height }}>
            {body}
          </div>
        )}
      </section>
    </>
  );
}

import type { ClientQuestion, ErrorCode, PlayerState, ServerFrame } from "@repo/validators";

export const WS_URL = process.env.NEXT_PUBLIC_WS_URL ?? "ws://localhost:8080";

export type ConnectionStatus =
  | "idle" // not signed in
  | "connecting"
  | "open"
  | "reconnecting"
  | "replaced"; // the same account connected somewhere else

type GameEnd = Extract<ServerFrame, { t: "GAME_END" }>["d"];

export type MatchView = {
  gid: string;
  /** end of the game on *this* machine's clock (corrected for server skew) */
  endAt: number;
  durationMs: number;
  you: { uid: string; rating: number };
  opponent: { uid: string; username: string | null; rating: number };
  question: ClientQuestion | null;
  players: PlayerState[];
  /** last ANSWER_RESULT; `seq` changes on every result so the UI can react to repeats */
  lastAnswer: { qid: string; ok: boolean; seq: number } | null;
  end: GameEnd | null;
};

export type RealtimeState = {
  status: ConnectionStatus;
  online: number | null;
  /** a sample of online usernames (may include you) */
  onlineUsers: string[];
  searching: boolean;
  match: MatchView | null;
  /** last ERROR frame; `seq` changes every time */
  error: { code: ErrorCode; gid?: string; seq: number } | null;
};

const INITIAL: RealtimeState = { status: "idle", online: null, onlineUsers: [], searching: false, match: null, error: null };
const MAX_BACKOFF_MS = 10_000;

/**
 * One websocket to the gateway for the whole app, as an external store
 * (`subscribe` / `getSnapshot` for useSyncExternalStore). Reconnects with backoff;
 * after a reconnect the gateway itself resumes a running search or game.
 */
export class RealtimeClient {
  private ws: WebSocket | null = null;
  private token: string | null = null;
  private state: RealtimeState = INITIAL;
  private readonly listeners = new Set<() => void>();
  private readonly frameListeners = new Set<(frame: ServerFrame) => void>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private seq = 0;

  // ---------- store ----------

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.state;

  getServerSnapshot = () => INITIAL;

  /** Every frame as it arrives (for one-off reactions such as navigation). */
  onFrame(listener: (frame: ServerFrame) => void): () => void {
    this.frameListeners.add(listener);
    return () => {
      this.frameListeners.delete(listener);
    };
  }

  private set(patch: Partial<RealtimeState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  private patchMatch(gid: string, patch: Partial<MatchView>) {
    if (this.state.match?.gid !== gid) return;
    this.set({ match: { ...this.state.match, ...patch } });
  }

  // ---------- connection ----------

  connect(token: string): void {
    if (this.token === token && this.ws) return;
    this.disconnect();
    this.token = token;
    this.open();
  }

  disconnect(): void {
    this.token = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000, "logout");
    this.attempts = 0;
    this.set(INITIAL);
  }

  private open() {
    if (!this.token) return;
    this.set({ status: this.attempts === 0 ? "connecting" : "reconnecting" });
    const ws = new WebSocket(`${WS_URL}/?token=${encodeURIComponent(`bearer ${this.token}`)}`);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempts = 0;
      this.set({ status: "open" });
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      let frame: ServerFrame;
      try {
        frame = JSON.parse(String(ev.data)) as ServerFrame;
      } catch {
        return;
      }
      this.handle(frame);
      for (const l of this.frameListeners) l(frame);
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return; // an old socket we replaced on purpose
      this.ws = null;
      if (ev.code === 4000) {
        this.set({ status: "replaced", searching: false });
        return;
      }
      if (!this.token) return;
      const delay = Math.min(MAX_BACKOFF_MS, 500 * 2 ** this.attempts++);
      this.set({ status: "reconnecting", searching: false });
      this.retryTimer = setTimeout(() => this.open(), delay);
    };
  }

  /** Reconnect after "replaced" (the user chose to play here). */
  reconnect(): void {
    if (this.token && !this.ws) {
      this.attempts = 0;
      this.open();
    }
  }

  private send(t: string, d?: unknown): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(d === undefined ? { t } : { t, d }));
    return true;
  }

  // ---------- actions ----------

  search(): boolean {
    // A finished game must not look like a new match to the search page.
    if (this.state.match?.end) this.set({ match: null });
    return this.send("MM_SEARCH");
  }

  cancelSearch(): void {
    if (this.send("MM_CANCEL")) this.set({ searching: false });
  }

  answer(gid: string, qid: string, answer: number): boolean {
    return this.send("ANSWER", { gid, qid, answer });
  }

  // ---------- frames ----------

  private handle(f: ServerFrame) {
    switch (f.t) {
      case "ONLINE":
        this.set({ online: f.d.count, onlineUsers: f.d.users ?? [] });
        return;
      case "MM_SEARCHING":
        this.set({ searching: true });
        return;
      case "MM_CANCELLED":
        this.set({ searching: false });
        return;
      case "ERROR":
        this.set({
          error: { code: f.d.code, gid: f.d.gid, seq: ++this.seq },
          ...(f.d.code === "ALREADY_IN_GAME" || f.d.code === "INTERNAL" ? { searching: false } : {}),
        });
        return;
      case "MATCH_FOUND": {
        const skew = Date.now() - f.d.now;
        const same = this.state.match?.gid === f.d.gid ? this.state.match : null;
        this.set({
          searching: false,
          match: {
            gid: f.d.gid,
            endAt: f.d.endAt + skew,
            durationMs: f.d.durationMs,
            you: f.d.you,
            opponent: f.d.opponent,
            question: same?.question ?? null,
            players: same?.players ?? [],
            lastAnswer: null,
            end: null,
          },
        });
        return;
      }
      case "QUESTION":
        this.patchMatch(f.d.gid, { question: f.d.question });
        return;
      case "STATE":
        this.patchMatch(f.d.gid, { players: f.d.players });
        return;
      case "ANSWER_RESULT":
        this.patchMatch(f.d.gid, { lastAnswer: { qid: f.d.qid, ok: f.d.ok, seq: ++this.seq } });
        return;
      case "GAME_END":
        this.patchMatch(f.d.gid, { end: f.d, players: f.d.scores });
        return;
      default:
        return;
    }
  }
}

/** username from the JWT payload (tokens issued before the realtime work lack it). */
export function tokenHasUsername(token: string): boolean {
  try {
    const payload = JSON.parse(atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));
    return typeof payload.username === "string";
  } catch {
    return false;
  }
}

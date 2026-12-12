import type { ClientQuestion, ServerFrame } from "@repo/validators";
import { chooseAnswer } from "./answer.ts";
import { LoadStats } from "./stats.ts";
import { thinkTimeSampler, type ThinkOptions } from "./think.ts";

export type BotOptions = {
  gatewayUrl: string;
  token: string;
  stats: LoadStats;
  /** chance each answer is right (default 0.9) */
  accuracy?: number;
  think?: ThinkOptions;
  /** pause between a GAME_END and the next search */
  restMinMs?: number;
  restMaxMs?: number;
  random?: () => number;
};

const MAX_BACKOFF_MS = 10_000;
/** don't send an answer this close to the end: it could arrive after endAt (GAME_ENDED) */
const END_MARGIN_MS = 150;

/**
 * One fake player, driven only by the public protocol, like the browser client:
 * connect -> MM_SEARCH -> answer questions -> GAME_END -> rest 1–3 s -> search again.
 * Reconnects with the client's backoff (500 ms · 2ⁿ, max 10 s) and stops on close code 4000.
 */
export class Bot {
  /** duels this bot saw to the end */
  duels = 0;
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempts = 0;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private gid: string | null = null;
  /** when the current game ends, on this machine's clock (corrected for skew, like the client) */
  private endAt = 0;
  private searching = false;
  private searchSentAt: number | null = null;
  /** question we're answering, and when each answer was sent (by qid) */
  private question: ClientQuestion | null = null;
  private answerTimer: ReturnType<typeof setTimeout> | null = null;
  private sentAt = new Map<string, number>();
  private readonly think: () => number;
  private readonly accuracy: number;
  private readonly random: () => number;

  constructor(private readonly opts: BotOptions) {
    this.accuracy = opts.accuracy ?? 0.9;
    this.random = opts.random ?? Math.random;
    this.think = thinkTimeSampler({ random: this.random, ...opts.think });
    opts.stats.bots++;
  }

  start(): void {
    this.stopped = false;
    this.open();
  }

  /** Leaves the queue if searching, then closes; resolves once the socket is closed. */
  stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.clearAnswer();
    const ws = this.ws;
    if (!ws || ws.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise((resolve) => {
      const done = setTimeout(resolve, 2_000);
      ws.addEventListener("close", () => (clearTimeout(done), resolve()));
      if (this.searching) this.send("MM_CANCEL");
      ws.close(1000, "bot stopped");
    });
  }

  // ---------- socket ----------

  private open(): void {
    if (this.stopped) return;
    const url = `${this.opts.gatewayUrl.replace(/\/$/, "")}/?token=${encodeURIComponent(`bearer ${this.opts.token}`)}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    let opened = false;

    ws.addEventListener("open", () => {
      opened = true;
      this.attempts = 0;
      this.opts.stats.opened();
    });
    ws.addEventListener("message", (ev) => {
      let f: ServerFrame;
      try {
        f = JSON.parse(String(ev.data)) as ServerFrame;
      } catch {
        return this.opts.stats.error("BAD_SERVER_FRAME");
      }
      this.onFrame(f);
    });
    ws.addEventListener("close", (ev) => {
      if (opened) this.opts.stats.closed();
      if (this.ws !== ws) return;
      this.ws = null;
      this.searching = false;
      this.clearAnswer();
      if (this.stopped) return;
      if (ev.code === 4000) {
        // Same account connected elsewhere: the real client stops here too.
        this.opts.stats.error("REPLACED");
        this.stopped = true;
        return;
      }
      this.opts.stats.error(opened ? "DISCONNECT" : "CONNECT_FAILED");
      const delay = Math.min(MAX_BACKOFF_MS, 500 * 2 ** this.attempts++);
      this.later(delay, () => this.open());
    });
  }

  private send(t: string, d?: unknown): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(d === undefined ? { t } : { t, d }));
    return true;
  }

  private later(ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (!this.stopped) fn();
    }, ms);
    this.timers.add(t);
  }

  // ---------- behaviour ----------

  private search(): void {
    if (this.stopped || this.gid || this.searching) return;
    if (this.send("MM_SEARCH")) this.searchSentAt = Date.now();
  }

  private rest(): number {
    const min = this.opts.restMinMs ?? 1_000;
    const max = this.opts.restMaxMs ?? 3_000;
    return min + this.random() * (max - min);
  }

  private clearAnswer(): void {
    if (this.answerTimer) clearTimeout(this.answerTimer);
    this.answerTimer = null;
  }

  /** Think, then answer the current question (again, if the last try was wrong). */
  private scheduleAnswer(): void {
    this.clearAnswer();
    const q = this.question;
    const gid = this.gid;
    if (!q || !gid) return;
    const wait = this.think();
    // Like a player watching the clock: no answer that would land after time is up.
    if (Date.now() + wait >= this.endAt - END_MARGIN_MS) return;
    this.answerTimer = setTimeout(() => {
      this.answerTimer = null;
      if (this.stopped || this.question !== q || this.gid !== gid) return;
      if (this.send("ANSWER", { gid, qid: q.id, answer: chooseAnswer(q, this.accuracy, this.random) })) {
        this.sentAt.set(q.id, Date.now());
        this.opts.stats.answersSent++;
      }
    }, wait);
  }

  private onFrame(f: ServerFrame): void {
    const stats = this.opts.stats;
    switch (f.t) {
      case "CONNECTED":
        // The gateway resumes a running game or search right after connecting; give it a moment.
        this.later(300, () => this.search());
        return;
      case "MM_SEARCHING":
        this.searching = true;
        this.searchSentAt ??= Date.now();
        return;
      case "MM_CANCELLED":
        this.searching = false;
        return;
      case "MATCH_FOUND":
        if (this.gid !== f.d.gid && this.searchSentAt !== null) stats.matchWait.record(Date.now() - this.searchSentAt);
        this.searchSentAt = null;
        this.searching = false;
        if (this.gid !== f.d.gid) this.watch(f.d.gid, f.d.endAt - f.d.now);
        this.endAt = f.d.endAt + (Date.now() - f.d.now);
        this.gid = f.d.gid;
        return;
      case "QUESTION":
        if (f.d.gid !== this.gid) return;
        this.question = f.d.question;
        this.scheduleAnswer();
        return;
      case "ANSWER_RESULT": {
        const sent = this.sentAt.get(f.d.qid);
        if (sent !== undefined) {
          stats.answerRtt.record(Date.now() - sent);
          this.sentAt.delete(f.d.qid);
        }
        if (f.d.ok) stats.answersCorrect++;
        // Wrong: the server keeps the same question, so try it again (a correct one brings a QUESTION).
        else if (this.question?.id === f.d.qid) this.scheduleAnswer();
        return;
      }
      case "GAME_END":
        if (f.d.gid !== this.gid) return;
        this.duels++;
        stats.gamesFinished++;
        this.leaveGame();
        this.later(this.rest(), () => this.search());
        return;
      case "ERROR":
        stats.error(f.d.code);
        this.onError(f.d.code);
        return;
      default:
        return; // ONLINE, STATE, PONG
    }
  }

  private leaveGame(): void {
    this.gid = null;
    this.question = null;
    this.sentAt.clear();
    this.clearAnswer();
  }

  /** If GAME_END hasn't come 15 s after the game should have ended, give up on it. */
  private watch(gid: string, msLeft: number): void {
    this.later(Math.max(0, msLeft) + 15_000, () => {
      if (this.gid !== gid) return;
      this.opts.stats.error("GAME_STUCK");
      this.leaveGame();
      this.search();
    });
  }

  private onError(code: string): void {
    switch (code) {
      case "ALREADY_SEARCHING":
        this.searching = true;
        return;
      case "ALREADY_IN_GAME":
        // A RESUME is on its way (MATCH_FOUND + QUESTION); if not, try again later.
        this.searchSentAt = null;
        this.later(2_000, () => this.search());
        return;
      case "TOO_FAST":
        if (this.question) this.later(200, () => this.scheduleAnswer());
        return;
      case "NO_GAME_SERVER":
      case "INTERNAL":
        this.searching = false;
        this.searchSentAt = null;
        this.later(2_000, () => this.search());
        return;
      case "GAME_ENDED":
        this.clearAnswer(); // GAME_END follows within a tick
        return;
      case "GAME_NOT_FOUND":
      case "NOT_IN_GAME":
        this.leaveGame(); // the game is gone: look for a new one
        this.later(2_000, () => this.search());
        return;
      default:
        return;
    }
  }
}

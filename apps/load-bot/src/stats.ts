import { LatencyHistogram } from "@repo/redis";

/** What one process reports (JSON-safe), and what the runner adds up. */
export type StatsReport = {
  bots: number;
  /** sockets open right now */
  connected: number;
  connectedPeak: number;
  /** GAME_END frames received (each duel between two bots counts twice) */
  gamesFinished: number;
  answersSent: number;
  answersCorrect: number;
  /** ERROR frames by code, plus DISCONNECT / CONNECT_FAILED / REPLACED */
  errors: Record<string, number>;
  /** ANSWER sent -> ANSWER_RESULT received, as seen by the bot */
  answerRtt: number[];
  /** MM_SEARCH sent -> MATCH_FOUND received */
  matchWait: number[];
};

/**
 * Counters shared by every bot in one process. Latencies go into fixed-bucket histograms so
 * the runner can add the processes together (percentiles themselves can't be combined).
 */
export class LoadStats {
  bots = 0;
  connected = 0;
  connectedPeak = 0;
  gamesFinished = 0;
  answersSent = 0;
  answersCorrect = 0;
  readonly errors: Record<string, number> = {};
  readonly answerRtt = new LatencyHistogram();
  readonly matchWait = new LatencyHistogram();

  error(code: string): void {
    this.errors[code] = (this.errors[code] ?? 0) + 1;
  }

  opened(): void {
    this.connected++;
    this.connectedPeak = Math.max(this.connectedPeak, this.connected);
  }

  closed(): void {
    this.connected = Math.max(0, this.connected - 1);
  }

  report(): StatsReport {
    return {
      bots: this.bots,
      connected: this.connected,
      connectedPeak: this.connectedPeak,
      gamesFinished: this.gamesFinished,
      answersSent: this.answersSent,
      answersCorrect: this.answersCorrect,
      errors: { ...this.errors },
      answerRtt: [...this.answerRtt.counts],
      matchWait: [...this.matchWait.counts],
    };
  }
}

/** Sum of several processes' reports. Peak connections are summed too (an upper bound). */
export function mergeReports(reports: readonly StatsReport[]): StatsReport {
  const out: StatsReport = {
    bots: 0,
    connected: 0,
    connectedPeak: 0,
    gamesFinished: 0,
    answersSent: 0,
    answersCorrect: 0,
    errors: {},
    answerRtt: new LatencyHistogram().counts,
    matchWait: new LatencyHistogram().counts,
  };
  const rtt = new LatencyHistogram();
  const wait = new LatencyHistogram();
  for (const r of reports) {
    out.bots += r.bots;
    out.connected += r.connected;
    out.connectedPeak += r.connectedPeak;
    out.gamesFinished += r.gamesFinished;
    out.answersSent += r.answersSent;
    out.answersCorrect += r.answersCorrect;
    for (const [code, n] of Object.entries(r.errors)) out.errors[code] = (out.errors[code] ?? 0) + n;
    rtt.merge(r.answerRtt);
    wait.merge(r.matchWait);
  }
  out.answerRtt = rtt.counts;
  out.matchWait = wait.counts;
  return out;
}

export const totalErrors = (r: Pick<StatsReport, "errors">) => Object.values(r.errors).reduce((a, b) => a + b, 0);

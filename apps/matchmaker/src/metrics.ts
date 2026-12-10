/** Rolling window of match wait times (spec 13 §2.6). */
export class WaitStats {
  private readonly samples: number[] = [];

  constructor(private readonly capacity = 1000) {}

  record(waitMs: number): void {
    this.samples.push(waitMs);
    if (this.samples.length > this.capacity) this.samples.shift();
  }

  get count(): number {
    return this.samples.length;
  }

  /** p in [0, 100]; null with no samples. */
  percentile(p: number): number | null {
    if (this.samples.length === 0) return null;
    const sorted = [...this.samples].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx]!;
  }

  summary(): { count: number; p50: number | null; p95: number | null } {
    return { count: this.count, p50: this.percentile(50), p95: this.percentile(95) };
  }
}

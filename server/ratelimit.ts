/** 限流（SPEC §19.3）：固定一分钟的窗口，超了回 429。进程内计数，重启清零。 */
export class RateLimiter {
  private hits = new Map<string, { start: number; n: number }>();
  constructor(
    private limit: number,
    private windowMs = 60_000,
    private now: () => number = () => Date.now()
  ) {}

  /** 记 cost 次；超了返回 false（不记）。 */
  take(key: string, cost = 1): boolean {
    const t = this.now();
    let h = this.hits.get(key);
    if (!h || t - h.start >= this.windowMs) {
      h = { start: t, n: 0 };
      this.hits.set(key, h);
    }
    if (h.n + cost > this.limit) return false;
    h.n += cost;
    if (this.hits.size > 10_000) this.sweep(t);
    return true;
  }

  /** 还一次（例：登录对了，不算「试错」）。 */
  give(key: string): void {
    const h = this.hits.get(key);
    if (h && h.n > 0) h.n -= 1;
  }

  /** 满了没有（只看，不记）。 */
  full(key: string): boolean {
    const h = this.hits.get(key);
    return !!h && this.now() - h.start < this.windowMs && h.n >= this.limit;
  }

  private sweep(t: number) {
    for (const [k, h] of this.hits) if (t - h.start >= this.windowMs) this.hits.delete(k);
  }
}

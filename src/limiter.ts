export interface LimiterOptions {
  maxPerSecond?: number;
  maxInFlight?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_MAX_PER_SECOND = 10;
const DEFAULT_MAX_IN_FLIGHT = 5;

/**
 * Strict pacing limiter (10 req/s, capacity 1) plus concurrency semaphore (5 in flight).
 * Queues excess calls rather than rejecting them so bursty parallel tool calls stay smooth.
 */
export class Limiter {
  private readonly minIntervalMs: number;
  private readonly maxInFlight: number;
  private readonly now: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;

  private inFlight = 0;
  private nextAllowedAt = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(options: LimiterOptions = {}) {
    const maxPerSecond = options.maxPerSecond ?? DEFAULT_MAX_PER_SECOND;
    this.minIntervalMs = 1000 / maxPerSecond;
    this.maxInFlight = options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT;
    this.now = options.now ?? (() => Date.now());
    this.sleepFn = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async schedule<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquireSlot();
    try {
      await this.pace();
      return await fn();
    } finally {
      this.releaseSlot();
    }
  }

  private acquireSlot(): Promise<void> {
    if (this.inFlight < this.maxInFlight) {
      this.inFlight += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.waiters.push(() => {
        this.inFlight += 1;
        resolve();
      });
    });
  }

  private releaseSlot(): void {
    this.inFlight -= 1;
    const next = this.waiters.shift();
    if (next) next();
  }

  private async pace(): Promise<void> {
    const current = this.now();
    const scheduledAt = Math.max(current, this.nextAllowedAt);
    this.nextAllowedAt = scheduledAt + this.minIntervalMs;
    const waitMs = scheduledAt - current;
    if (waitMs > 0) {
      await this.sleepFn(waitMs);
    }
  }
}

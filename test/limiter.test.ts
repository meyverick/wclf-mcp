import { describe, expect, test } from "bun:test";
import { Limiter } from "../src/limiter.ts";

describe("Limiter", () => {
  test("30 simultaneous calls never exceed 10 requests per second", async () => {
    let clock = 0;
    const timestamps: number[] = [];
    const limiter = new Limiter({
      maxPerSecond: 10,
      maxInFlight: 5,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });

    await Promise.all(
      Array.from({ length: 30 }, () =>
        limiter.schedule(async () => {
          timestamps.push(clock);
        }),
      ),
    );

    expect(timestamps).toHaveLength(30);
    for (const start of timestamps) {
      const inWindow = timestamps.filter((t) => t >= start && t < start + 1000).length;
      expect(inWindow).toBeLessThanOrEqual(10);
    }
  });

  test("20 pending calls never exceed 5 in flight", async () => {
    let active = 0;
    let maxActive = 0;
    const limiter = new Limiter({
      maxPerSecond: 1000,
      maxInFlight: 5,
      sleep: async () => {},
    });

    await Promise.all(
      Array.from({ length: 20 }, () =>
        limiter.schedule(async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await Bun.sleep(5);
          active -= 1;
        }),
      ),
    );

    expect(maxActive).toBeLessThanOrEqual(5);
  });
});

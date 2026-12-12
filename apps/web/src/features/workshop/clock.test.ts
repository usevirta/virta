import { timeLeft, UserId } from "@virta/schema";
import { expect, it, vi } from "vitest";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { clock, measureOffset } from "./clock";
it("rounds up the remaining seconds and catches up after sleep without counting ticks", () => {
  vi.useFakeTimers();
  try {
    const timer = {
      startedBy: UserId.parse("11111111-2222-4333-8444-555555555555"),
      durationMs: 7200000,
      endsAt: new Date(Date.now() + 7200000).toISOString(),
    };
    expect(clock(timeLeft(timer, Date.now()))).toBe("120:00");
    vi.advanceTimersByTime(7199999);
    expect(clock(timeLeft(timer, Date.now()))).toBe("00:01");
    vi.advanceTimersByTime(60000);
    expect(clock(timeLeft(timer, Date.now()))).toBe("00:00");
  } finally {
    vi.useRealTimers();
  }
});

it("aligns fast and slow clients using the midpoint of each round trip", async () => {
  vi.useFakeTimers();
  try {
    const start = Date.UTC(2026, 0, 1);
    const timer = {
      startedBy: UserId.parse("11111111-2222-4333-8444-555555555555"),
      durationMs: 60000,
      endsAt: new Date(start + 60000).toISOString(),
    };
    for (const [skew, latency] of [
      [120000, 40],
      [-90000, 110],
    ] as const) {
      vi.setSystemTime(start + skew);
      const { client } = fakeApi({
        "GET /health/time": () => {
          vi.advanceTimersByTime(latency * 2);
          return jsonResponse({ now: start + latency });
        },
      });
      const offset = await measureOffset(client);
      expect(offset).toBe(-skew);
      vi.setSystemTime(start + 15000 + skew);
      expect(timeLeft(timer, Date.now() + (offset ?? 0))).toBe(45000);
    }
  } finally {
    vi.useRealTimers();
  }
});

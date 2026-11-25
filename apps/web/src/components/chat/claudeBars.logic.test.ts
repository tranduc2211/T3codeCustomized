import { describe, expect, it } from "vite-plus/test";

import {
  cacheCosts,
  decideCache,
  formatResetCountdown,
  newerUsageSnapshot,
  nextUsageBackoffMs,
  usageSnapshotOf,
  usageTone,
} from "./claudeBars.logic";

const reply = {
  at: 1_000_000,
  model: "claude-opus-5-5",
  prefixTokens: 200_000,
  outputTokens: 2_000,
  ttlMinutes: 60 as const,
  compacted: false,
};

describe("usage bar", () => {
  it("colors by used percent", () => {
    expect([usageTone(10), usageTone(60), usageTone(85)]).toEqual(["orange", "yellow", "red"]);
  });

  it("doubles the backoff up to ten minutes", () => {
    expect(nextUsageBackoffMs(60_000)).toBe(120_000);
    expect(nextUsageBackoffMs(480_000)).toBe(600_000);
  });

  it("treats unavailable limits as no reading and keeps the newer snapshot", () => {
    const window = { id: "five_hour", kind: "session", usedPercent: 40, resetsAt: null };
    expect(
      usageSnapshotOf({ checkedAt: "2026-01-01T00:00:00Z", windows: [], unavailable: {} }),
    ).toBeNull();
    const snap = usageSnapshotOf({
      checkedAt: "2026-01-01T00:00:00Z",
      windows: [window as never],
    });
    expect(snap?.session?.usedPercent).toBe(40);
    const older = { checkedAt: 1, session: null, weekly: null };
    expect(newerUsageSnapshot(older, snap)).toBe(snap);
  });

  it("formats reset countdowns", () => {
    expect(formatResetCountdown((4 * 24 + 3) * 3_600_000)).toBe("4d 3h");
    expect(formatResetCountdown(2 * 3_600_000 + 5 * 60_000)).toBe("2h 05m");
    expect(formatResetCountdown(12 * 60_000 + 9_000)).toBe("12m 09s");
    expect(formatResetCountdown(-1)).toBe("");
  });
});

describe("cache bar", () => {
  it("prices warm and cold turns with the 1h write multiplier", () => {
    const [warm, cold] = cacheCosts(reply)!;
    expect(warm).toBeCloseTo((198_000 * 0.2 + 2_000 * 8) / 1e6);
    expect(cold).toBeCloseTo((200_000 * 8) / 1e6);
  });

  it("is green while warm, yellow in the last 15 minutes of a 1h cache, red once expired", () => {
    expect(decideCache(reply, reply.at + 10 * 60_000, null).kind).toBe("warm");
    expect(decideCache(reply, reply.at + 50 * 60_000, null).kind).toBe("warning");
    const expired = decideCache(reply, reply.at + 61 * 60_000, null);
    expect(expired).toMatchObject({ kind: "cold", reset: "expired", tone: "red" });
  });

  it("calls a cheap rebuild orange and flags a model switch", () => {
    const small = { ...reply, prefixTokens: 20_000, outputTokens: 500 };
    expect(decideCache(small, small.at + 61 * 60_000, null).tone).toBe("orange");
    expect(decideCache(reply, reply.at, "claude-sonnet-5-5")).toMatchObject({ reset: "model" });
    expect(decideCache({ ...reply, compacted: true }, reply.at, "claude-sonnet-5-5")).toMatchObject(
      { reset: "compact" },
    );
  });
});

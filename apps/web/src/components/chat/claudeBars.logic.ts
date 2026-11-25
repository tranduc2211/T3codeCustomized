import type { ClaudeCacheReply, ServerProviderUsageWindow } from "@t3tools/contracts";

export type BarTone = "green" | "yellow" | "orange" | "red";

export function usageTone(usedPercent: number): BarTone {
  if (usedPercent >= 85) return "red";
  if (usedPercent >= 60) return "yellow";
  return "orange";
}

export const USAGE_REFRESH_MS = 60_000;
const USAGE_BACKOFF_MAX_MS = 600_000;

/** 60s -> 120s -> 240s -> ... capped at 10 minutes, as the standalone bar did on HTTP 429. */
export function nextUsageBackoffMs(currentMs: number): number {
  return Math.min(USAGE_BACKOFF_MAX_MS, Math.max(USAGE_REFRESH_MS, currentMs) * 2);
}

export interface UsageSnapshot {
  readonly checkedAt: number;
  readonly session: ServerProviderUsageWindow | null;
  readonly weekly: ServerProviderUsageWindow | null;
}

export function usageSnapshotOf(
  limits:
    | {
        readonly checkedAt: string;
        readonly windows: readonly ServerProviderUsageWindow[];
        readonly unavailable?: unknown;
      }
    | null
    | undefined,
): UsageSnapshot | null {
  if (!limits || limits.unavailable !== undefined) return null;
  const checkedAt = Date.parse(limits.checkedAt);
  const session = limits.windows.find((window) => window.id === "five_hour") ?? null;
  const weekly = limits.windows.find((window) => window.id === "seven_day") ?? null;
  if (!Number.isFinite(checkedAt) || (session === null && weekly === null)) return null;
  return { checkedAt, session, weekly };
}

export function newerUsageSnapshot(
  a: UsageSnapshot | null,
  b: UsageSnapshot | null,
): UsageSnapshot | null {
  if (a === null) return b;
  if (b === null) return a;
  return b.checkedAt > a.checkedAt ? b : a;
}

/** "2h 05m" / "4d 3h" / "12m 09s"; empty once the reset has passed. */
export function formatResetCountdown(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const total = Math.floor(ms / 1000);
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

// Rules and prices follow cache-maxxing (github.com/5m0k3/cache-maxxing, MIT), hooks/logic.ts.

const CACHE_REBUILD_LIMIT_USD = 0.5;
const CACHE_WARN_MINUTES = 15;
const CACHE_LONG_CHAT_TOKENS = 300_000;

/** USD per million tokens: [input, cache read]. */
const PRICES: Readonly<Record<string, readonly [number, number]>> = {
  "fable-5-2": [8, 0.2],
  "mythos-5-2": [8, 0.2],
  "fable-5-1": [10, 0.25],
  "mythos-5-1": [10, 0.25],
  "fable-5": [10, 1],
  "mythos-5": [10, 1],
  "opus-5-5": [4, 0.2],
  "opus-5": [5, 0.5],
  "opus-4-8": [5, 0.5],
  "opus-4-7": [5, 0.5],
  "opus-4-6": [5, 0.5],
  "opus-4-5": [5, 0.5],
  "opus-4-1": [15, 1.5],
  "opus-4": [15, 1.5],
  "sonnet-5-5": [2, 0.1],
  "sonnet-5": [2, 0.2],
  "sonnet-4-6": [3, 0.3],
  "sonnet-4-5": [3, 0.3],
  "sonnet-4": [3, 0.3],
  "haiku-5-5": [0.1, 0.01],
  "haiku-4-5": [1, 0.1],
};

const MODEL_PATTERN = /claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?=$|-\d{8}|\[|@|-v\d|-fast|:)/;

function claudeModelKey(model: string | null | undefined): string | null {
  const match = MODEL_PATTERN.exec((model ?? "").toLowerCase());
  if (!match) return null;
  return match[3] ? `${match[1]}-${match[2]}-${match[3]}` : `${match[1]}-${match[2]}`;
}

function priceOf(model: string, prefixTokens: number): readonly [number, number] | null {
  const key = claudeModelKey(model);
  const price = key ? PRICES[key] : undefined;
  if (!price) return null;
  const tier = key === "haiku-5-5" && prefixTokens > 100_000 ? 5 : 1;
  const fast = model.toLowerCase().includes("-fast") ? 2 : 1;
  return [price[0] * tier * fast, price[1] * tier * fast];
}

/** [next message while warm, next message once the cache is rebuilt], in USD. */
export function cacheCosts(
  reply: Pick<ClaudeCacheReply, "model" | "prefixTokens" | "outputTokens" | "ttlMinutes">,
): readonly [number, number] | null {
  const price = priceOf(reply.model, reply.prefixTokens);
  if (!price) return null;
  const [input, read] = price;
  const write = input * (reply.ttlMinutes >= 60 ? 2 : 1.25);
  const output = Math.min(reply.outputTokens, reply.prefixTokens);
  return [
    ((reply.prefixTokens - output) * read + output * write) / 1e6,
    (reply.prefixTokens * write) / 1e6,
  ];
}

export function formatUsd(usd: number): string {
  if (usd < 0.01) return "<$0.01";
  const cents = Math.round(usd * 100) / 100;
  return cents < 10 ? `$${cents.toFixed(2)}` : `$${cents.toFixed(0)}`;
}

export function formatTokens(count: number): string {
  if (count >= 999_500) return `${Number((count / 1e6).toFixed(1))}M`;
  if (count >= 1000) return `${Math.round(count / 1000)}K`;
  return String(count);
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

export type CacheReset = "expired" | "model" | "compact";

export type CacheDecision =
  | {
      readonly kind: "cold";
      readonly tone: "red" | "orange";
      readonly reset: CacheReset;
      readonly coldUsd: number | null;
      readonly ratio: number | null;
      readonly big: boolean;
    }
  | {
      readonly kind: "warning";
      readonly tone: "yellow";
      readonly leftMs: number;
      readonly warmUsd: number | null;
      readonly coldUsd: number | null;
      readonly ratio: number | null;
    }
  | {
      readonly kind: "warm";
      readonly tone: "green";
      readonly leftMinutes: number;
      readonly warmUsd: number | null;
      readonly longChat: boolean;
    };

/** cache-maxxing's decideBase(), dollars style. */
export function decideCache(
  reply: ClaudeCacheReply,
  now: number,
  selectedModel: string | null,
): CacheDecision {
  const selectedKey = claudeModelKey(selectedModel);
  const modelChanged =
    !reply.compacted && selectedKey !== null && selectedKey !== claudeModelKey(reply.model);
  const effective =
    modelChanged && selectedModel !== null ? { ...reply, model: selectedModel } : reply;
  const leftMs = effective.at + effective.ttlMinutes * 60_000 - now;
  const costs = cacheCosts(effective);
  const rawRatio = costs && costs[0] > 0 ? Math.round(costs[1] / costs[0]) : null;
  const ratio = rawRatio !== null && rawRatio >= 2 ? rawRatio : null;
  const reset: CacheReset | null = effective.compacted
    ? "compact"
    : modelChanged
      ? "model"
      : leftMs <= 0
        ? "expired"
        : null;
  if (reset !== null) {
    const big = costs ? costs[1] >= CACHE_REBUILD_LIMIT_USD : effective.prefixTokens >= 60_000;
    return {
      kind: "cold",
      tone: big ? "red" : "orange",
      reset,
      coldUsd: costs?.[1] ?? null,
      ratio,
      big,
    };
  }
  if (effective.ttlMinutes >= 60 && leftMs <= CACHE_WARN_MINUTES * 60_000) {
    return {
      kind: "warning",
      tone: "yellow",
      leftMs,
      warmUsd: costs?.[0] ?? null,
      coldUsd: costs?.[1] ?? null,
      ratio,
    };
  }
  return {
    kind: "warm",
    tone: "green",
    leftMinutes: Math.ceil(leftMs / 60_000),
    warmUsd: costs?.[0] ?? null,
    longChat: effective.prefixTokens >= CACHE_LONG_CHAT_TOKENS,
  };
}

import {
  type EnvironmentId,
  type ServerProvider,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  type BarTone,
  formatResetCountdown,
  newerUsageSnapshot,
  nextUsageBackoffMs,
  USAGE_REFRESH_MS,
  usageSnapshotOf,
  usageTone,
} from "./claudeBars.logic";

const UsageSnapshotSchema = Schema.NullOr(
  Schema.Struct({
    checkedAt: Schema.Number,
    session: Schema.NullOr(ServerProviderUsageWindow),
    weekly: Schema.NullOr(ServerProviderUsageWindow),
  }),
);

export const TONE_TEXT: Record<BarTone, string> = {
  green: "text-success",
  yellow: "text-warning",
  orange: "text-claude-usage",
  red: "text-destructive",
};

const TONE_FILL: Record<BarTone, string> = {
  green: "bg-success",
  yellow: "bg-warning",
  orange: "bg-claude-usage",
  red: "bg-destructive",
};

type RefreshNotice = { readonly kind: "updated" | "blocked"; readonly at: number };

function refreshedLimits(result: unknown, instanceId: string) {
  if (!AsyncResult.isAsyncResult(result) || !AsyncResult.isSuccess(result)) return undefined;
  const providers = (result.value as { readonly providers?: readonly ServerProvider[] }).providers;
  return providers?.find((provider) => provider.instanceId === instanceId)?.usageLimits;
}

/** Claude's 5-hour and weekly limits, pinned to the top center of the window for Claude threads. */
export function ClaudeUsageBar(props: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider | null;
}) {
  const provider = props.provider?.driver === "claudeAgent" ? props.provider : null;
  if (provider === null) return null;
  return (
    <ClaudeUsageBarContent
      key={`${props.environmentId}:${provider.instanceId}`}
      environmentId={props.environmentId}
      provider={provider}
    />
  );
}

function ClaudeUsageBarContent({
  environmentId,
  provider,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
}) {
  const gt = useGT();
  const instanceId = provider.instanceId;
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [stored, setStored] = useLocalStorage(
    `t3code-custom:claude-usage:${environmentId}:${instanceId}`,
    null,
    UsageSnapshotSchema,
  );
  const current = usageSnapshotOf(provider.usageLimits);
  const shown = newerUsageSnapshot(stored, current);
  const [now, setNow] = useState(() => Date.now());
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [notice, setNotice] = useState<RefreshNotice | null>(null);
  const delayRef = useRef(USAGE_REFRESH_MS);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists the newest reading to localStorage so a blocked startup still shows numbers
  useEffect(() => {
    if (current !== null && (stored === null || current.checkedAt > stored.checkedAt)) {
      setStored(current);
    }
  }, [current, stored, setStored]);

  const refresh = async (manual: boolean) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const result = await refreshProviders({ environmentId, input: { instanceId } });
      const limits = refreshedLimits(result, instanceId);
      const ok = limits !== undefined && usageSnapshotOf(limits) !== null;
      // A manual F5 never lengthens the automatic backoff.
      if (ok) delayRef.current = USAGE_REFRESH_MS;
      else if (!manual) delayRef.current = nextUsageBackoffMs(delayRef.current);
      const at = Date.now();
      setRetryAt(ok ? null : at + delayRef.current);
      if (manual) setNotice({ kind: ok ? "updated" : "blocked", at });
    } finally {
      inFlightRef.current = false;
    }
  };

  const schedule = (delayMs: number) => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (document.visibilityState !== "visible") {
        schedule(USAGE_REFRESH_MS);
        return;
      }
      void refresh(false).finally(() => schedule(delayRef.current));
    }, delayMs);
  };
  const startPolling = useEffectEvent(() => schedule(USAGE_REFRESH_MS));
  const refreshNow = useEffectEvent(() => {
    void refresh(true).finally(() => schedule(delayRef.current));
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the polling timer, the 1s countdown clock and the global F5 key
  useEffect(() => {
    startPolling();
    const tick = setInterval(() => {
      if (document.visibilityState === "visible") setNow(Date.now());
    }, 1000);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "F5" || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
        return;
      event.preventDefault();
      refreshNow();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      clearInterval(tick);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  if (shown === null) return null;
  const stale = retryAt !== null || current === null;
  const ageMinutes = Math.max(0, Math.round((now - shown.checkedAt) / 60_000));
  const windows = [
    { label: "5h", window: shown.session },
    { label: "7d", window: shown.weekly },
  ].filter((entry) => entry.window !== null);
  const showNotice = notice !== null && now - notice.at < 4000;

  return (
    <Tooltip>
      <TooltipTrigger
        render={<div />}
        className="pointer-events-auto fixed top-[var(--workspace-controls-top,0.375rem)] left-1/2 z-40 flex h-6 -translate-x-1/2 items-center gap-3 rounded-full border border-border/70 bg-popover/95 px-3 text-xs tabular-nums shadow-sm [-webkit-app-region:no-drag]"
      >
        <span className="font-medium text-claude-usage">✻ Claude</span>
        {windows.map(({ label, window }) => {
          const percent = Math.round(window!.usedPercent);
          const tone = usageTone(percent);
          const resetsAt = window!.resetsAt ? Date.parse(window!.resetsAt) : Number.NaN;
          const countdown = formatResetCountdown(resetsAt - now);
          return (
            <span key={label} className="flex items-center gap-1.5">
              <span className="text-muted-foreground">{label}</span>
              <span className="h-2 w-[90px] overflow-hidden rounded-full bg-muted">
                <span
                  className={cn("block h-full rounded-full", TONE_FILL[tone])}
                  style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
                />
              </span>
              <span className={cn("font-medium", TONE_TEXT[tone])}>{percent}%</span>
              {countdown ? <span className="text-muted-foreground">{countdown}</span> : null}
            </span>
          );
        })}
        {showNotice ? (
          <span className={notice.kind === "updated" ? "text-success" : "text-warning"}>
            {notice.kind === "updated" ? gt("F5: updated") : gt("F5: blocked")}
          </span>
        ) : stale ? (
          <span className="text-warning">
            {retryAt !== null
              ? gt("⏳ retry in {seconds}s · {minutes}m old", {
                  seconds: Math.max(0, Math.ceil((retryAt - now) / 1000)),
                  minutes: ageMinutes,
                })
              : gt("{minutes}m old", { minutes: ageMinutes })}
          </span>
        ) : null}
      </TooltipTrigger>
      <TooltipPopup side="bottom">{gt("Claude usage · F5 to refresh")}</TooltipPopup>
    </Tooltip>
  );
}

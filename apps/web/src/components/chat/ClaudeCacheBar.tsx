import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { XIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { TONE_TEXT } from "./ClaudeUsageBar";
import {
  type CacheDecision,
  decideCache,
  formatClock,
  formatTokens,
  formatUsd,
} from "./claudeBars.logic";

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DismissedSchema = Schema.Boolean;

/** Prompt-cache status for a Claude thread, after cache-maxxing's status line. */
export function ClaudeCacheBar(props: {
  readonly environmentId: EnvironmentId;
  readonly threadKey: string;
  readonly driver: string | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly sessionId: string | null;
  readonly selectedModel: string | null;
  readonly maxContextTokens: number | null;
}) {
  if (props.driver !== "claudeAgent" || props.providerInstanceId === null) return null;
  return (
    <ClaudeCacheBarContent
      key={props.threadKey}
      {...props}
      providerInstanceId={props.providerInstanceId}
    />
  );
}

function ClaudeCacheBarContent(props: {
  readonly environmentId: EnvironmentId;
  readonly threadKey: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly sessionId: string | null;
  readonly selectedModel: string | null;
  readonly maxContextTokens: number | null;
}) {
  const gt = useGT();
  const [dismissed, setDismissed] = useLocalStorage(
    `t3code-custom:claude-cache-hidden:${props.threadKey}`,
    false,
    DismissedSchema,
  );
  const sessionId =
    props.sessionId !== null && SESSION_ID_PATTERN.test(props.sessionId) ? props.sessionId : null;
  const query = useEnvironmentQuery(
    sessionId === null || dismissed
      ? null
      : serverEnvironment.claudeCacheStatus({
          environmentId: props.environmentId,
          input: { providerInstanceId: props.providerInstanceId, sessionId },
        }),
  );
  const [now, setNow] = useState(() => Date.now());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 1s clock for the cache countdown
  useEffect(() => {
    if (dismissed) return;
    const tick = setInterval(() => {
      if (document.visibilityState === "visible") setNow(Date.now());
    }, 1000);
    return () => clearInterval(tick);
  }, [dismissed]);

  if (dismissed) return null;
  const reply = query.data?.reply ?? null;
  const decision = reply === null ? null : decideCache(reply, now, props.selectedModel);
  const used =
    reply === null
      ? null
      : props.maxContextTokens !== null && props.maxContextTokens > 0
        ? `${formatTokens(reply.prefixTokens)}/${formatTokens(props.maxContextTokens)}`
        : formatTokens(reply.prefixTokens);

  const text = (() => {
    if (decision === null) return gt("Cache: starts after first reply");
    return describe(decision, used ?? "", gt);
  })();

  return (
    <div className="mb-1 flex items-center gap-2 px-2 text-xs tabular-nums">
      <span
        className={cn(
          "min-w-0 truncate",
          decision ? TONE_TEXT[decision.tone] : "text-muted-foreground",
        )}
      >
        {text}
      </span>
      <button
        type="button"
        className="ml-auto shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        aria-label={gt("Hide cache bar for this thread")}
        onClick={() => setDismissed(true)}
      >
        <XIcon className="size-3" />
      </button>
    </div>
  );
}

function describe(decision: CacheDecision, used: string, gt: ReturnType<typeof useGT>): string {
  const usd = (value: number | null) => (value === null ? "?" : formatUsd(value));
  switch (decision.kind) {
    case "warm":
      return decision.longChat
        ? gt(
            "● {minutes} min left · next ≈ {warm} · {used} · Keep going, start new chat when done",
            {
              minutes: decision.leftMinutes,
              warm: usd(decision.warmUsd),
              used,
            },
          )
        : gt("● {minutes} min left · next ≈ {warm} · {used} · Keep going", {
            minutes: decision.leftMinutes,
            warm: usd(decision.warmUsd),
            used,
          });
    case "warning":
      return decision.ratio !== null
        ? gt("● {clock} left · next ≈ {warm}, later ≈ {cold} ({ratio}× more) · Reply soon", {
            clock: formatClock(decision.leftMs),
            warm: usd(decision.warmUsd),
            cold: usd(decision.coldUsd),
            ratio: decision.ratio,
          })
        : gt("● {clock} left · next ≈ {warm}, later ≈ {cold} · Reply soon", {
            clock: formatClock(decision.leftMs),
            warm: usd(decision.warmUsd),
            cold: usd(decision.coldUsd),
          });
    case "cold": {
      const reason =
        decision.reset === "compact"
          ? gt("Chat compacted")
          : decision.reset === "model"
            ? gt("Model changed")
            : gt("Cache expired");
      return decision.big
        ? gt("● {reason} · next ≈ {cold} to rebuild · {used} · Start a new chat", {
            reason,
            cold: usd(decision.coldUsd),
            used,
          })
        : gt("● {reason} · next ≈ {cold} to rebuild · {used} · Small chat, keep going", {
            reason,
            cold: usd(decision.coldUsd),
            used,
          });
    }
  }
}

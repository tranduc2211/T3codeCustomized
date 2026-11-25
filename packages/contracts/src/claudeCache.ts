import * as Schema from "effect/Schema";

import { ProviderInstanceId } from "./providerInstance.ts";

export const ClaudeCacheStatusInput = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  sessionId: Schema.String.check(
    Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
  ),
});
export type ClaudeCacheStatusInput = typeof ClaudeCacheStatusInput.Type;

/** The last main-chat reply in a Claude Code transcript: what the prompt cache now holds. */
export const ClaudeCacheReply = Schema.Struct({
  /** Request start (epoch ms); the cache lifetime counts from here. */
  at: Schema.Number,
  model: Schema.String,
  prefixTokens: Schema.Number,
  outputTokens: Schema.Number,
  ttlMinutes: Schema.Literals([5, 60]),
  compacted: Schema.Boolean,
});
export type ClaudeCacheReply = typeof ClaudeCacheReply.Type;

export const ClaudeCacheStatus = Schema.Struct({
  reply: Schema.NullOr(ClaudeCacheReply),
});
export type ClaudeCacheStatus = typeof ClaudeCacheStatus.Type;

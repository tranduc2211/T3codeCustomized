import { describe, expect, it } from "@effect/vitest";

import { lastClaudeReply } from "./claudeCacheStatus.ts";

const assistant = (fields: {
  id: string;
  at: string;
  model?: string;
  sidechain?: boolean;
  usage: Record<string, unknown>;
}) =>
  JSON.stringify({
    type: "assistant",
    isSidechain: fields.sidechain ?? false,
    timestamp: fields.at,
    message: { id: fields.id, model: fields.model ?? "claude-opus-5-5", usage: fields.usage },
  });

describe("lastClaudeReply", () => {
  it("reads the newest main reply, its first block time and cache lifetime", () => {
    const reply = lastClaudeReply([
      assistant({
        id: "a",
        at: "2026-01-01T00:00:00Z",
        usage: { input_tokens: 1, cache_creation: { ephemeral_5m_input_tokens: 10 } },
      }),
      assistant({
        id: "b",
        at: "2026-01-01T00:10:00Z",
        usage: { input_tokens: 5, cache_creation: { ephemeral_1h_input_tokens: 100 } },
      }),
      assistant({
        id: "b",
        at: "2026-01-01T00:10:05Z",
        usage: { input_tokens: 5, cache_read_input_tokens: 900, output_tokens: 50 },
      }),
      assistant({
        id: "c",
        at: "2026-01-01T00:11:00Z",
        sidechain: true,
        usage: { input_tokens: 9 },
      }),
    ]);
    expect(reply).toEqual({
      at: Date.parse("2026-01-01T00:10:00Z"),
      model: "claude-opus-5-5",
      prefixTokens: 955,
      outputTokens: 50,
      ttlMinutes: 60,
      compacted: false,
    });
  });

  it("marks a compaction that happened after the last reply", () => {
    const reply = lastClaudeReply([
      assistant({ id: "a", at: "2026-01-01T00:00:00Z", usage: { input_tokens: 1 } }),
      JSON.stringify({ type: "system", subtype: "compact_boundary" }),
    ]);
    expect(reply?.compacted).toBe(true);
    expect(lastClaudeReply(["not json", ""])).toBeNull();
  });
});

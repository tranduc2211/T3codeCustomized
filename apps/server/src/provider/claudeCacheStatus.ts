import type { ClaudeCacheReply, ClaudeCacheStatusInput } from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerSettings from "../serverSettings.ts";

const TAIL_BYTES = 4 * 1024 * 1024;

interface TranscriptUsage {
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly cache_read_input_tokens?: number;
  readonly cache_creation_input_tokens?: number;
  readonly cache_creation?: {
    readonly ephemeral_1h_input_tokens?: number;
    readonly ephemeral_5m_input_tokens?: number;
  };
}

interface TranscriptLine {
  readonly type?: string;
  readonly isSidechain?: boolean;
  readonly timestamp?: string;
  readonly message?: {
    readonly id?: string;
    readonly model?: string;
    readonly usage?: TranscriptUsage;
  };
}

const count = (value: number | undefined) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

/**
 * The newest main-chat reply, read newest-first, after cache-maxxing's transcript reader:
 * the reply's earliest block approximates the request start, and the cache lifetime comes
 * from the newest reply that wrote cache.
 */
export function lastClaudeReply(lines: readonly string[]): ClaudeCacheReply | null {
  let reply = null as
    | { -readonly [K in Exclude<keyof ClaudeCacheReply, "ttlMinutes">]: ClaudeCacheReply[K] }
    | null;
  let replyId: string | undefined;
  let compacted = false;
  let ttlMinutes: 5 | 60 | undefined;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    if (reply === null && line.includes('"compact_boundary"')) compacted = true;
    if (!line.includes('"usage"')) continue;
    let entry: TranscriptLine;
    try {
      entry = JSON.parse(line) as TranscriptLine;
    } catch {
      continue;
    }
    const message = entry.message;
    const usage = message?.usage;
    if (
      entry.type !== "assistant" ||
      entry.isSidechain === true ||
      usage === undefined ||
      typeof message?.model !== "string" ||
      message.model.startsWith("<") ||
      typeof entry.timestamp !== "string"
    ) {
      continue;
    }
    const at = Date.parse(entry.timestamp);
    if (!Number.isFinite(at)) continue;
    if (reply === null) {
      replyId = message.id;
      const outputTokens = count(usage.output_tokens);
      reply = {
        at,
        model: message.model,
        prefixTokens:
          count(usage.input_tokens) +
          count(usage.cache_read_input_tokens) +
          count(usage.cache_creation_input_tokens) +
          outputTokens,
        outputTokens,
        compacted,
      };
    } else if (message.id !== undefined && message.id === replyId) {
      reply.at = Math.min(reply.at, at);
    }
    if (ttlMinutes === undefined) {
      if (count(usage.cache_creation?.ephemeral_1h_input_tokens) > 0) ttlMinutes = 60;
      else if (count(usage.cache_creation?.ephemeral_5m_input_tokens) > 0) ttlMinutes = 5;
    }
    if (ttlMinutes !== undefined && message.id !== replyId) break;
  }
  return reply === null ? null : { ...reply, ttlMinutes: ttlMinutes ?? 60 };
}

const located = new Map<string, string>();

const claudeConfigDirs = Effect.fn("ClaudeCacheStatus.configDirs")(function* (
  providerInstanceId: ClaudeCacheStatusInput["providerInstanceId"],
) {
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const hostEnvironment = yield* HostProcess.Environment;
  const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings.pipe(
    Effect.option,
  );
  const instance = Option.getOrUndefined(settings)?.providerInstances[providerInstanceId];
  const instanceHome = (instance?.config as { readonly homePath?: unknown } | undefined)?.homePath;
  const instanceEnv = instance?.environment?.find((entry) => entry.name === "CLAUDE_CONFIG_DIR");
  const candidates = [
    typeof instanceHome === "string" ? instanceHome : "",
    typeof instanceEnv?.value === "string" ? instanceEnv.value : "",
    hostEnvironment.CLAUDE_CONFIG_DIR ?? "",
    path.join(home, ".claude"),
  ];
  return [
    ...new Set(
      candidates
        .map((candidate) => candidate.trim())
        .filter((candidate) => candidate.length > 0)
        .map((candidate) => path.resolve(expandHomePath(candidate, home))),
    ),
  ];
});

const locateTranscript = Effect.fn("ClaudeCacheStatus.locateTranscript")(function* (
  input: ClaudeCacheStatusInput,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const known = located.get(input.sessionId);
  if (
    known !== undefined &&
    (yield* fileSystem.exists(known).pipe(Effect.orElseSucceed(() => false)))
  )
    return known;
  for (const configDir of yield* claudeConfigDirs(input.providerInstanceId)) {
    const projectsDir = path.join(configDir, "projects");
    const projects = yield* fileSystem
      .readDirectory(projectsDir)
      .pipe(Effect.orElseSucceed((): string[] => []));
    for (const project of projects) {
      const candidate = path.join(projectsDir, project, `${input.sessionId}.jsonl`);
      if (yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
        located.set(input.sessionId, candidate);
        return candidate;
      }
    }
  }
  return undefined;
});

const readTail = (transcriptPath: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const handle = yield* fileSystem.open(transcriptPath, { flag: "r" });
      const size = Number((yield* handle.stat).size);
      const start = Math.max(0, size - TAIL_BYTES);
      yield* handle.seek(BigInt(start), "start");
      const bytes = yield* handle.readAlloc(size - start);
      const lines = (Option.isSome(bytes) ? new TextDecoder().decode(bytes.value) : "").split("\n");
      if (start > 0) lines.shift();
      return lines;
    }),
  );

/** Reads the Claude Code transcript behind a thread; any read failure means "no reply yet". */
export const readClaudeCacheStatus = Effect.fn("ClaudeCacheStatus.read")(function* (
  input: ClaudeCacheStatusInput,
) {
  const transcriptPath = yield* locateTranscript(input);
  if (transcriptPath === undefined) return { reply: null };
  const lines = yield* readTail(transcriptPath).pipe(Effect.orElseSucceed((): string[] => []));
  return { reply: lastClaudeReply(lines) };
});

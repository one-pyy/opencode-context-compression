import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { buildProjectedMessages } from "../../src/projection/projection-builder.js";
import { materializeProjectedMessages } from "../../src/projection/messages-transform.js";
import type {
  SqliteSessionStateStore,
} from "../../src/state/store.js";
import type {
  TransformEnvelope,
  TransformMessage,
  TransformPart,
} from "../../src/seams/noop-observation.js";

export interface AuditHit {
  readonly filePath: string;
  readonly line: number;
  readonly snippet: string;
  readonly reason: string;
}

export interface AuditPattern {
  readonly pattern: RegExp;
  readonly reason: string;
}

export interface LoadedPluginHooksFixture {
  readonly hooks: Record<string, unknown>;
  readonly tempDirectory: string;
  readonly seamLogPath: string;
}

export interface ReplayFirstMarkResult {
  readonly hooks: Record<string, unknown>;
  readonly markID: string;
  readonly projectedMessagesBeforeCall: readonly TransformEnvelope[];
  readonly transcriptAfterCall: readonly TransformEnvelope[];
}

type PluginModule = {
  default: (ctx: {
    directory: string;
    worktree: string;
    client: { session: Record<string, unknown> };
  }) => Promise<Record<string, unknown>>;
};

export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const WORKSPACE_ROOT = fileURLToPath(
  new URL("../../../", import.meta.url),
);
export const PLUGIN_ENTRY_PATH = fileURLToPath(
  new URL("../../src/index.ts", import.meta.url),
);
export const PLUGIN_TYPES_PATH = fileURLToPath(
  new URL(
    "../../node_modules/@opencode-ai/plugin/dist/index.d.ts",
    import.meta.url,
  ),
);
export const CANONICAL_CONTRACT_FILES = Object.freeze([
  "src/index.ts",
  "src/runtime/send-entry-gate.ts",
  "README.md",
  "readme.zh.md",
  "docs/live-verification-with-mitmproxy-and-debug-log.zh.md",
]);

export async function readRepoFile(relativePath: string): Promise<string> {
  return readFile(join(REPO_ROOT, relativePath), "utf8");
}

export async function readWorkspaceFile(relativePath: string): Promise<string> {
  return readFile(join(WORKSPACE_ROOT, relativePath), "utf8");
}

export async function readInstalledPluginTypes(): Promise<string> {
  return readFile(PLUGIN_TYPES_PATH, "utf8");
}

export async function withLoadedPluginHooks<T>(
  run: (fixture: LoadedPluginHooksFixture) => Promise<T>,
): Promise<T> {
  const tempDirectory = await mkdtemp(
    join(tmpdir(), "opencode-context-compression-cutover-"),
  );
  const seamLogPath = join(tempDirectory, "seam-observation.jsonl");
  const originalSeamLogPath = process.env.OPENCODE_CONTEXT_COMPRESSION_SEAM_LOG;

  process.env.OPENCODE_CONTEXT_COMPRESSION_SEAM_LOG = seamLogPath;

  try {
    const hooks = await loadPluginHooksForDirectory(tempDirectory);

    return await run({ hooks, tempDirectory, seamLogPath });
  } finally {
    if (originalSeamLogPath === undefined) {
      delete process.env.OPENCODE_CONTEXT_COMPRESSION_SEAM_LOG;
    } else {
      process.env.OPENCODE_CONTEXT_COMPRESSION_SEAM_LOG = originalSeamLogPath;
    }

    await rm(tempDirectory, { recursive: true, force: true });
  }
}

export async function loadPluginHooksForDirectory(
  directory: string,
): Promise<Record<string, unknown>> {
  const pluginModule = (await import(
    pathToFileURL(PLUGIN_ENTRY_PATH).href
  )) as PluginModule;
  return pluginModule.default({
    directory,
    worktree: directory,
    client: {
      session: {},
    },
  });
}

export function readCompressionMarkToolFromHooks(hooks: Record<string, unknown>): {
  execute(args: unknown, context: unknown): Promise<string>;
} {
  const toolRegistry = (
    hooks as {
      tool?: Record<
        string,
        { execute(args: unknown, context: unknown): Promise<string> }
      >;
    }
  ).tool;
  const compressionMark = toolRegistry?.compression_mark;
  if (compressionMark === undefined) {
    throw new Error("compression_mark tool missing from plugin hooks");
  }

  return compressionMark;
}

export async function createCompressionMarkToolForTest(input: {
  readonly pluginDirectory: string;
  readonly isDeleteModeAllowed?: (input: {
    readonly context: {
      readonly sessionID: string;
      readonly messageID: string;
      readonly messages?: readonly TransformEnvelope[];
    };
    readonly messages: readonly TransformEnvelope[];
  }) => boolean;
  readonly generateMarkID?: () => string;
}): Promise<{
  execute(args: unknown, context: unknown): Promise<string>;
}> {
  const { createCompressionMarkTool } = await import(
    "../../src/tools/compression-mark.js"
  );
  return createCompressionMarkTool({
    pluginDirectory: input.pluginDirectory,
    isDeleteModeAllowed: input.isDeleteModeAllowed,
    generateMarkID: input.generateMarkID,
  });
}

export async function appendReplayFirstCompressionMark(input: {
  readonly pluginDirectory: string;
  readonly store: SqliteSessionStateStore;
  readonly sessionID: string;
  readonly transcript: readonly TransformEnvelope[];
  readonly messageID: string;
  readonly messageCreatedAtMs: number;
  readonly mode: "compact" | "delete";
  readonly startHostMessageID: string;
  readonly endHostMessageID?: string;
  readonly hooks?: Record<string, unknown>;
  readonly compressionMarkTool?: {
    execute(args: unknown, context: unknown): Promise<string>;
  };
}): Promise<ReplayFirstMarkResult> {
  const hooks = input.hooks ?? (await loadPluginHooksForDirectory(input.pluginDirectory));
  syncCanonicalTranscript({
    store: input.store,
    transcript: input.transcript,
    revision: `rev-replay-${input.transcript.length}`,
    syncedAtMs: input.messageCreatedAtMs,
  });

  const projectedMessagesBeforeCall = materializeProjectedMessages(
    buildProjectedMessages({
      messages: input.transcript,
      store: input.store,
    }).projectedMessages,
  );
  const compressionMarkTool =
    input.compressionMarkTool ?? readCompressionMarkToolFromHooks(hooks);
  const markID = await compressionMarkTool.execute(
    {
      contractVersion: "v1",
      mode: input.mode,
      target: {
        startVisibleMessageID: readVisibleMessageIDByHostMessageID(
          projectedMessagesBeforeCall,
          input.startHostMessageID,
        ),
        endVisibleMessageID: readVisibleMessageIDByHostMessageID(
          projectedMessagesBeforeCall,
          input.endHostMessageID ?? input.startHostMessageID,
        ),
      },
    },
    createToolContext({
      pluginDirectory: input.pluginDirectory,
      sessionID: input.sessionID,
      messageID: input.messageID,
      messages: projectedMessagesBeforeCall,
    }),
  );

  const transcriptAfterCall = [
    ...input.transcript,
    createEnvelope(
      createMessage({
        sessionID: input.sessionID,
        id: input.messageID,
        role: "assistant",
        created: input.messageCreatedAtMs,
      }),
      [createTextPart(input.sessionID, input.messageID, markID)],
    ),
  ];
  syncCanonicalTranscript({
    store: input.store,
    transcript: transcriptAfterCall,
    revision: `rev-replay-${transcriptAfterCall.length}`,
    syncedAtMs: input.messageCreatedAtMs,
  });

  return {
    hooks,
    markID,
    projectedMessagesBeforeCall,
    transcriptAfterCall,
  };
}

export function syncCanonicalTranscript(input: {
  readonly store: SqliteSessionStateStore;
  readonly transcript: readonly TransformEnvelope[];
  readonly revision: string;
  readonly syncedAtMs: number;
}): void {
  input.store.syncCanonicalHostMessages({
    revision: input.revision,
    syncedAtMs: input.syncedAtMs,
    messages: input.transcript.map((message) => ({
      hostMessageID: message.info.id,
      canonicalMessageID: message.info.id,
      role: message.info.role,
      hostCreatedAtMs:
        typeof message.info.time?.created === "number"
          ? message.info.time.created
          : undefined,
    })),
  });
}

export function readVisibleMessageIDByHostMessageID(
  messages: readonly TransformEnvelope[],
  hostMessageID: string,
): string {
  const message = messages.find((candidate) => candidate.info.id === hostMessageID);
  const text = message === undefined ? undefined : readPrimaryText(message.parts);
  const match =
    typeof text === "string"
      ? /^\[(?:protected|referable|compressible)_([^\]]+)\]/u.exec(text)
      : null;
  const visibleMessageID = match?.[1];
  if (typeof visibleMessageID !== "string" || visibleMessageID.length === 0) {
    throw new Error(
      `Unable to read visible message id for host message '${hostMessageID}' from '${String(text)}'.`,
    );
  }

  return visibleMessageID;
}

export async function listRepoFiles(
  relativeDirectory: string,
): Promise<string[]> {
  return walkRelativeDirectory(REPO_ROOT, relativeDirectory);
}

export async function listWorkspaceFiles(
  relativeDirectory: string,
): Promise<string[]> {
  return walkRelativeDirectory(WORKSPACE_ROOT, relativeDirectory);
}

export async function findProductionCallSites(
  symbol: string,
  options: {
    readonly excludeFiles?: readonly string[];
  } = {},
): Promise<AuditHit[]> {
  const sourceFiles = await listRepoFiles("src");
  const trackedFiles = sourceFiles.filter((filePath) =>
    filePath.endsWith(".ts"),
  );
  const candidateFiles = trackedFiles.filter(
    (filePath) => !options.excludeFiles?.includes(filePath),
  );

  return collectAuditHits(candidateFiles, [
    {
      pattern: new RegExp(`\\b${escapeForRegExp(symbol)}\\s*\\(`, "u"),
      reason: `production callsite reaches ${symbol}()`,
    },
  ]);
}

export async function collectAuditHits(
  relativePaths: readonly string[],
  patterns: readonly AuditPattern[],
): Promise<AuditHit[]> {
  const hits: AuditHit[] = [];

  for (const relativePath of relativePaths) {
    const source = await readRepoFile(relativePath);
    const lines = source.split(/\r?\n/u);

    for (const [lineIndex, line] of lines.entries()) {
      for (const pattern of patterns) {
        const matcher = cloneAsGlobal(pattern.pattern);
        if (!matcher.test(line)) {
          continue;
        }

        hits.push({
          filePath: relativePath,
          line: lineIndex + 1,
          snippet: line.trim(),
          reason: pattern.reason,
        });
      }
    }
  }

  return hits;
}

export function formatAuditHits(
  title: string,
  hits: readonly AuditHit[],
): string {
  if (hits.length === 0) {
    return `${title}: none`;
  }

  return [
    `${title}:`,
    ...hits.map(
      (hit) =>
        `- ${hit.filePath}:${hit.line} — ${hit.reason}\n  ${hit.snippet || "(blank line)"}`,
    ),
  ].join("\n");
}

export function listVisibleRepoFiles(
  relativePaths: readonly string[],
): string[] {
  return relativePaths.filter((relativePath) => {
    const name = basename(relativePath);
    return !name.startsWith(".") && name !== ".gitkeep";
  });
}

async function walkRelativeDirectory(
  rootDirectory: string,
  relativeDirectory: string,
): Promise<string[]> {
  const absoluteDirectory = join(rootDirectory, relativeDirectory);

  try {
    const entries = await readdir(absoluteDirectory, { withFileTypes: true });
    const discovered = await Promise.all(
      entries.map(async (entry) => {
        const childRelativePath = join(relativeDirectory, entry.name);
        if (entry.isDirectory()) {
          return walkRelativeDirectory(rootDirectory, childRelativePath);
        }

        if (entry.isFile()) {
          return [childRelativePath];
        }

        return [];
      }),
    );

    return discovered.flat().sort();
  } catch (error) {
    if (isMissingPathError(error)) {
      return [];
    }

    throw error;
  }
}

function cloneAsGlobal(pattern: RegExp): RegExp {
  const flags = pattern.flags.includes("g")
    ? pattern.flags
    : `${pattern.flags}g`;
  return new RegExp(pattern.source, flags);
}

function createToolContext(input: {
  readonly pluginDirectory: string;
  readonly sessionID: string;
  readonly messageID: string;
  readonly messages: readonly TransformEnvelope[];
}) {
  return {
    sessionID: input.sessionID,
    messageID: input.messageID,
    agent: "main",
    directory: input.pluginDirectory,
    worktree: input.pluginDirectory,
    abort: new AbortController().signal,
    metadata() {},
    async ask() {},
    messages: input.messages,
  };
}

function createEnvelope(
  info: TransformMessage,
  parts: TransformPart[],
): TransformEnvelope {
  return { info, parts };
}

function createMessage(input: {
  readonly sessionID: string;
  readonly id: string;
  readonly role: string;
  readonly created: number;
}): TransformMessage {
  return {
    id: input.id,
    sessionID: input.sessionID,
    role: input.role,
    agent: "main",
    model: {
      providerID: "provider-1",
      modelID: "gpt-5",
    },
    time: { created: input.created },
  } as TransformMessage;
}

function createTextPart(
  sessionID: string,
  messageID: string,
  text: string,
): TransformPart {
  return {
    id: `${messageID}:part`,
    sessionID,
    messageID,
    type: "text",
    text,
  } as TransformPart;
}

function readPrimaryText(parts: readonly TransformPart[]): string | undefined {
  const textPart = parts.find((part) => part.type === "text") as
    | (TransformPart & { text: string })
    | undefined;
  return textPart?.text;
}

function escapeForRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isMissingPathError(error: unknown): error is NodeJS.ErrnoException {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

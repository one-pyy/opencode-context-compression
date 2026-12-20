import type { Hooks } from "@opencode-ai/plugin";
import { measurePerformanceStage, withPerformanceTrace } from "../performance-diagnostics.js";
import { existsSync } from "node:fs";

import { createFileBackedSeamObservationJournal } from "../seams/file-journal.js";
import {
  createSeamObservationJournal,
  observeChatParams,
  observeMessagesTransform,
  observeToolExecuteBefore,
  type SeamObservationJournal,
} from "../seams/noop-observation.js";
import {
  createChatParamsSchedulerHook,
  type ChatParamsSchedulerService,
} from "./chat-params-scheduler.js";
import {
  createMessagesTransformHook,
  type MessagesTransformProjector,
  type MessagesTransformEnvelope,
  resolveMessagesTransformSessionId,
} from "./messages-transform.js";
import {
  createToolExecuteBeforeHook,
  createDefaultToolExecutionGate,
  createStaticSendEntryGate,
  type SendEntryGate,
  type GateResult,
  type ToolExecutionGateService,
} from "./send-entry-gate.js";
import { createTextCompleteHook } from "./text-complete.js";
import {
  createCompressionMarkTool,
  type CompressionMarkToolOptions,
} from "../tools/compression-mark.js";
import {
  createCompressionInspectTool,
  type CompressionInspectToolOptions,
} from "../tools/compression-inspect.js";
import {
  createCompressionRecallTool,
  type CompressionRecallToolOptions,
} from "../tools/compression-recall.js";
import { createContextCompressionNoticeTool } from "../tools/context-compression-notice.js";
import {
  createNoopRuntimeArtifactRecorder,
  type RuntimeArtifactRecorder,
} from "./runtime-artifacts.js";
import type { ToastService } from "../services/toast-service.js";
import { openSessionSidecarRepository } from "../state/sidecar-store.js";
import {
  deliverGlobalReview,
  recordFinalReplacements,
} from "./global-review.js";
import { resolvePluginStateDirectory, resolveSessionDatabasePath } from "./sidecar-layout.js";
import { computeCompressionStats, createCompressionStatsScheduler, publishCompressionStats, refreshReviewStats } from "./compression-stats.js";
import { readPendingToastEvents, markToastEventsProcessed } from "../state/sidecar-store/toast-events.js";
import { executeBackgroundCompactions } from "./background-compaction-executor.js";
import type { LoadedRuntimeConfig } from "../config/runtime-config.js";
import type { PluginInput } from "@opencode-ai/plugin";
import type { ProjectedMessageSet, MarkTreeNode } from "../projection/types.js";
import {
  evaluateReplacementGate,
  extractLastModelResponseTime,
} from "./replacement-gate.js";
import { readSessionFileLock } from "./file-lock.js";

export const ALLOWED_PLUGIN_EXTERNAL_HOOKS = Object.freeze([
  "event",
  "experimental.chat.messages.transform",
  "experimental.text.complete",
  "chat.params",
  "tool.execute.before",
] as const);

export const ALLOWED_PLUGIN_EXTERNAL_TOOLS = Object.freeze([
  "compression_mark",
  "compression_inspect",
  "compression_recall",
  "opencode_context_compression_notice",
] as const);

export interface ContextCompressionPluginHooksOptions {
  readonly seamLogPath?: string;
  readonly runtimeArtifacts?: RuntimeArtifactRecorder;
  readonly messagesTransformProjector?: MessagesTransformProjector;
  readonly chatParamsScheduler?: ChatParamsSchedulerService;
  readonly sendEntryGate?: SendEntryGate;
  readonly toolExecutionGate?: ToolExecutionGateService;
  readonly compressionMark?: CompressionMarkToolOptions;
  readonly compressionInspect?: CompressionInspectToolOptions;
  readonly compressionRecall?: CompressionRecallToolOptions;
  readonly toastService?: ToastService;
  readonly pluginDirectory?: string;
  readonly pluginInput?: PluginInput;
  readonly runtimeConfig?: LoadedRuntimeConfig;
  readonly lockDirectory?: string;
  readonly idleThresholdMs?: number;
}

export interface RuntimePluginSeamServices {
  readonly runtimeArtifacts: RuntimeArtifactRecorder;
  readonly messagesTransformProjector: MessagesTransformProjector;
  readonly chatParamsScheduler: ChatParamsSchedulerService;
  readonly sendEntryGate: SendEntryGate;
  readonly toolExecutionGate: ToolExecutionGateService;
}

export function createContextCompressionHooks(
  options: ContextCompressionPluginHooksOptions = {},
): Hooks {
  const journal = createPluginSeamJournal(options.seamLogPath);
  const runtimeArtifacts =
    options.runtimeArtifacts ?? createNoopRuntimeArtifactRecorder();
  const sendEntryGate = options.sendEntryGate ?? createStaticSendEntryGate();
  const messagesTransformProjector = options.messagesTransformProjector;
  const toastService = options.toastService;
  const scheduleCompressionStats = createCompressionStatsScheduler({
    compute: (projection, updatedAt) => withPerformanceTrace(
      (payload) => runtimeArtifacts.recordEvent({
        sessionID: projection.sessionId,
        seam: "experimental.chat.messages.transform",
        stage: "performance-sidebar",
        payload,
      }),
      () => measurePerformanceStage("sidebar.count", () => computeCompressionStats(projection, updatedAt)),
    ),
    write: async (stats) => {
      if (options.pluginDirectory) {
        await publishCompressionStats(options.pluginDirectory, stats.sessionID, stats);
      }
    },
    onError: (error, sessionID) => {
      runtimeArtifacts.writeDiagnostic({
        sessionID,
        scope: "compression-stats",
        severity: "error",
        message: "Failed to publish compression stats.",
        payload: serializeError(error),
      }).catch(() => {});
    },
  });
  const toolExecutionGate =
    options.toolExecutionGate ?? createDefaultToolExecutionGate();
  const chatParams = createChatParamsSchedulerHook({
    scheduler: options.chatParamsScheduler,
  });
  const textComplete = createTextCompleteHook();
  const toolExecuteBefore = createToolExecuteBeforeHook({
    gate: toolExecutionGate,
  });

  const due = new Set<string>();
  const deliveries = new Map<string, Promise<void>>();
  function flushReview(sessionID: string, trigger: "session.idle" | "session.status" | "tool.execute.before"): Promise<void> | undefined {
    const { pluginDirectory, pluginInput } = options;
    if (!pluginDirectory || !pluginInput) return;
    const running = deliveries.get(sessionID);
    if (running) return running;
    const databasePath = resolveSessionDatabasePath(resolvePluginStateDirectory(pluginDirectory), sessionID);
    if (!existsSync(databasePath)) return;
    const delivery = (async () => {
      const sidecar = await openSessionSidecarRepository({ databasePath });
      try {
        const receipt = await deliverGlobalReview(sidecar.database, pluginInput, sessionID);
        due.delete(sessionID);
        if (!receipt) return;
        try {
          refreshReviewStats(sidecar.database, pluginDirectory, sessionID);
        } finally {
          // A sidebar error does not undo the confirmed delivery.
          await runtimeArtifacts.writeDiagnostic({
            sessionID, scope: "global-review", severity: "info",
            message: "Global review delivery confirmed.", payload: { trigger, ...receipt },
          });
        }
      } finally {
        sidecar.close();
      }
    })().catch(error => runtimeArtifacts.writeDiagnostic({
      sessionID, scope: "global-review", severity: "error",
      message: "Global review delivery or sidebar refresh failed.", payload: serializeError(error),
    })).finally(() => deliveries.delete(sessionID));
    deliveries.set(sessionID, delivery);
    return delivery;
  }

  return {
    event: async ({ event }) => {
      if (event.type === "session.idle" || (event.type === "session.status" && event.properties.status.type === "idle" && due.has(event.properties.sessionID))) {
        await flushReview(event.properties.sessionID, event.type);
      }
    },
    tool: {
      compression_mark: createCompressionMarkTool({
        ...options.compressionMark,
        countTokens: options.compressionMark?.countTokens ?? ((input) =>
          messagesTransformProjector?.getCompressionMarkTokenCount?.(input.sessionID, input)),
      }),
      compression_inspect: createCompressionInspectTool(options.compressionInspect),
      compression_recall: createCompressionRecallTool(options.compressionRecall),
      opencode_context_compression_notice: createContextCompressionNoticeTool(),
    },
    "experimental.chat.messages.transform": async (input, output) => {
      const sessionID = resolveMessagesTransformSessionId({
        hookInput: input,
        currentMessages: output.messages,
      });

      return withPerformanceTrace(
        (payload) => runtimeArtifacts.recordEvent({
          sessionID,
          seam: "experimental.chat.messages.transform",
          stage: "performance",
          payload,
        }),
        async () => {

      // A concurrent session can replace the projector's last snapshot between awaits.
      let finalProjection: ProjectedMessageSet | undefined;
      const messagesTransform = createMessagesTransformHook({
        projector: messagesTransformProjector,
        onProjection: projection => { finalProjection = projection; },
        resolveReplacementGateOpen: ({ currentMessages }) => computeReplacementGateOpen({
          messagesTransformProjector,
          currentMessages,
          runtimeConfig: options.runtimeConfig,
          idleThresholdMs: options.idleThresholdMs,
        }),
      });
      const gateOpen = computeReplacementGateOpen({
        messagesTransformProjector,
        currentMessages: output.messages,
        runtimeConfig: options.runtimeConfig,
        idleThresholdMs: options.idleThresholdMs,
      });

      await runtimeArtifacts.writeMessagesTransformSnapshot({
        sessionID,
        phase: "hook-in",
        payload: {
          messages: output.messages,
        },
      });

      if (gateOpen) {
        await conditionalSendEntryGate({
          sessionID,
          sendEntryGate,
          messagesTransformProjector,
          currentMessages: output.messages,
          runtimeConfig: options.runtimeConfig,
          lockDirectory: options.lockDirectory,
          idleThresholdMs: options.idleThresholdMs,
          toastService,
        });

        await measurePerformanceStage("transform.project", () => messagesTransform(input, output));

        const projectionState = finalProjection ?? messagesTransformProjector?.getLastProjectionState?.();
        if (projectionState && options.pluginInput && options.runtimeConfig) {
          if (hasEligibleMarksForCompression(projectionState)) {
            await executeBackgroundCompactions({
              pluginInput: options.pluginInput,
              runtimeConfig: options.runtimeConfig,
              runtimeArtifacts,
              sessionId: sessionID,
              projectionState,
              toastService,
            });
            await measurePerformanceStage("transform.project", () => messagesTransform(input, output));
          }
        }

      } else {
        try {
          await measurePerformanceStage("transform.project", () => messagesTransform(input, output));
        } catch (error) {
          await runtimeArtifacts.recordEvent({
            sessionID,
            seam: "experimental.chat.messages.transform",
            stage: "failed",
            payload: serializeError(error),
          });
          throw error;
        }

        if (options.pluginInput && options.runtimeConfig) {
          const projectionState = finalProjection ?? messagesTransformProjector?.getLastProjectionState?.();
          if (projectionState) {
            executeBackgroundCompactions({
              pluginInput: options.pluginInput,
              runtimeConfig: options.runtimeConfig,
              runtimeArtifacts,
              sessionId: sessionID,
              projectionState,
              toastService,
            }).catch((error) => {
              runtimeArtifacts.writeDiagnostic({
                sessionID,
                scope: "plugin-hooks",
                severity: "error",
                message: "Background compaction executor failed.",
                payload: { error: serializeError(error) },
              }).catch(() => {});
            });
          }
        }
      }

      finalProjection ??= messagesTransformProjector?.getLastProjectionState?.();
      if (finalProjection?.sessionId === sessionID && finalProjection.state.resultGroups.length && options.pluginDirectory && options.runtimeConfig) {
        const databasePath = resolveSessionDatabasePath(resolvePluginStateDirectory(options.pluginDirectory), sessionID);
        const sidecar = await openSessionSidecarRepository({ databasePath });
        try {
          const review = recordFinalReplacements(sidecar.database, finalProjection);
          if (review.pendingMessageId && finalProjection.isSubagentSession === false) due.add(sessionID);
        } finally {
          sidecar.close();
        }
      }

      await runtimeArtifacts.writeMessagesTransformSnapshot({
        sessionID,
        phase: "out",
        payload: {
          messages: output.messages,
        },
      });

      const statsProjection = finalProjection;
      if (statsProjection && options.pluginDirectory) {
        scheduleCompressionStats(statsProjection);
      }

      if (journal !== undefined) {
        journal.record(observeMessagesTransform(input, output));
      }
      await runtimeArtifacts.recordEvent({
        sessionID,
        seam: "experimental.chat.messages.transform",
        stage: "completed",
        payload: {
          messageCount: output.messages.length,
          projectionDebug: messagesTransformProjector?.getLastProjectionDebugState?.(),
        },
      });

      const projectionDebug = messagesTransformProjector?.getLastProjectionDebugState?.();
      if (projectionDebug && toastService) {
        const hasSoftReminder = projectionDebug.reminders?.kinds?.some((k: string) => k.startsWith('soft'));
        const hasHardReminder = projectionDebug.reminders?.kinds?.some((k: string) => k.startsWith('hard'));

        if (hasSoftReminder) {
          toastService.showSoftReminder(projectionDebug.totalCompressibleTokenCount ?? 0).catch(() => {});
        }
        if (hasHardReminder) {
          toastService.showHardReminder(projectionDebug.totalCompressibleTokenCount ?? 0).catch(() => {});
        }
      }

      if (toastService && options.pluginDirectory) {
        try {
          const stateDirectory = resolvePluginStateDirectory(options.pluginDirectory);
          const databasePath = resolveSessionDatabasePath(stateDirectory, sessionID);
          const sidecar = await openSessionSidecarRepository({ databasePath });
          
          try {
            const pendingEvents = readPendingToastEvents(sidecar.database);
            const eventIds: number[] = [];
            
            for (const event of pendingEvents) {
              eventIds.push(event.id);
              
              if (event.eventType === "compression_start") {
                toastService.showCompressionStarted().catch(() => {});
              } else if (event.eventType === "compression_complete") {
                const payload = event.payload ? JSON.parse(event.payload) : {};
                toastService.showCompressionCompleted(payload.savedTokens).catch(() => {});
              } else if (event.eventType === "compression_failed") {
                const payload = event.payload ? JSON.parse(event.payload) : {};
                toastService.showCompressionFailed(payload.error).catch(() => {});
              }
            }
            
            if (eventIds.length > 0) {
              markToastEventsProcessed(sidecar.database, eventIds);
            }
          } finally {
            sidecar.close();
          }
        } catch {
        }
      }
        },
      );
    },
    "chat.params": async (input, output) => {
      const metadata = await chatParams(input, output);
      if (journal !== undefined) {
        journal.record(observeChatParams(input, output));
      }
      await runtimeArtifacts.recordEvent({
        sessionID: input.sessionID,
        seam: "chat.params",
        stage: "completed",
        payload: metadata,
      });
    },
    "experimental.text.complete": async (input, output) => {
      await textComplete(input, output);
    },
    "tool.execute.before": async (input, output) => {
      const gateDecision = await toolExecutionGate.beforeExecution(input);
      await toolExecuteBefore(input, output);
      // A tool turn continues without session.idle. Writing during transform would
      // instead cause a second response even when this assistant is about to stop.
      if (due.has(input.sessionID)) await flushReview(input.sessionID, "tool.execute.before");
      if (journal !== undefined) {
        journal.record(observeToolExecuteBefore(input, output));
      }
      await runtimeArtifacts.recordEvent({
        sessionID: input.sessionID,
        seam: "tool.execute.before",
        stage: "completed",
        payload: {
          tool: input.tool,
          callID: input.callID,
          gateDecision,
        },
      });
    },
  } satisfies Hooks;
}

function createPluginSeamJournal(seamLogPath?: string): SeamObservationJournal | undefined {
  if (seamLogPath === undefined) return undefined;
  const baseJournal = createSeamObservationJournal();
  return createFileBackedSeamObservationJournal(baseJournal, seamLogPath);
}

function serializeError(error: unknown): {
  readonly name: string;
  readonly message: string;
} {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
    };
  }

  return {
    name: "Error",
    message: String(error),
  };
}

function hasEligibleMarksForCompression(projectionState: ProjectedMessageSet): boolean {
  const resultGroupMarkIds = new Set(
    projectionState.state.resultGroups.map((group) => group.markId),
  );

  function walk(nodes: readonly MarkTreeNode[]): boolean {
    for (const node of nodes) {
      if (resultGroupMarkIds.has(node.markId)) {
        continue;
      }

      return true;
    }
    return false;
  }

  return walk(projectionState.state.markTree.marks);
}

function computeReplacementGateOpen(options: {
  readonly messagesTransformProjector?: MessagesTransformProjector;
  readonly currentMessages: readonly MessagesTransformEnvelope[];
  readonly runtimeConfig?: LoadedRuntimeConfig;
  readonly idleThresholdMs?: number;
}): boolean {
  const lastState = options.messagesTransformProjector?.getLastProjectionState?.();
  const runtimeConfig = options.runtimeConfig;
  if (!lastState || !runtimeConfig) {
    return true;
  }

  const resultGroupsByMarkId = new Map(
    lastState.state.resultGroups.map((group) => [group.markId, group]),
  );

  let uncompressedMarkedTokenCount = 0;
  const tokenCountBySequence = new Map(
    lastState.state.messagePolicies.map((policy) => [policy.sequence, policy.tokenCount]),
  );

  function countUncompressed(nodes: readonly import("../projection/types.js").MarkTreeNode[]): number {
    let total = 0;
    for (const node of nodes) {
      const resultGroup = resultGroupsByMarkId.get(node.markId);
      if (resultGroup && resultGroup.applied) {
        continue;
      }
      for (let seq = node.startSequence; seq <= node.endSequence; seq += 1) {
        total += tokenCountBySequence.get(seq) ?? 0;
      }
      total += countUncompressed(node.children);
    }
    return total;
  }

  uncompressedMarkedTokenCount = countUncompressed(lastState.state.markTree.marks);

  const lastModelResponseTime = extractLastModelResponseTime(
    options.currentMessages as readonly { readonly parts?: readonly { readonly type?: string; readonly time?: { readonly start?: number; readonly end?: number } | null }[] }[],
  );

  const idleThresholdMs = options.idleThresholdMs ?? 270 * 1000;

  const gateResult = evaluateReplacementGate({
    uncompressedMarkedTokenCount,
    markedTokenAutoCompactionThreshold: runtimeConfig.markedTokenAutoCompactionThreshold,
    lastModelResponseTime,
    idleThresholdMs,
    now: Date.now(),
  });

  return gateResult.shouldReplace;
}

async function conditionalSendEntryGate(options: {
  readonly sessionID: string;
  readonly sendEntryGate: SendEntryGate;
  readonly messagesTransformProjector?: MessagesTransformProjector;
  readonly currentMessages: readonly MessagesTransformEnvelope[];
  readonly runtimeConfig?: LoadedRuntimeConfig;
  readonly lockDirectory?: string;
  readonly idleThresholdMs?: number;
  readonly toastService?: ToastService;
}): Promise<GateResult> {
  const replacementGateOpen = computeReplacementGateOpen({
    messagesTransformProjector: options.messagesTransformProjector,
    currentMessages: options.currentMessages,
    runtimeConfig: options.runtimeConfig,
    idleThresholdMs: options.idleThresholdMs,
  });

  if (!replacementGateOpen) {
    return {
      waited: false,
      releasedBy: "no-lock",
      reason: "replacement gate closed, skipping send-entry gate",
    };
  }

  if (options.lockDirectory) {
    const lockState = await readSessionFileLock({
      lockDirectory: options.lockDirectory,
      sessionID: options.sessionID,
    });
    if (lockState.kind === "unlocked") {
      return {
        waited: false,
        releasedBy: "no-lock",
        reason: "replacement gate open but no active lock",
      };
    }

    options.toastService?.showCompressionStarted().catch(() => {});
  }

  const gateResult = await options.sendEntryGate.waitIfNeeded(options.sessionID);
  if (gateResult.releasedBy === "lock-failed") {
    options.toastService?.showCompressionFailed(gateResult.reason).catch(() => {});
  }
  return gateResult;
}

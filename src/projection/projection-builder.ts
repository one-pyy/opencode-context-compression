import { defineInternalModuleContract } from "../internal/module-contract.js";
import { measurePerformanceStage, startPerformanceStage } from "../performance-diagnostics.js";
import { estimateTextTokenCount } from "../token-estimation.js";
import type { CanonicalIdentityService } from "../identity/canonical-identity.js";
import type { VisibleIdAllocation } from "../identity/visible-id.js";
import type { HistoryReplayReader } from "../history/history-replay-reader.js";
import type { ResultGroupRepository } from "../state/result-group-repository.js";
import type { PolicyEngine } from "./policy-engine.js";
import { buildStableVisibleId, parseVisibleId } from "../identity/visible-sequence.js";
import { renderProjectionMessages } from "./rendering.js";
import { renderProjectedVisibleText } from "./visible-text.js";
import { buildCompressionInspectOverrides } from "./compression-inspect.js";
import { buildCompressionRecallOverrides } from "./compression-recall.js";
import { CONTEXT_COMPRESSION_NOTICE_TOOL_NAME } from "../tools/context-compression-notice.js";
import { COMPRESSION_INSPECT_TOOL_NAME } from "../tools/compression-inspect.js";
import type { ReminderService } from "./reminder-service.js";
import type {
  MessageProjectionPolicy,
  MessageProjectionPolicySeed,
  ProjectedPromptMessage,
  ProjectedMessageSet,
  ProjectionBuildInput,
  ReminderArtifact,
  ProjectionState,
  ToolMessageFailure,
  ToolResultOverride,
} from "./types.js";

export interface ProjectionBuilder {
  build(input: ProjectionBuildInput): Promise<ProjectedMessageSet>;
}

export interface ProjectionBuilderDependencies {
  readonly historyReplayReader: HistoryReplayReader;
  readonly policyEngine: PolicyEngine;
  readonly resultGroupRepository: ResultGroupRepository;
  readonly canonicalIdentityService: CanonicalIdentityService;
  readonly reminderService: ReminderService;
  readonly leadingUserPromptText?: string;
}

export const PROJECTION_BUILDER_INTERNAL_CONTRACT =
  defineInternalModuleContract({
    module: "ProjectionBuilder",
    inputs: ["ProjectionBuildInput"],
    outputs: ["ProjectedMessageSet"],
    mutability: "read-only",
    reads: [
      "canonical history replay",
      "result-group read model",
      "visible-id allocations",
      "policy/reminder outputs",
    ],
    writes: [],
    errorTypes: ["OVERLAP_CONFLICT", "RESULT_GROUP_INCOMPLETE"],
    idempotency:
      "Deterministic for the same replayed history, committed result groups, and visible-id allocations.",
    dependencyDirection: {
      inboundFrom: ["external-adapters"],
      outboundTo: [
        "HistoryReplayReader",
        "PolicyEngine",
        "ResultGroupRepository",
        "CanonicalIdentityService",
        "ReminderService",
      ],
    },
  });

export function createProjectionBuilder(
  dependencies: ProjectionBuilderDependencies,
): ProjectionBuilder {
  return {
    async build(input) {
      const history = await measurePerformanceStage("history.read-and-replay", () => dependencies.historyReplayReader.read(input.sessionId));
      const policySeeds = await measurePerformanceStage("policy.classify-and-count", () => dependencies.policyEngine.classifyMessages(history));
      const messagePolicies = await measurePerformanceStage("identity.hydrate", () => hydrateMessagePolicies(
        dependencies.canonicalIdentityService,
        policySeeds,
      ));
      const visibleIdAllocations = Object.freeze(
        messagePolicies.map(toVisibleIdAllocation),
      );
      const rangeStart = history.messages[0]?.sequence ?? 1;
      const rangeEnd = history.messages.at(-1)?.sequence ?? 0;
      const resultGroups =
        rangeEnd >= rangeStart
          ? await dependencies.resultGroupRepository.listGroupsOverlappingRange(
              rangeStart,
              rangeEnd,
            )
          : [];
      const markTree = dependencies.policyEngine.buildMarkTree({
        history,
        visibleIdsByCanonicalId: new Map(
          messagePolicies.map((policy) => [policy.canonicalId, policy.visibleId]),
        ),
        resultGroups,
      });
      const conflicts = dependencies.policyEngine.detectConflicts(markTree);

      const failedToolMessageIds = new Map<string, ToolMessageFailure>();
      
      // Source 1: deterministic conflicts from accepted marks
      history.marks.forEach(mark => {
        const conflict = conflicts.find(c => c.markId === mark.markId);
        if (conflict) {
          failedToolMessageIds.set(mark.sourceMessageId, {
            errorCode: conflict.errorCode,
            message: conflict.message,
            details: {
              markId: mark.markId,
              sourceMessageId: mark.sourceMessageId,
              reason: "mark-tree-conflict",
            },
          });
        }
      });
      
      // Source 2: directly rejected / invalid tool calls (not in history.marks)
      history.compressionMarkToolCalls.forEach(call => {
        if (call.outcome === "accepted") return;
        if (failedToolMessageIds.has(call.sourceMessageId)) return;
        failedToolMessageIds.set(call.sourceMessageId, {
          errorCode: call.errorCode ?? "COMPACTION_FAILED",
          message: call.message ?? `compression_mark call was ${call.outcome}.`,
          details: {
            sourceMessageId: call.sourceMessageId,
            outcome: call.outcome,
            ...(call.mode === undefined ? {} : { mode: call.mode }),
            ...(call.startVisibleMessageId === undefined
              ? {}
              : { startVisibleMessageId: call.startVisibleMessageId }),
            ...(call.endVisibleMessageId === undefined
              ? {}
              : { endVisibleMessageId: call.endVisibleMessageId }),
          },
        });
      });

      const finishRendering = startPerformanceStage("projection.render");
      let renderedBaseMessages = renderProjectionMessages({
        history,
        messagePolicies,
        markTree,
        resultGroupsByMarkId: new Map(
          resultGroups.map((resultGroup) => [resultGroup.markId, resultGroup]),
        ),
        failedToolMessageIds,
        replacementGateOpen: input.replacementGateOpen,
      }).messages;
      finishRendering();

      const countedMessages: ProjectedPromptMessage[] = [];
      let deletableTokenCount = 0;
      for (let index = 0; index < renderedBaseMessages.length; index += 16) {
        const counted = await Promise.all(
          renderedBaseMessages.slice(index, index + 16).map(async (message) => {
            if (message.visibleId === undefined) return message;
            const visibleTokenCount = await estimateTextTokenCount(renderProjectedVisibleText(message));
            return Object.freeze({ ...message, visibleTokenCount });
          }),
        );
        countedMessages.push(...counted);
        for (const message of counted) {
          if (message.source === "result-group" && message.visibleKind === "referable") {
            deletableTokenCount += message.visibleTokenCount ?? 0;
          }
        }
      }
      renderedBaseMessages = countedMessages;

      const state = {
        sessionId: input.sessionId,
        history,
        markTree,
        conflicts,
        messagePolicies,
        visibleIdAllocations,
        resultGroups,
        failedToolMessageIds,
      } satisfies ProjectionState;
      const finishOverrides = startPerformanceStage("projection.tool-overrides");
      const toolResultOverrides = Object.freeze([
        ...buildToolResultOverrides(failedToolMessageIds),
        ...buildCompressionInspectOverrides(state, renderedBaseMessages),
        ...buildCompressionRecallOverrides(state, renderedBaseMessages),
      ]);
      finishOverrides();
      const reminders = dependencies.reminderService.compute({
        state,
        messages: renderedBaseMessages,
        deletableTokenCount,
      });

      return {
        sessionId: input.sessionId,
        deletableTokenCount,
        messages: Object.freeze(
          prependLeadingUserPrompt(
            injectReminderArtifacts(renderedBaseMessages, reminders),
            dependencies.leadingUserPromptText,
          ),
        ),
        toolResultOverrides,
        reminders,
        conflicts,
        state,
      } satisfies ProjectedMessageSet;
    },
  } satisfies ProjectionBuilder;
}

function buildToolResultOverrides(
  failedToolMessageIds: ReadonlyMap<string, ToolMessageFailure>,
): readonly ToolResultOverride[] {
  return Object.freeze(
    [...failedToolMessageIds].map(([sourceMessageId, failure]) =>
      Object.freeze({
        sourceMessageId,
        toolName: "compression_mark",
        output: stringifyToolMessageFailure(failure),
      } satisfies ToolResultOverride),
    ),
  );
}

function stringifyToolMessageFailure(failure: ToolMessageFailure): string {
  return JSON.stringify({
    ok: false,
    errorCode: failure.errorCode,
    message: failure.message,
    ...(failure.details === undefined ? {} : { details: failure.details }),
  });
}

async function hydrateMessagePolicies(
  canonicalIdentityService: CanonicalIdentityService,
  policies: readonly MessageProjectionPolicySeed[],
): Promise<readonly MessageProjectionPolicy[]> {
  return Object.freeze(
    await Promise.all(
      policies.map(async (policy) => {
        const allocation = await canonicalIdentityService.allocateVisibleId(
          policy.canonicalId,
          policy.visibleKind,
        );

        return Object.freeze({
          ...policy,
          visibleId: allocation.assignedVisibleId,
          visibleSeq: allocation.visibleSeq,
          visibleBase62: allocation.visibleBase62,
        } satisfies MessageProjectionPolicy);
      }),
    ),
  );
}

function toVisibleIdAllocation(
  policy: MessageProjectionPolicy,
): VisibleIdAllocation {
  return Object.freeze({
    canonicalId: policy.canonicalId,
    visibleKind: policy.visibleKind,
    visibleSeq: policy.visibleSeq,
    visibleBase62: policy.visibleBase62,
    assignedVisibleId: policy.visibleId,
    allocatedAt: "projection-replay",
  } satisfies VisibleIdAllocation);
}

function injectReminderArtifacts(
  messages: readonly ProjectedPromptMessage[],
  reminders: readonly ReminderArtifact[],
): ProjectedPromptMessage[] {
  const remindersByAnchor = new Map<string, ReminderArtifact[]>();
  reminders.forEach((reminder) => {
    const bucket = remindersByAnchor.get(reminder.anchorCanonicalId) ?? [];
    bucket.push(reminder);
    remindersByAnchor.set(reminder.anchorCanonicalId, bucket);
  });

  const projected: ProjectedPromptMessage[] = [];
  messages.forEach((message) => {
    projected.push(message);
    if (!message.canonicalId) {
      return;
    }

    const anchoredReminders = remindersByAnchor.get(message.canonicalId) ?? [];
    anchoredReminders.forEach((reminder) => {
      projected.push(
        Object.freeze({
          source: "reminder",
          role: "assistant",
          visibleId: reminder.visibleId,
          contentText: reminder.contentText,
          reminderToolName: CONTEXT_COMPRESSION_NOTICE_TOOL_NAME,
        } satisfies ProjectedPromptMessage),
      );

      if (reminder.inspectListing !== undefined) {
        // Ship the inspect listing as a separate synthetic call pair right after
        // the reminder so the model gets exact ranges without an extra round trip.
        projected.push(
          Object.freeze({
            source: "synthetic",
            role: "assistant",
            visibleId: buildStableVisibleId(
              "reminder",
              parseVisibleId(reminder.anchorVisibleId).visibleSeq,
              `${reminder.visibleId}:inspect`,
            ),
            contentText: reminder.inspectListing,
            reminderToolName: COMPRESSION_INSPECT_TOOL_NAME,
            reminderToolInput: reminder.inspectInput,
          } satisfies ProjectedPromptMessage),
        );
      }

      if (reminder.cpmarkUserReminder !== undefined) {
        projected.push(
          Object.freeze({
            source: "synthetic",
            role: "user",
            visibleId: reminder.cpmarkUserReminder.visibleId,
            contentText: reminder.cpmarkUserReminder.contentText,
            parts: [{
              type: "text",
              text: reminder.cpmarkUserReminder.contentText,
              synthetic: true,
            }],
          } satisfies ProjectedPromptMessage),
        );
      }
    });
  });

  return projected;
}

function prependLeadingUserPrompt(
  messages: readonly ProjectedPromptMessage[],
  leadingUserPromptText?: string,
): ProjectedPromptMessage[] {
  if (!leadingUserPromptText || leadingUserPromptText.trim().length === 0) {
    return [...messages];
  }

  return [
    Object.freeze({
      source: "synthetic",
      role: "user",
      contentText: leadingUserPromptText.trim(),
    } satisfies ProjectedPromptMessage),
    ...messages,
  ];
}

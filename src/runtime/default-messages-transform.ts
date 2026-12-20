import type { LoadedRuntimeConfig } from "../config/runtime-config.js";
import { measurePerformanceStage } from "../performance-diagnostics.js";
import { createCanonicalIdentityService } from "../identity/canonical-identity.js";
import { createFlatPolicyEngine } from "../projection/policy-engine.js";
import { createProjectionBuilder } from "../projection/projection-builder.js";
import { createConfiguredReminderService } from "../projection/reminder-service.js";
import {
  resolvePluginStateDirectory,
  resolveSessionDatabasePath,
} from "./sidecar-layout.js";
import { createResultGroupRepository } from "../state/result-group-repository.js";
import {
  bootstrapSessionSidecar,
  openSessionSidecarRepository,
} from "../state/sidecar-store.js";
import {
  createProjectionBackedMessagesTransformProjector,
  type MessagesTransformProjector,
  type MessagesTransformEnvelope,
  resolveMessagesTransformSessionId,
} from "./messages-transform.js";
import {
  createHistoryReplayReaderFromSessionMessages,
  type SessionHistoryReader,
} from "./session-history.js";

export interface DefaultMessagesTransformProjectorOptions {
  readonly pluginDirectory: string;
  readonly runtimeConfig: LoadedRuntimeConfig;
  readonly readSessionMessages: SessionHistoryReader["readSessionMessages"];
  readonly isSubagentSession: (sessionId: string) => Promise<boolean>;
  readonly onProjectionInputRead?: (input: {
    readonly sessionId: string;
    readonly messages: readonly MessagesTransformEnvelope[];
  }) => Promise<void> | void;
  readonly now?: () => string;
}

export function createDefaultMessagesTransformProjector(
  options: DefaultMessagesTransformProjectorOptions,
): MessagesTransformProjector {
  return createProjectionBackedMessagesTransformProjector({
    buildProjection: async (input) => {
      const sessionId = resolveMessagesTransformSessionId({
        hookInput: input.input,
        currentMessages: input.currentMessages,
      });
      const stateDirectory = resolvePluginStateDirectory(options.pluginDirectory);
      const databasePath = resolveSessionDatabasePath(stateDirectory, sessionId);
      await bootstrapSessionSidecar({ databasePath });

      const sidecar = await openSessionSidecarRepository({ databasePath });

      try {
        const resultGroups = createResultGroupRepository(sidecar);
        const isSubagentSession = await options.isSubagentSession(sessionId);
        const projectionBuilder = createProjectionBuilder({
          historyReplayReader: createHistoryReplayReaderFromSessionMessages({
            readSessionMessages: async (sessionId) => {
              const messages = await measurePerformanceStage("history.host-read", () => options.readSessionMessages(sessionId));
              await options.onProjectionInputRead?.({
                sessionId,
                messages: messages as readonly MessagesTransformEnvelope[],
              });
              return messages;
            },
          }),
          policyEngine: createFlatPolicyEngine({
            smallUserMessageThreshold:
              options.runtimeConfig.smallUserMessageThreshold,
            protectAllUserMessages: isSubagentSession,
          }),
          resultGroupRepository: resultGroups,
          canonicalIdentityService: createCanonicalIdentityService({
            visibleIds: resultGroups,
            allocateAt: options.now,
          }),
          reminderService: createConfiguredReminderService({
            hsoft: options.runtimeConfig.reminder.hsoft,
            hhard: options.runtimeConfig.reminder.hhard,
            hdelete: options.runtimeConfig.reminder.hdelete,
            retirePromptText: options.runtimeConfig.reminder.prompts.retire.text,
            softRepeatEveryTokens:
              options.runtimeConfig.reminder.softRepeatEveryTokens,
            hardRepeatEveryTokens:
              options.runtimeConfig.reminder.hardRepeatEveryTokens,
            allowDelete: options.runtimeConfig.allowDelete,
            cpmarkThreshold: options.runtimeConfig.reminder.cpmarkThreshold,
            promptTextByKind: {
              "soft-compact":
                options.runtimeConfig.reminder.prompts.compactOnly.soft.text,
              "soft-delete":
                options.runtimeConfig.reminder.prompts.deleteAllowed.soft.text,
              "hard-compact":
                options.runtimeConfig.reminder.prompts.compactOnly.hard.text,
              "hard-delete":
                options.runtimeConfig.reminder.prompts.deleteAllowed.hard.text,
            },
          }),
          leadingUserPromptText: options.runtimeConfig.leadingUserPromptText,
        });

        const projection = await projectionBuilder.build({
          sessionId,
          replacementGateOpen: input.replacementGateOpen,
        });
        return { ...projection, isSubagentSession };
      } finally {
        sidecar.close();
      }
    },
  });
}

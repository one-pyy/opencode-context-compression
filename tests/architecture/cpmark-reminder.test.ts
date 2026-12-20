import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadRuntimeConfig, RUNTIME_CONFIG_ENV } from "../../src/config/runtime-config.js";
import { buildStableVisibleId } from "../../src/identity/visible-sequence.js";
import {
  CPMARK_REMINDER_TEXT,
  createConfiguredReminderService,
} from "../../src/projection/reminder-service.js";
import type { ProjectedPromptMessage, ProjectionState } from "../../src/projection/types.js";

const promptTextByKind = {
  "soft-compact": "SOFT_COMPACT",
  "soft-delete": "SOFT_DELETE",
  "hard-compact": "HARD_COMPACT",
  "hard-delete": "HARD_DELETE",
};

type FixtureEntry = {
  readonly id: string;
  readonly kind: "compressible" | "protected" | "deletable";
  readonly tokens: number;
};

function fixture(entries: readonly FixtureEntry[]) {
  const messages: ProjectedPromptMessage[] = [];
  const policies: ProjectionState["messagePolicies"][number][] = [];
  entries.forEach((entry, index) => {
    const sequence = index + 1;
    if (entry.kind === "deletable") {
      messages.push({
        source: "result-group",
        role: "assistant",
        visibleKind: "referable",
        visibleId: buildStableVisibleId("referable", sequence, entry.id),
        visibleTokenCount: entry.tokens,
        contentText: `Summary ${entry.id}`,
      });
      return;
    }

    const visibleId = buildStableVisibleId(entry.kind, sequence, entry.id);
    messages.push({
      source: "canonical",
      role: entry.kind === "protected" ? "user" : "assistant",
      canonicalId: entry.id,
      visibleKind: entry.kind,
      visibleId,
      visibleTokenCount: entry.tokens,
      contentText: `Content ${entry.id}`,
    });
    policies.push({
      canonicalId: entry.id,
      sequence,
      role: entry.kind === "protected" ? "user" : "assistant",
      visibleKind: entry.kind,
      tokenCount: entry.kind === "compressible" ? entry.tokens : 0,
      visibleId,
      visibleSeq: sequence,
      visibleBase62: sequence.toString(36),
    });
  });

  const state: ProjectionState = {
    sessionId: "cpmark-projection-test",
    history: { sessionId: "cpmark-projection-test", messages: [], marks: [], compressionMarkToolCalls: [] },
    markTree: { marks: [], conflicts: [] },
    conflicts: [],
    messagePolicies: policies,
    visibleIdAllocations: [],
    resultGroups: [],
    failedToolMessageIds: new Map(),
  };
  return {
    state,
    messages,
    deletableTokenCount: entries
      .filter((entry) => entry.kind === "deletable")
      .reduce((total, entry) => total + entry.tokens, 0),
  };
}

function service(input: { cpmarkThreshold: number; hsoft: number; softRepeatEveryTokens: number }) {
  return createConfiguredReminderService({
    hsoft: input.hsoft,
    hhard: 1_000_000,
    softRepeatEveryTokens: input.softRepeatEveryTokens,
    hardRepeatEveryTokens: 100,
    allowDelete: false,
    cpmarkThreshold: input.cpmarkThreshold,
    promptTextByKind,
  });
}

test("cpmark user projection uses strict del+comp+protected prefixes and high reminders 1, 4, 7", () => {
  const entries: readonly FixtureEntry[] = [
    { id: "summary", kind: "deletable", tokens: 20 },
    { id: "protected", kind: "protected", tokens: 10 },
    ...Array.from({ length: 9 }, (_, index) => ({
      id: `comp-${index + 1}`, kind: "compressible" as const, tokens: 50,
    })),
  ];
  const input = fixture(entries);
  const reminderService = service({ cpmarkThreshold: 120, hsoft: 1, softRepeatEveryTokens: 1 });
  const reminders = reminderService.compute(input);

  assert.equal(reminders.length, 9);
  assert.deepEqual(
    reminders.filter((reminder) => reminder.cpmarkUserReminder !== undefined)
      .map((reminder) => reminder.anchorCanonicalId),
    ["comp-3", "comp-6", "comp-9"],
  );
  assert.equal(reminders[0]?.anchorCanonicalId, "comp-1");
  assert.equal(reminders[0]?.cpmarkUserReminder, undefined);
  assert.equal(reminders[1]?.anchorCanonicalId, "comp-2");
  assert.equal(reminders[1]?.cpmarkUserReminder, undefined);
  for (const reminder of reminders) {
    if (reminder.cpmarkUserReminder === undefined) continue;
    assert.equal(reminder.cpmarkUserReminder.contentText, CPMARK_REMINDER_TEXT);
    assert.notEqual(reminder.cpmarkUserReminder.visibleId, reminder.visibleId);
  }
  assert.deepEqual(reminderService.compute(input), reminders);
  const prefixReminders = reminderService.compute(fixture(entries.slice(0, 6)));
  assert.equal(prefixReminders.length, 4);
  assert.deepEqual(reminders.slice(0, 4), prefixReminders);
});

test("cpmark high sequence resets on a below-line anchor even when it emits no reminder", () => {
  const input = fixture([
    { id: "first-high", kind: "compressible", tokens: 150 },
    { id: "protected-growth", kind: "protected", tokens: 200 },
    { id: "below-line-without-reminder", kind: "compressible", tokens: 100 },
    { id: "first-high-after-reset", kind: "compressible", tokens: 100 },
  ]);
  const reminders = service({ cpmarkThreshold: 100, hsoft: 150, softRepeatEveryTokens: 150 })
    .compute(input);

  assert.deepEqual(reminders.map((reminder) => reminder.anchorCanonicalId), [
    "first-high", "first-high-after-reset",
  ]);
  assert.ok(reminders.every((reminder) => reminder.cpmarkUserReminder !== undefined));
});

test("cpmark threshold config defaults, overrides and rejects invalid values", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "cpmark-config-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = join(directory, "config.json");
  const load = async (reminder: Record<string, unknown>) => {
    await writeFile(configPath, JSON.stringify({
      version: 1, promptPath: "prompts/compaction.md",
      compactionModels: ["provider/model"], reminder,
    }));
    return loadRuntimeConfig({ [RUNTIME_CONFIG_ENV.configPath]: configPath });
  };
  assert.equal((await load({})).reminder.cpmarkThreshold, 190_000);
  assert.equal((await load({ cpmarkThreshold: 123_000 })).reminder.cpmarkThreshold, 123_000);
  for (const cpmarkThreshold of [0, -1, 1.5, "invalid"]) {
    await assert.rejects(load({ cpmarkThreshold }), /cpmarkThreshold must be a positive integer/);
  }
});

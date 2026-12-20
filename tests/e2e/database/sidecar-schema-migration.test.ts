import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { bootstrapSessionSidecar, openSessionSidecarRepository } from "../../../src/state/sidecar-store.js";
import { createCompactionFailureRepository } from "../../../src/state/compaction-failure-repository.js";
import { createSqliteDatabase } from "../../../src/state/sqlite-runtime.js";

test("sidecar bootstrap drops legacy pending queue without clearing committed result data", async () => {
  const pluginDirectory = await mkdtemp(
    join(tmpdir(), "opencode-context-compression-sidecar-schema-"),
  );
  const databasePath = join(pluginDirectory, "session-schema-migration.db");

  try {
    const repository = await openSessionSidecarRepository({ databasePath });
    repository.createResultGroup({
      markID: "mark-schema-1",
      mode: "compact",
      sourceStartSeq: 2,
      sourceEndSeq: 8,
      modelName: "gpt-test-mini",
      executionMode: "background",
      createdAt: "2026-07-05T00:00:00.000Z",
      committedAt: "2026-07-05T00:00:05.000Z",
      fragments: [
        {
          sourceStartSeq: 2,
          sourceEndSeq: 8,
          replacementText: "Compacted result survives legacy table cleanup.",
        },
      ],
    });
    repository.close();

    const database = createSqliteDatabase(databasePath, {
      enableForeignKeyConstraints: true,
    });
    try {
      database.exec(`
        DROP TABLE compaction_failures;
        CREATE TABLE compaction_failures (
          mark_id TEXT PRIMARY KEY,
          rounds INTEGER NOT NULL,
          last_error TEXT NOT NULL,
          failed_at TEXT NOT NULL
        );
        INSERT INTO compaction_failures (mark_id, rounds, last_error, failed_at)
        VALUES ('mark-legacy-failure', 3, 'legacy model-chain exhaustion', '2026-07-05T00:00:04.000Z');

        CREATE TABLE pending_compactions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          mark_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          processed INTEGER DEFAULT 0
        );
        INSERT INTO pending_compactions (mark_id, created_at, processed)
        VALUES ('mark-schema-1', '2026-07-05T00:00:06.000Z', 1);
        CREATE TABLE pending_global_review (
          singleton INTEGER PRIMARY KEY,
          anchor_id TEXT NOT NULL
        );
        INSERT INTO pending_global_review (singleton, anchor_id) VALUES (1, 'legacy-anchor');
      `);
    } finally {
      database.close();
    }

    await bootstrapSessionSidecar({ databasePath });

    const migrated = createSqliteDatabase(databasePath, {
      enableForeignKeyConstraints: true,
    });
    try {
      const legacyTable = migrated
        .prepare<{ readonly name: string }>(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pending_compactions'`,
        )
        .get();
      const legacyReviewTable = migrated
        .prepare<{ readonly name: string }>(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pending_global_review'`,
        )
        .get();
      const groupCount = migrated
        .prepare<{ readonly count: number }>(
          `SELECT COUNT(*) AS count FROM result_groups`,
        )
        .get();
      const fragmentCount = migrated
        .prepare<{ readonly count: number }>(
          `SELECT COUNT(*) AS count FROM result_fragments`,
        )
        .get();
      const failureTable = migrated
        .prepare<{ readonly name: string }>(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'compaction_failures'`,
        )
        .get();
      const schemaVersion = migrated
        .prepare<{ readonly value: string }>(
          `SELECT value FROM schema_meta WHERE key = 'schema_version'`,
        )
        .get();
      const migratedFailure = migrated
        .prepare<{
          readonly failure_count: number;
          readonly last_error: string;
          readonly last_failed_at: string;
        }>(
          `SELECT failure_count, last_error, last_failed_at
           FROM compaction_failures
           WHERE mark_id = 'mark-legacy-failure'`,
        )
        .get();

      assert.equal(legacyTable, undefined);
      assert.equal(legacyReviewTable, undefined);
      assert.equal(groupCount?.count, 1);
      assert.equal(fragmentCount?.count, 1);
      assert.equal(failureTable?.name, "compaction_failures");
      assert.equal(migratedFailure?.failure_count, 3);
      assert.equal(migratedFailure?.last_error, "legacy model-chain exhaustion");
      assert.equal(
        migratedFailure?.last_failed_at,
        "2026-07-05T00:00:04.000Z",
      );
      assert.equal(schemaVersion?.value, "3");
    } finally {
      migrated.close();
    }

    const migratedRepository = await openSessionSidecarRepository({ databasePath });
    try {
      assert.equal(
        migratedRepository.readResultGroup("mark-schema-1")?.fragments[0]?.replacementText,
        "Compacted result survives legacy table cleanup.",
      );
      const incrementedFailure = createCompactionFailureRepository(
        migratedRepository,
      ).recordFailure({
        markId: "mark-legacy-failure",
        lastError: "new model-chain exhaustion",
        failedAt: "2026-07-05T00:00:07.000Z",
      });
      assert.equal(incrementedFailure.failureCount, 4);
    } finally {
      migratedRepository.close();
    }
  } finally {
    await rm(pluginDirectory, { force: true, recursive: true });
  }
});

test("sidecar bootstrap removes the legacy three-failure limit without losing current rows", async () => {
  const pluginDirectory = await mkdtemp(
    join(tmpdir(), "opencode-context-compression-failure-limit-migration-"),
  );
  const databasePath = join(pluginDirectory, "session-failure-limit-migration.db");

  try {
    await bootstrapSessionSidecar({ databasePath });
    const legacyDatabase = createSqliteDatabase(databasePath, {
      enableForeignKeyConstraints: true,
    });
    try {
      legacyDatabase.exec(`
        DROP TABLE compaction_failures;
        CREATE TABLE compaction_failures (
          mark_id TEXT PRIMARY KEY,
          failure_count INTEGER NOT NULL CHECK (failure_count BETWEEN 1 AND 3),
          last_error TEXT NOT NULL,
          last_failed_at TEXT NOT NULL
        );
        INSERT INTO compaction_failures (
          mark_id,
          failure_count,
          last_error,
          last_failed_at
        ) VALUES (
          'mark-current-failure',
          3,
          'existing model-chain exhaustion',
          '2026-07-17T00:00:00.000Z'
        );
      `);
    } finally {
      legacyDatabase.close();
    }

    await bootstrapSessionSidecar({ databasePath });

    const migratedRepository = await openSessionSidecarRepository({ databasePath });
    try {
      const failureRepo = createCompactionFailureRepository(migratedRepository);
      assert.deepEqual(failureRepo.getFailure("mark-current-failure"), {
        markId: "mark-current-failure",
        failureCount: 3,
        lastError: "existing model-chain exhaustion",
        lastFailedAt: "2026-07-17T00:00:00.000Z",
      });

      const incrementedFailure = failureRepo.recordFailure({
        markId: "mark-current-failure",
        lastError: "next model-chain exhaustion",
        failedAt: "2026-07-17T00:01:00.000Z",
      });
      assert.equal(incrementedFailure.failureCount, 4);
    } finally {
      migratedRepository.close();
    }
  } finally {
    await rm(pluginDirectory, { force: true, recursive: true });
  }
});

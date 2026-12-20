import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { resetCompactionState } from "../../../src/state/reset-compaction.js";
import { createSqliteDatabase } from "../../../src/state/sqlite-runtime.js";
import { ensureLockedSidecarSchema } from "../../../src/state/sidecar-store/schema.js";

test("resetCompactionState clears derived compaction data but preserves replay identity", async () => {
  const directory = await mkdtemp(join(tmpdir(), "opencode-context-compression-resetcpmark-"));
  const databasePath = join(directory, "session.db");
  const database = createSqliteDatabase(databasePath, { enableForeignKeyConstraints: true });

  try {
    ensureLockedSidecarSchema(database);
    database.exec(`
      INSERT INTO visible_sequence_allocations
        (canonical_id, visible_seq, visible_base62, allocated_at)
      VALUES ('msg-1', 1, 'a', '2026-12-20T00:00:00.000Z');
      INSERT INTO result_groups
        (mark_id, mode, source_start_seq, source_end_seq, fragment_count,
         model_name, execution_mode, created_at, committed_at, payload_sha256, applied)
      VALUES ('mark-1', 'compact', 1, 2, 1, 'deepseek/deepseek-flash', 'background',
              '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:01.000Z', 'sha', 1);
      INSERT INTO result_fragments
        (mark_id, fragment_index, source_start_seq, source_end_seq, replacement_text)
      VALUES ('mark-1', 0, 1, 2, 'summary');
      INSERT INTO compaction_failures
        (mark_id, failure_count, last_error, last_failed_at)
      VALUES ('mark-2', 3, 'failed', '2026-12-20T00:00:00.000Z');
      INSERT INTO global_review_state (
        singleton, accumulated_tokens, review_count,
        pending_message_id, pending_part_id, pending_takeover
      ) VALUES (1, 175000, 2, 'msg-review', 'prt-review', 0);
      INSERT INTO toast_events (event_type, created_at, payload, processed)
      VALUES ('compression_complete', '2026-12-20T00:00:00.000Z', '{}', 0);
    `);

    assert.deepEqual(resetCompactionState(database), {
      resultFragments: 1,
      resultGroups: 1,
      compactionFailures: 1,
      globalReviewStates: 1,
      toastEvents: 1,
    });
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM result_groups").get()?.count, 0);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM result_fragments").get()?.count, 0);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM compaction_failures").get()?.count, 0);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM global_review_state").get()?.count, 0);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM toast_events").get()?.count, 0);
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM visible_sequence_allocations").get()?.count,
      1,
    );
  } finally {
    database.close();
    await rm(directory, { force: true, recursive: true });
  }
});

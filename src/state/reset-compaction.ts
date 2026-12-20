import type { SqliteDatabase } from "./sqlite-runtime.js";
import { runInTransaction } from "./sidecar-store/helpers.js";

export interface ResetCompactionStateResult {
  readonly resultFragments: number;
  readonly resultGroups: number;
  readonly compactionFailures: number;
  readonly globalReviewStates: number;
  readonly toastEvents: number;
}

interface CountRow extends Record<string, unknown> {
  readonly count: number;
}

/** Remove derived compaction state while retaining replay inputs and stable ids. */
export function resetCompactionState(
  database: SqliteDatabase,
): ResetCompactionStateResult {
  return runInTransaction(database, () => {
    const result = {
      resultFragments: countRows(database, "result_fragments"),
      resultGroups: countRows(database, "result_groups"),
      compactionFailures: countRows(database, "compaction_failures"),
      globalReviewStates: countRows(database, "global_review_state"),
      toastEvents: countRows(database, "toast_events"),
    };

    database.exec("DELETE FROM result_fragments");
    database.exec("DELETE FROM result_groups");
    database.exec("DELETE FROM compaction_failures");
    database.exec("DELETE FROM global_review_state");
    database.exec("DELETE FROM toast_events");

    return result;
  });
}

function countRows(database: SqliteDatabase, tableName: string): number {
  const row = database
    .prepare<CountRow>(`SELECT COUNT(*) AS count FROM "${tableName}"`)
    .get();
  return row?.count ?? 0;
}

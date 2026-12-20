#!/usr/bin/env node --import tsx

import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { resolveRuntimeConfigRepoRoot } from "../src/config/runtime-config.js";
import {
  resolvePluginStateDirectory,
  resolveSessionDatabasePath,
} from "../src/runtime/sidecar-layout.js";
import {
  acquireSessionFileLock,
  DEFAULT_LOCK_DIRECTORY_NAME,
  releaseSessionFileLock,
  resolvePluginLockDirectory,
} from "../src/runtime/file-lock.js";
import { resetCompactionState } from "../src/state/reset-compaction.js";
import { openLockedSessionSidecarDatabase } from "../src/state/sidecar-store/schema.js";

interface ParsedArgs {
  readonly sessionID: string;
  readonly lockDirectory: string;
  readonly databasePath?: string;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const lock = await acquireSessionFileLock({
    lockDirectory: args.lockDirectory,
    sessionID: args.sessionID,
    note: "resetcpmark",
    pruneEmptyLockDirectory: false,
  });
  if (!lock.acquired) {
    throw new Error(
      `Cannot reset session '${args.sessionID}' while compaction is running (lock: ${lock.lockPath}).`,
    );
  }

  try {
    const databasePath = args.databasePath ?? resolveSessionDatabasePath(
      resolvePluginStateDirectory(resolveRuntimeConfigRepoRoot()),
      args.sessionID,
    );
    if (!existsSync(databasePath)) {
      throw new Error(`Session sidecar database does not exist: ${databasePath}`);
    }

    const database = await openLockedSessionSidecarDatabase(databasePath);
    try {
      const reset = resetCompactionState(database);
      console.log(`Reset compression state for session '${args.sessionID}'.`);
      console.log(`Database: ${databasePath}`);
      console.log(`Deleted result fragments: ${reset.resultFragments}`);
      console.log(`Deleted result groups: ${reset.resultGroups}`);
      console.log(`Cleared failure records: ${reset.compactionFailures}`);
      console.log(`Cleared global review state: ${reset.globalReviewStates}`);
      console.log(`Cleared toast events: ${reset.toastEvents}`);
      console.log("Host history and visible-id allocations were preserved.");
    } finally {
      database.close();
    }
  } finally {
    await releaseSessionFileLock({
      lockDirectory: args.lockDirectory,
      sessionID: args.sessionID,
      pruneEmptyLockDirectory: false,
    });
  }
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      "Usage: resetcpmark <session-id> [--lock-directory <dir>] [--db <path>]",
    );
    process.exit(0);
  }

  const sessionID = argv.find((argument) => !argument.startsWith("-"));
  if (sessionID === undefined || sessionID.length === 0) {
    throw new Error(
      "Usage: resetcpmark <session-id> [--lock-directory <dir>] [--db <path>]",
    );
  }

  const databasePath = readFlag(argv, "--db");
  return {
    sessionID,
    lockDirectory: readFlag(argv, "--lock-directory") ?? resolvePluginLockDirectory(process.cwd(), DEFAULT_LOCK_DIRECTORY_NAME),
    ...(databasePath === undefined ? {} : { databasePath: resolve(databasePath) }),
  };
}

function readFlag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index < 0) {
    return undefined;
  }
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("-")) {
    throw new Error(`Missing value for ${name}.`);
  }
  return value;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

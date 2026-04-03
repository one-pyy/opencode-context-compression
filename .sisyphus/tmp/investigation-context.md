# Investigation Context — OpenCode Context Compression

## Goal
Implement the first two prerequisite tasks for the new standalone plugin repo:

1. seam-debug / no-op observation plugin
2. independent compaction transport validation

## Hard architecture constraints
- Final authority is the current conversation, not old local DCP code.
- This repo is standalone: `/root/_/opencode/opencode-context-compression`.
- `experimental.chat.messages.transform` is the only prompt projection seam.
- Ordinary chat waiting is NOT a `chat.params` concern.
- Ordinary chat must wait at the main send-entry seam before normal add-id/add-message/send flow.
- During lock:
  - ordinary chat waits
  - non-DCP tools continue
  - DCP mark tool is allowed to persist marks, but active batch membership is already frozen
- Compaction is an independent plugin-owned model invocation with its own prompt/context.
- Do NOT assume ordinary `session.prompt` / `prompt_async` is safe for compaction transport.
- Do NOT assume a literal upstream `hostMessageId` field exists. Determine identity-bearing fields from observed payloads.
- Prefer structural boundaries and frozen snapshots over special-case branching.

## Current repo state
- `package.json`, `tsconfig.json`, `.gitignore`, minimal `src/index.ts`, and test directories already exist.
- Dependencies are installed.

## Scope split
- Seam task may edit ONLY:
  - `src/seams/**`
  - `tests/seams/**`
  - helper files under `src/shared/**` only if absolutely necessary and clearly seam-specific
- Transport task may edit ONLY:
  - `src/transport/**`
  - `tests/transport/**`
  - helper files under `src/shared/**` only if absolutely necessary and clearly transport-specific
- DO NOT edit `src/index.ts`, `package.json`, `tsconfig.json`, or README in either slice.
- Owner will integrate shared wiring afterward.

## Desired outputs

### Seam-debug slice
- No-op hook handlers that record payload shape and hook order without mutation.
- Capture `experimental.chat.messages.transform`, `chat.params`, and `tool.execute.before` input/output shape in testable artifacts.
- Tests proving:
  - no-op transform preserves messages
  - observations capture identity-bearing fields

### Transport slice
- A transport contract module that expresses what “independent compaction transport” means.
- Tests proving:
  - ordinary `session.prompt` / `prompt_async` style route is NOT the default safe compaction path
  - transport adapter classifies failure modes cleanly
  - transport path is plugin-owned and independent by contract

## Important coding style rule
- Do not solve problems with ad hoc runtime flags like “justAddedDuringLock”.
- Let boundaries, snapshots, and explicit contracts do the work.

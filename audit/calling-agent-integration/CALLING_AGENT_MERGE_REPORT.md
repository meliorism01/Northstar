# AI Calling Agent — Git Merge & Attribution Report

**Date:** 2026-12-31  
**Source Branch:** `origin/feat/northstar-ai-calling-agent` (`598cb0b`)  
**Target Branch:** `main`  
**Merge Strategy:** Non-squashing `--no-ff` merge (`git merge --no-ff`)

---

## 1. Merge Execution & Commit Hashes

| Commit Hash | Author | Description |
|---|---|---|
| `cedbc32` | Merge commit | `Merge branch 'feat/northstar-ai-calling-agent' into main` (preserves all 47 commits from `eb1bcfe` through `598cb0b`) |
| `31e5790` | Integration fix | `fix(calling): ensure Java 17 test compatibility and cross-platform LF SHA-256 normalization` |

---

## 2. Teammate Authorship Preservation

- **Original Author Preserved:** `Kanav-prog <kanavsharmahprr@gmail.com>` across all **47** commits (`eb1bcfe` to `598cb0b`).
- **History Integrity:** Zero squashing, zero rebasing, zero history rewriting, zero force-push.
- **Collaborator Note:** Merging commits into `main` preserves GitHub contributor attribution via commit author email (`kanavsharmahprr@gmail.com`), but does **not** automatically grant repository collaborator/write permissions on GitHub (which remains controlled by the repository owner in GitHub Settings).

---

## 3. Conflict & Integration Resolution Summary

- `main` was `0` commits ahead of the merge base with `origin/feat/northstar-ai-calling-agent` (`0` textual Git merge conflicts).
- Post-merge verification uncovered two cross-platform/JDK-17 compatibility issues fixed in `31e5790`:
  1. Java 17 `ExecutorService` does not implement `AutoCloseable` (fixed in 4 calling test files).
  2. Windows CRLF checkout altered raw SHA-256 of frozen JSON artifacts in `voice-service/benchmarks/run-benchmark-v2.mjs` (fixed via LF normalization).

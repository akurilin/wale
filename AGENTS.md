# AGENTS.md

Wale is a web-based document editor — a reimagining of Kale (an Electron markdown editor) for the web. It's a prose-first writing app with inline comments, AI integration, and Git-like versioning, all backed by a database instead of a filesystem.

### Testing

- Don't bother with unit tests.
- Keep integration tests in `web/integration/` (run with `make test-integration`). Use Playwright without a browser for one lightweight happy-path sanity check per HTTP API route and MCP tool. Avoid coverage targets, error matrices and edge cases.
- permanent e2e tests are strictly for **core user journeys** — not for proving individual bug fixes, internal invariants, or niche corner cases. It is completely fine (and preferred) to ship a bug fix without adding a permanent test, as long as you verify it works and the existing smoke suite stays green
- only add or extend a permanent e2e spec when introducing a new core flow or when an existing core flow wasn't covered at all
- Import `test` and `expect` from `./helpers/test` in e2e specs so uncaught browser errors fail the test across all tabs and reviewer contexts.
- never let Playwright open its HTML report (`localhost:9323`) in the default browser — keep `open: "never"` in `playwright.config.ts` and/or pass `--reporter=list`
- never run manual testing against deployed/official production versions of the product — always test locally or against isolated temporary storage so you never pollute or accidentally delete real user content
- no fixed sleeps (`waitForTimeout`): wait on a real signal instead — `expect(...).toHaveText/toBeVisible`, `expect.poll`, `expect(async () => ...).toPass()`, `page.waitForResponse` for a save/PUT, stored DB/localStorage state, or `waitForUiSettled` (`web/e2e/helpers/ui.ts`) when asserting that something did *not* move
- no retries, skips, or longer timeouts to get a flaky test green. Find the root cause; if you can't, delete the test and say why in the commit message
- wrap the phases of a long multi-step test in `test.step("...")` so a failure names the step that broke
- `web/property/` holds a one-off **experiment** with fast-check property tests (Markdown export round-trip, diff-review hunks, passage matching). Keep them passing, but don't take them as a reason to add more property tests. Known gaps are `test.fixme` entries with their counterexamples

### Verify

"Done" means you watched the change work, not just that it compiles. Before you commit:

1. **Build:** `make build` (typecheck + production build).
2. **Run the closest tests:** `cd web && npx playwright test e2e/<area>.spec.ts` (e.g. `comments`, `editor`, `share-links`). Playwright boots its own server on a free port against the isolated `wale_test` database, with a minted session cookie and the deterministic `mock-document-edit` assistant model, so it never touches real content or a live LLM.
3. **Verify your change directly (UI or bug repro):** when you changed UI or fixed a bug not covered by an existing smoke test, write a throwaway `web/e2e/scratch-<topic>.spec.ts` (gitignored; the one exception to the `/tmp/` rule, because Playwright only runs specs under `e2e/`). Seed data with `e2e/helpers/storage.ts`, drive the repro/flow, and for UI changes take a screenshot (`await page.screenshot({ path: "/tmp/wale/verify/<name>.png" })`) and inspect the PNG. **Delete the scratch spec once verified** — don't promote one-off repros into the permanent suite. Don't sign in to `make dev` with a real account to test.
4. **Full suite before you commit/push:** `make test` (property tests, integration tests, then all e2e tests).
5. **On failure:** read the `list` output, then the failure artifacts under `/tmp/wale/<workspace-hash>/test-results/<test>/`: `test-failed-1.png`, `error-context.md` (page snapshot), and `trace.zip`. In CI they're in the `playwright-report` artifact.
6. **Escalate:** if the same check still fails after three honest fix attempts, stop and report to the user with the failing output instead of loosening the test.

### Temporary Files

All temporary files (screenshots, logs, scratch files, etc.) must be written under `/tmp/`, not inside the repository. Use a subdirectory like `/tmp/wale/` to keep things organized.

### Git

- When working solo in the main checkout, automatically commit and push your changes after verifying them (even directly on `main`).
- When working inside a git worktree or in parallel with other agents on breaking features, commit to your feature branch instead of pushing directly to `main`. Before merging back into `main`, rebase onto `main`, reset and re-run migrations cleanly (`make wt-reset`), and pass `make build && make test`.

### Parallel Work & Git Worktrees

Wale natively supports concurrent work across multiple git worktrees (including worktrees spawned by Antigravity, Claude Code, or Codex) with isolated Postgres schemas, ports, and Playwright artifacts:

- **Starting in an already-created worktree:** run `make wt-init` (or `make setup`, which is worktree-aware and idempotent). It APFS-clones or refreshes `web/node_modules`, provisions dedicated `wt_<hash>` Postgres schemas in both `wale` and `wale_test`, writes an owner-only worktree-local `web/.env` with `options=-csearch_path=wt_<hash>`, runs migrations on both schemas, and prunes orphaned schemas. Never point a worktree at the shared `public` schema or another worktree's schema.
- **Creating a new worktree manually:** run `make wt-new NAME=<branch-slug>`.
- **Resetting a worktree schema:** run `make wt-reset` to drop and recreate the worktree's own dev and test schemas and re-apply all migrations from scratch.
- **Ports & temp files:** never assume port `3000` or `3100` — `make dev` auto-picks a free port and `make test` automatically selects a free, browser-safe `E2E_PORT` (overridable via `E2E_PORT=<port>`) and `/tmp/wale/<workspace-hash>/` directory. Note that Google OAuth callbacks only work on registered redirect URIs, so use Playwright's minted session cookie for authenticated testing on dynamic ports.
- **Database migrations:** Never edit, rename or remove applied SQL files. The runner checks filenames and SHA-256 hashes before applying new SQL. To change the schema, create new migrations with `make migration NAME=<short_description>` (UTC timestamp prefix `YYYYMMDDHHMMSS_<slug>.sql`) rather than sequential numbers (`009_...`) so parallel branches do not collide.
- **Cleanup:** stop your dev server (`make stop`) and remove manual worktrees with `make wt-rm NAME=<slug-or-path>` (add `FORCE=1` if uncommitted/untracked files exist). If a harness auto-deletes worktree folders, run `make wt-prune` to drop any orphaned Postgres schemas.

### Other Coding Agents

- When asked to interface with Antigravity, Claude, or Codex, invoke their respective CLI harnesses directly on the command line (`agy`, `claude`, and `codex`) rather than trying to invoke another agent from inside the current harness.
- Model names: "Neon", "Carbon", "Hydrogen" are Gemini models in `agy` (`agy models` lists them; effort is part of the name, e.g. `gemini-4-neon-high`). "Astra" is `gpt-6.2-astra` in `codex` (effort via `-c model_reasoning_effort="high"`).
- Put the prompt in a file under `/tmp/wale/` and inline what the agent needs (e.g. `git show <sha>` output for a review), so it needs fewer tools. Run several agents in parallel in the background and write each one's output to its own file.
- Every run is either **read-only** (reviews, questions) or **write** (it does the work). Default to read-only unless the user asks the other agent to make changes.

**`agy` (Antigravity).** Headless `-p` auto-denies any shell command not in an allow rule, then prints `no output produced` and still **exits 0**, so check the output text, not the exit code. Allow rules are plain prefixes: `command(git show)` works, `command(git show*)` silently matches nothing. Pass them per run with `--settings <file>` (never saved):

```json
{"permissions":{"allow":["command(git show)","command(git log)","command(git diff)","command(git status)","command(git grep)","command(cat)","command(sed)","command(grep)","command(rg)","command(ls)","command(head)","command(tail)","command(find)","command(wc)","command(nl)","command(awk)"]}}
```

- Read-only: `agy -p "$(cat /tmp/wale/review/prompt.md)" --model gemini-4-neon-high --mode plan --settings /tmp/wale/agy-readonly.json --print-timeout 0 > /tmp/wale/review/neon.md 2>&1`
- Write: swap `--mode plan` for `--mode accept-edits`, and add allow rules for the commands it must run (e.g. `command(make build)`, `command(npx playwright test)`). Avoid `--dangerously-skip-permissions` outside a throwaway worktree.

**`codex`.** `codex review --commit <sha>` refuses a custom prompt, so use `codex exec` and name the commit in the prompt. `-s` picks the sandbox:

- Read-only: `codex exec -s read-only -m gpt-6.2-astra -c model_reasoning_effort="high" - < /tmp/wale/review/prompt.md > /tmp/wale/review/astra.md 2>&1`. Its answer comes after the last `codex` line in the output; the tool trace comes before it.
- Write: `-s workspace-write` (edits inside the repo only). Never `danger-full-access` or `--dangerously-bypass-approvals-and-sandbox` outside a throwaway worktree.

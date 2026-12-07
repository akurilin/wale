# AGENTS.md

Wale is a web-based document editor — a reimagining of Kale (an Electron markdown editor) for the web. It's a prose-first writing app with inline comments, AI integration, and Git-like versioning, all backed by a database instead of a filesystem.

### Testing

- don't bother with unit tests and integration tests
- only implement a few solid high-leverag e2e smoke tests to validate you didn't break core flows
- never let Playwright open its HTML report (`localhost:9323`) in the default browser — keep `open: "never"` in `playwright.config.ts` and/or pass `--reporter=list`
- never run manual testing against deployed/official production versions of the product — always test locally or against isolated temporary storage so you never pollute or accidentally delete real user content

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
- **Database migrations:** create new migrations with `make migration NAME=<short_description>` (UTC timestamp prefix `YYYYMMDDHHMMSS_<slug>.sql`) rather than sequential numbers (`009_...`) so parallel branches do not collide.
- **Cleanup:** stop your dev server (`make stop`) and remove manual worktrees with `make wt-rm NAME=<slug-or-path>` (add `FORCE=1` if uncommitted/untracked files exist). If a harness auto-deletes worktree folders, run `make wt-prune` to drop any orphaned Postgres schemas.

### Other Coding Agents

- When asked to interface with Antigravity, Claude, or Codex, invoke their respective CLI harnesses directly on the command line (`agy`, `claude`, and `codex`) rather than trying to invoke another agent from inside the current harness.

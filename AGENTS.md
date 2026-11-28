# AGENTS.md

This file provides guidance to coding agents (Claude Code, Codex, etc.) working in this repository.

## Project Overview

Wale is a web-based document editor — a reimagining of Kale (an Electron markdown editor) for the web. It's a prose-first writing app with inline comments, AI integration, and Git-like versioning, all backed by a database instead of a filesystem.

## Tech Stack

- **Frontend**: Next.js 16 (App Router) + React 19 + TypeScript + Tailwind CSS 4
- **Editor**: TipTap (ProseMirror-based rich text editor) with StarterKit
- **Backend/DB**: Postgres 17 via the `postgres` (Postgres.js) driver, plain SQL migrations
- **AI**: Vercel AI SDK (`ai` + `@openrouter/ai-sdk-provider`) with `@assistant-ui/react` for the chat panel. Every model goes through OpenRouter, so any tool-capable model on openrouter.ai can be picked per document; the default is in `web/lib/assistant/model-ids.ts`
- **Hosting**: Render, defined as a Blueprint in `render.yaml` (web service + managed Postgres)
- **Auth**: none yet. The app is deliberately unauthenticated for now

## Project Structure

```
web/                — Next.js application (all app code lives here)
  app/              — App Router pages, layouts, and API routes
  lib/db/           — Shared Postgres connection pool
  lib/document/     — Document storage, assistant document tools
  db/migrations/    — Numbered SQL migrations, applied by db/migrate.mjs
  e2e/              — Playwright specs (e2e/helpers seeds scratch documents)
  public/           — Static assets
render.yaml         — Render Blueprint (deploy config)
```

## Node Version

This project requires Node 22 for Node-related work. Use `./scripts/with-node.sh` from the `web/` directory for commands that depend on Node, such as `node`, `npm`, `npx`, or Next.js tooling. Do not use it for unrelated shell commands like `git`, `rg`, `ls`, or file operations.

The wrapper loads `nvm`, uses the version from the repo's `.nvmrc`, installs it if needed, and then runs the command without printing the full `nvm` bootstrap every time.

```bash
cd web
./scripts/with-node.sh npm run lint
```

## Commands

All commands run from the `web/` directory:

```bash
cd web
./scripts/with-node.sh npm run dev          # Start dev server (localhost:3000)
./scripts/with-node.sh npm run build        # Production build
./scripts/with-node.sh npm run lint         # ESLint (flat config, Next.js + TypeScript rules)
./scripts/with-node.sh npm run format       # Apply formatting (Prettier)
./scripts/with-node.sh npm run format:check # Check formatting (Prettier)
./scripts/with-node.sh npm run typecheck    # TypeScript type checking (tsc --noEmit)
./scripts/with-node.sh npm run start        # Start production server
./scripts/with-node.sh npm run db:migrate   # Apply pending SQL migrations
./scripts/with-node.sh npm run test:unit    # Vitest (storage tests hit the real database)
./scripts/with-node.sh npm run test:e2e     # Playwright
```

After completing code changes, always run the linter and the formatter before handing off work. Use the repo's lint command (`./scripts/with-node.sh npm run lint`) and apply formatting with the repo's formatter command (`./scripts/with-node.sh npm run format`). Use `./scripts/with-node.sh npm run format:check` only when you specifically need a verification-only check, such as CI.

### Pre-commit hooks

Husky + lint-staged runs automatically on `git commit`:

- **gitleaks** scans staged changes for secrets (requires `brew install gitleaks`)
- **ESLint** (`--fix`) + **Prettier** (`--write`) on staged `.ts/.tsx/.js/.jsx` files
- **Prettier** on staged `.json/.md/.css/.yaml` files
- **ShellCheck** on staged `.sh` files (requires `brew install shellcheck`)

### CI

GitHub Actions runs on push to `main` and PRs:

- `.github/workflows/ci.yml`: ESLint, Prettier, TypeScript, Next.js build, gitleaks, ShellCheck
- `.github/workflows/playwright.yml`: starts a Postgres 17 service, runs migrations, then Vitest and Playwright

## Database

Documents live in a single `documents` table (see `web/db/migrations/`). Each row holds the TipTap `doc`, a `meta` blob (token usage, selected model), and the chat `messages`. The `is_temporary` column is a separate scratch namespace used by tests and `?tmp=true` URLs, so tests never touch real documents.

**Local**: Wale has its own `wale` database and `wale` role inside the existing Docker Postgres 17 container (`koom-postgres-1`, published on `127.0.0.1:54322`). `web/.env` sets `DATABASE_URL` (see `web/.env.example`). If the container is stopped, run `docker start koom-postgres-1`.

**Schema changes**: add a new numbered file such as `web/db/migrations/002_add_x.sql`, then run `npm run db:migrate`. Never edit a migration that has already been applied. Applied migrations are recorded in `schema_migrations`.

## Deployment

Render deploys from `render.yaml` (a Blueprint): a Node web service rooted at `web/`, plus a managed Postgres whose internal connection string is injected as `DATABASE_URL`. Migrations run as the pre-deploy command, and `/api/health` (which pings the database) is the health check. Deploys start once GitHub checks pass on `main`. `OPENROUTER_API_KEY` is set in the Render dashboard.

## Architecture Notes

- **Document format**: TipTap JSON internally (stored as `jsonb` in Postgres), markdown on export
- **Assistant revisions**: assistant edits use a revision token hashed from key-sorted JSON (see `lib/document/agent-document.ts`), because `jsonb` doesn't keep key order
- **Comments**: Stored as marks in the TipTap document tree, not as HTML markers
- **Path alias**: `@/*` maps to `web/*` in TypeScript/imports
- **CSS**: Tailwind 4 with `@import "tailwindcss"` syntax. TipTap editor styles are in `web/app/globals.css`
- **ESLint**: Flat config (`eslint.config.mjs`) using `eslint-config-next` core-web-vitals + TypeScript presets + `eslint-config-prettier`
- **Formatting**: Prettier (config in `web/.prettierrc`)

## Source Documentation

- Add a concise comment above developer-facing functions and components in source modules (tests excluded).
- Each comment should explain what the function does, why it exists in Wale, and any non-obvious quirks or assumptions a reader would otherwise have to reverse-engineer.
- Prefer comments that help someone understand behavior and boundaries quickly; avoid boilerplate comments that only restate the code.

## Manual QA

Use `agent-browser` (dev dependency in `web/`) as the **only** tool for visual verification and browser-based QA. Always invoke via `npx` from the `web/` directory. **Never use Playwright directly for manual QA** — always use `agent-browser`.

Use manual QA during active development, especially for UI, interaction, and visual changes. If the task is only regression checking or validation, prefer the relevant automated test suite instead of treating manual QA as required.

**Always use a random port** to avoid clashing with the user or other agents:

```bash
# 1. Pick a random port and start a dev server on it
PORT=$(jot -r 1 3100 3999)
cd web && ./scripts/with-node.sh npx next dev --port $PORT &

# 2. Use agent-browser against that port
./scripts/with-node.sh npx agent-browser open http://localhost:$PORT
./scripts/with-node.sh npx agent-browser screenshot [path]            # Viewport screenshot
./scripts/with-node.sh npx agent-browser screenshot --full [path]     # Full-page screenshot
./scripts/with-node.sh npx agent-browser snapshot                     # Accessibility tree with element refs
./scripts/with-node.sh npx agent-browser click @ref                   # Click an element by ref
./scripts/with-node.sh npx agent-browser keyboard type "text"         # Type text
./scripts/with-node.sh npx agent-browser press Enter                  # Press a key
./scripts/with-node.sh npx agent-browser close                        # Close the browser

# 3. Kill the dev server when done
lsof -ti:$PORT | xargs kill -9 2>/dev/null
```

Never use port 3000 for agent QA — that's reserved for the user's own dev server.

## Temporary Files

All temporary files (screenshots, logs, scratch files, etc.) must be written under `/tmp/`, not inside the repository. Use a subdirectory like `/tmp/wale/` to keep things organized.

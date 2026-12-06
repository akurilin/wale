# Wale

Wale is a web-based writing editor built around a simple idea: drafting and AI-assisted revision should happen in the same place.

Instead of treating the document as something you paste into a chat window, Wale keeps the editor and the assistant side by side. The assistant works against the current document state on the backend, so it can discuss the draft and make targeted edits without leaving the writing flow.

## Interface

### Full Workspace — Editor, Margin Comments, and Assistant
![Wale full workspace with essay editor, inline margin comments, and assistant chat](docs/screenshots/wale-workspace.png)

### Selection Toolbar & Focused Context
![Wale selection floating toolbar with formatting controls and Comment action](docs/screenshots/wale-floating-toolbar.png)

### Distraction-Free Margin Commenting
![Wale focused writing layout with assistant panel collapsed and inline comment threads](docs/screenshots/wale-margin-comments.png)

## What Problem It Is Trying To Solve

Most writing tools force an awkward tradeoff:

- editors feel good to write in, but AI help is bolted on from the outside
- AI chats are flexible, but they usually work on pasted excerpts instead of the real document
- file-oriented workflows are powerful, but they are not especially friendly for web-native writing

Wale is trying to close that gap with a web-native editor that is:

- prose-first
- document-aware
- capable of direct assistant-driven edits
- designed for richer document workflows over time

## Current State

The live codebase is still early, but it already includes:

- a Next.js App Router application
- a Plate-based prose editor with a selection floating toolbar and Markdown shortcuts
- Google Docs-style inline comments with vertically aligned margin bubbles and on-demand **Ask Wale** threads
- a document-aware assistant panel with OpenRouter model selection and usage tracking
- collapsible left/right panels from a VS Code-style top application bar
- backend document editing for assistant-driven rewrites and formatting changes
- Postgres-backed document storage with stable random document IDs and freeform titles
- a Render Blueprint (`render.yaml`) for deployment
- Playwright end-to-end smoke tests

Today the app is centered on a single-document editing loop. Some larger product ideas exist elsewhere in the repo, but this README is meant to describe what is actually implemented now.

## Tech Stack

- Next.js 16
- React 19
- TypeScript
- Plate
- Tailwind CSS 4
- Vercel AI SDK
- Playwright

## Repository Layout

- `web/` — the main application
- `web/db/migrations/` — SQL schema migrations
- `render.yaml` — Render deployment Blueprint
- `docs/` — planning notes and exploratory docs

## Getting Started

Run everything from the repository root with `make` (it handles Node 22 and the `web/` subdirectory automatically).

You need a Postgres 17+ database. Run `make setup` (which creates `web/.env` if missing, installs dependencies, and runs migrations), set `DATABASE_URL` and `OPENROUTER_API_KEY` in `web/.env`, then start the app:

```bash
make setup
make dev
```

Then Wale opens in your browser automatically (default [http://localhost:3000](http://localhost:3000), or the next available port if `3000` is busy). Pass `NO_OPEN=1` (e.g. `make dev NO_OPEN=1`) or `npm run dev -- --no-open` to skip opening the browser.

If no file is specified, the app opens the first available document. Documents are stored as Plate JSON (`jsonb`) in Postgres.

## Common Commands

Run `make` with no arguments to see all commands:

```bash
make dev              # Start the dev server (auto-picks a free port) and open browser
make dev NO_OPEN=1    # Start the dev server without opening the browser
make stop             # Stop the running local Wale dev server
make setup     # Install deps, create web/.env if needed, run DB migrations
make migrate   # Run Postgres migrations
make build     # Typecheck and build for production
make test      # Run Playwright E2E smoke tests
make test-ui   # Open Playwright interactive runner
```

## Testing

Create a separate local Postgres database named `wale_test` once, owned by
the application role (for example, `createdb -O wale wale_test` as a local
administrator). Playwright uses the local `DATABASE_URL` credentials with
that database name, or an explicit loopback `TEST_DATABASE_URL` pointing to
`wale_test`. The test server migrates it automatically. Its contents are
disposable and are reset between tests.

Playwright end-to-end smoke tests live in `web/e2e/` and run sequentially by default for predictable local results.

## How The App Works Today

- the editor loads and saves the current document through the document API
- the assistant sends chat requests through the chat API
- before a chat request is sent, the client flushes the latest editor state to storage
- the backend assistant can then read and modify the canonical document state

That means the assistant is working with the real document, not with a stale client-only copy or a pasted excerpt.

## Status

Wale is an active prototype. The current implementation is strongest around editor behavior, document persistence, and assistant-driven editing. There is no authentication yet: anyone with the URL can read and edit every document. Collaboration, versioning, and auth are still to come.

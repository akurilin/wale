# Wale

**A prose-first document editor built for the full arc of writing: drafting, AI-assisted revision you actually control, private feedback from human readers, and publishing to your own site.**

![Wale workspace with essay editor, user and AI margin comments, and multi-tab assistant](docs/screenshots/wale-workspace.png)

## Why Wale?

Writing with AI and getting feedback from readers usually means fighting your tools:

- **AI chat lives outside the draft.** Copy-pasting paragraphs back and forth between a doc and a chat window strips context and turns simple edits into manual re-assembly.
- **AI edits are all-or-nothing.** Asking a model to tighten a section often overwrites your voice indiscriminately, leaving you squinting to figure out what changed.
- **Sharing early drafts invites noise and groupthink.** In traditional shared docs, every reviewer sees everyone else’s comments, reads past your private notes, and tries to comment on prose that keeps shifting underneath them.
- **Incorporating feedback means tab-juggling.** Flipping between reader notes and your live draft breaks concentration—and editing a shared doc directly can mangle the exact passages people commented on.
- **Publishing is one more manual pass.** Getting a finished piece onto a static blog means exporting, fixing up Markdown, copying images, and retyping front matter every time you revise.

Wale puts drafting, revision, review, and publishing into one calm workspace designed around how writers actually work.

---

## Write, Comment, and Revise in One Place

Draft on a clean, distraction-free page while an editor-aware assistant sits beside it—reading and working against your real document instead of pasted excerpts.

- **Collaborative margin comments** stay aligned beside the prose. Leave notes for yourself, click **Ask Wale** when you want help rewriting a highlighted span (with one-click **Undo**), or let Wale leave its own margin suggestions—visually distinguished from yours.
- **Quotes that jump to the page.** When Wale quotes your draft, the quote is a link: click it and the editor scrolls to that exact passage and highlights it.
- **Multiple chat tabs per article** let you keep separate conversations open at once (for instance, one thread for line edits and another for structure).
- **Live web research.** Wale can search the web, read a page, and map a site, then cite and link what it finds instead of guessing from memory.
- **A checklist Wale can work through.** Keep an article to-do list beside the draft; send any task to the assistant with one click, and it ticks the task off when it’s done.
- **Fast / Deep model toggle** gives you one click between quick copyedits and deeper structural critique—without sifting through a wall of model dropdowns.
- **Rich articles, still plain Markdown underneath:** hyperlinks (`⌘K`), drag-and-drop images with captions and alt text, and footnotes (`⌘⌥F`) that stay numbered as you edit.

### Know what every reply costs

The spend counter sits next to the Fast / Deep toggle. Open it to see the last reply’s token breakdown—how much was served from the prompt cache, written to it, or sent fresh—plus running totals for the article. Wale marks its prompts for caching, so you can see how much of each reply was cheap cached input instead of guessing. (The numbers below are example data.)

<p align="center"><img src="docs/screenshots/wale-spend-cache.png" alt="Spend popover with example numbers: the last reply 93% cached, with Cached, Written, Fresh, and Out token counts and document totals" width="420"></p>

---

## Review AI Edits Without Losing Your Voice

When you want Wale to edit your prose—not just talk about it—press `⌘↵` (or ask Wale to propose edits as a diff).

![Interactive AI diff review with inline word-level diffs and right-margin Keep/Reject controls](docs/screenshots/wale-diff-review.png)

Instead of silently rewriting your draft, Wale shows word-level additions and removals directly on the page. A **Keep / Reject** toolbar tracks the active change in the right margin so it never covers your prose, and keyboard shortcuts (`Y` keep, `N` reject, `↑↓` move, `⌘Z` undo) let you move through a whole copyedit pass in seconds—keeping what sharpens your piece and discarding what doesn’t.

---

## Share Frozen Drafts with Private Reviewer Spaces

When a draft is ready for human eyes, create one read-only review link for the article and send it to a person or a whole group. Your private margin comments and AI notes never leave your workspace.

![Read-only reviewer share view with private margin comments and author reply](docs/screenshots/wale-reviewer-share.png)

- **Zero friction for readers:** reviewers enter their name—no account or sign-up required—highlight any passage, and leave margin comments.
- **No groupthink:** every reviewer gets their own private copy. They only see their own comments and your replies, never other reviewers’ feedback.
- **Nothing shifts under a comment:** a reviewer’s copy follows your edits until they post their first comment, then it locks, so their notes always point at the text they actually read.
- **Revoke anytime:** turn off the link when a round of feedback wraps up; everything reviewers already wrote is kept.

---

## Triage Feedback Side-by-Side with Your Live Draft

All reviewer comments flow back into one organized feedback view for the article—color-coded by reviewer and filterable by person or status.

![Side-by-side feedback view with live editable draft on the left and synced frozen snapshot with color-coded reviewer comments on the right](docs/screenshots/wale-feedback-review.png)

Switch to **Side by side** with **Sync scroll** turned on: read what reviewers saw and every reader’s margin threads on the right while revising your live draft on the left. Reply privately to any reviewer, mark threads resolved as you address them, or copy/export the full feedback transcript in one click.

---

## Publish Straight into Your Hugo Site

Wale exports any article as a [Hugo](https://gohugo.io/) leaf bundle: an `index.md` with TOML front matter, footnotes, and links, plus every image in the article, in a folder you unzip into `content/`.

![Hugo front matter panel open over an article with an image, a hyperlink, and a footnote](docs/screenshots/wale-hugo-export.png)

- **Front matter lives with the article.** Description, subtitle, tagline, tags, slug, date, and draft status are edited in the Hugo panel—or ask Wale to fill them in from the text.
- **Safe to re-export.** The first export pins the slug and date, so renaming the article or exporting again lands in the same folder without clobbering anything.

### Let your coding agent pull articles itself

Generate a personal API token in **Settings** and paste the snippet beside it into your Hugo repo’s `AGENTS.md`. From then on, any coding agent working in that repo (Claude Code, Codex, and the like) can read Wale’s [OpenAPI](https://www.openapis.org/) spec at `/api/openapi.json`, list your articles, and download a bundle straight into the site—no manual export, no unzipping.

![API Token section of Settings with a masked personal token and the AGENTS.md snippet that points agents at the OpenAPI spec](docs/screenshots/wale-api-token.png)

The token is read-only: it reaches only the spec, the article list, and the Hugo export. It is never stored in the database, and rotating it locks out the old one immediately.

---

## Also Built In

- **Automatic version history:** snapshots are captured automatically before AI edits, on sharp deletions, and periodically as you write—with one-click restore.
- **Open it in several tabs at once:** the same article stays in sync across browser tabs, and a conflicting save never silently overwrites your draft.
- **Portable backups:** export your entire document library as Markdown in a `.zip` archive anytime.
- **Private by default:** single-owner workspace protected with Google sign-in; only the frozen review links you explicitly create are accessible to others.

---

## Running Locally

You need Node 22 and a local Postgres 17+ database. Run everything from the repository root with `make`:

```bash
make setup    # Install dependencies, bootstrap web/.env, and run migrations
make dev      # Start the local server (auto-picks a free port) and open Wale
```

Configure `DATABASE_URL`, `OPENROUTER_API_KEY`, and your local auth variables in `web/.env`. Set `FIRECRAWL_API_KEY` too if you want the assistant’s web research tools.

### Useful Commands

```bash
make dev            # Start local dev server (use NO_OPEN=1 to skip opening browser)
make stop           # Stop the local dev server
make build          # Typecheck and build for production
make test           # Run Playwright E2E smoke tests against isolated wale_test DB
make bench-cache    # Check assistant prompt caching locally, free of charge
make screenshots    # Regenerate README screenshots from deterministic demo data
```

> **Note on tests & demo screenshots:** Create a disposable local database named `wale_test` once (`createdb -O wale wale_test`). Both `make test` and `make screenshots` run against `wale_test` (never your real workspace) and clean up after themselves.

### Comparing assistant cache costs

Run from the repo root with local `wale_test` available. The benchmark creates and migrates its own temporary schema, seeds a fresh synthetic essay for each session, and drops the schema when finished. The benchmark never connects to a deployed Wale server.

```bash
make bench-cache                            # Offline inspection only
make bench-cache LIVE=1 RUNS=3                # Paid, back-to-back turns
make bench-cache LIVE=1 RUNS=3 COLD=1         # Paid, fresh prefix each turn
```

Paid runs require `OPENROUTER_API_KEY` in `web/.env`. They use the Fast tier by default. `MODEL=deep` selects the more expensive Deep model. `BUDGET_USD=5` is the default per invocation. The runner checks cumulative reported spend before each request and stops on missing cost. The last request can take it over budget.

All three policies share Wale's sidebar prompt, tool definitions, context limits and emergency pruning. Web research is disabled. **Current** uses the production policy in this checkout. **Append-only** retains all history until context pressure. **Selective** keeps edit results while still replacing older document and comment reads. These options are internal to the benchmark.

The [scenario](web/scripts/cache/scenario.ts) makes six surgical replacements and asks a question about the edited text. Turn six exercises the first scheduled pruning of older edits. Each stage runs every policy, with a random starting order that rotates across repetitions.

1. **Inspect** checks the SDK's outgoing cache markers and counts changes to previous messages. Scripted responses exercise the real database tools without contacting OpenRouter.
2. **Replay** measures the cost of the same 19 requests per policy. It scripts a read and edit on every editing turn. Provider replies are capped at 16 tokens and discarded. Compare `inputUSD` to isolate prompt costs.
3. **Edit** lets the model choose its own tools and generate full replies. Compare `perSuccessUSD` including failed attempts, reasoning and output. Every turn checks the full draft text, and the final answer must identify the updated key. A mismatch exits nonzero.

Paid requests pin Anthropic via OpenRouter. A unique system prefix separates sessions. `COLD=1` changes that prefix between turns to mimic expiration while retaining within-turn reuse. Neither regime measures actual user pause frequency.

The command prints the results directory under `/tmp/wale/cache-*`. Each stage has a JSON summary. `sessions.json` holds individual runs and `steps.jsonl` records request usage, provider, tool calls and the first changed message index (`-1` means the prior prefix survived). Rewrites exclude the artificial cold prefix. Costs and time to first text are averages, counts are totals, and cache percentage is cached input divided by total input. A negative delta means lower average billed cost than current. Check successful sessions and failed edits before interpreting savings.

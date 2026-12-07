# Wale

**A prose-first document editor built for the full arc of writing: drafting, AI-assisted revision you actually control, and private feedback from human readers.**

![Wale workspace with essay editor, user and AI margin comments, and multi-tab assistant](docs/screenshots/wale-workspace.png)

## Why Wale?

Writing with AI and getting feedback from readers usually means fighting your tools:

- **AI chat lives outside the draft.** Copy-pasting paragraphs back and forth between a doc and a chat window strips context and turns simple edits into manual re-assembly.
- **AI edits are all-or-nothing.** Asking a model to tighten a section often overwrites your voice indiscriminately, leaving you squinting to figure out what changed.
- **Sharing early drafts invites noise and groupthink.** In traditional shared docs, every reviewer sees everyone else’s comments, reads past your private notes, and tries to comment on prose that keeps shifting underneath them.
- **Incorporating feedback means tab-juggling.** Flipping between reader notes and your live draft breaks concentration—and editing a shared doc directly can mangle the exact passages people commented on.

Wale puts drafting, revision, and review into one calm workspace designed around how writers actually work.

---

## Write, Comment, and Revise in One Place

Draft on a clean, distraction-free page while an editor-aware assistant sits beside it—reading and working against your real document instead of pasted excerpts.

- **Collaborative margin comments** stay aligned beside the prose. Leave notes for yourself, click **Ask Wale** when you want help rewriting a highlighted span (with one-click **Undo**), or let Wale leave its own margin suggestions—visually distinguished from yours.
- **Multiple chat tabs per article** let you keep separate conversations open at once (for instance, one thread for line edits and another for structure).
- **Fast / Deep model toggle** gives you one click between quick copyedits and deeper structural critique—without sifting through a wall of model dropdowns.
- **Quiet drafting essentials** stay out of the way until you need them: live word count, Markdown shortcuts, an article checklist, and automatic version history.

---

## Review AI Edits Without Losing Your Voice

When you want Wale to edit your prose—not just talk about it—press `⌘↵` (or ask Wale to propose edits as a diff).

![Interactive AI diff review with inline word-level diffs and right-margin Keep/Reject controls](docs/screenshots/wale-diff-review.png)

Instead of silently rewriting your draft, Wale shows word-level additions and removals directly on the page. A **Keep / Reject** toolbar tracks the active change in the right margin so it never covers your prose, and keyboard shortcuts (`Y` keep, `N` reject, `↑↓` move, `⌘Z` undo) let you move through a whole copyedit pass in seconds—keeping what sharpens your piece and discarding what doesn’t.

---

## Share Frozen Drafts with Private Reviewer Spaces

When a draft is ready for human eyes, create a read-only share link. Wale freezes a clean snapshot of the article—stripping out your private AI notes and letting you keep editing your live draft without moving the ground under your readers.

![Read-only reviewer share view with private margin comments and author reply](docs/screenshots/wale-reviewer-share.png)

- **Zero friction for readers:** reviewers enter their name—no account or sign-up required—highlight any passage, and leave margin comments.
- **No groupthink:** every reviewer gets their own isolated comment space. They only see their own comments and your private replies, never other reviewers’ feedback.
- **Revoke anytime:** close a review link or delete past snapshots whenever a round of feedback wraps up.

---

## Triage Feedback Side-by-Side with Your Live Draft

All reviewer comments flow back into one organized feedback view for the article—color-coded by reviewer and filterable by person, status, or snapshot.

![Side-by-side feedback view with live editable draft on the left and synced frozen snapshot with color-coded reviewer comments on the right](docs/screenshots/wale-feedback-review.png)

Switch to **Side by side** with **Sync scroll** turned on: read the frozen snapshot and every reader’s margin threads on the right while revising your live draft on the left. Reply privately to any reviewer, mark threads resolved as you address them, or copy/export the full feedback transcript in one click.

---

## Also Built In

- **Automatic version history:** snapshots are captured automatically before AI edits, on sharp deletions, and periodically as you write—with one-click restore.
- **Portable backups:** export your entire document library as Markdown in a `.zip` archive anytime.
- **Private by default:** single-owner workspace protected with Google sign-in; only the frozen review links you explicitly create are accessible to others.

---

## Running Locally

You need Node 22 and a local Postgres 17+ database. Run everything from the repository root with `make`:

```bash
make setup    # Install dependencies, bootstrap web/.env, and run migrations
make dev      # Start the local server (auto-picks a free port) and open Wale
```

Configure `DATABASE_URL`, `OPENROUTER_API_KEY`, and your local auth variables in `web/.env`.

### Useful Commands

```bash
make dev            # Start local dev server (use NO_OPEN=1 to skip opening browser)
make stop           # Stop the local dev server
make build          # Typecheck and build for production
make test           # Run Playwright E2E smoke tests against isolated wale_test DB
make screenshots    # Regenerate README screenshots from deterministic demo data
```

> **Note on tests & demo screenshots:** Create a disposable local database named `wale_test` once (`createdb -O wale wale_test`). Both `make test` and `make screenshots` run against `wale_test` (never your real workspace) and clean up after themselves.

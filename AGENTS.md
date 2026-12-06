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

- When you finish making and verifying changes, automatically commit and push them (even directly on `main`).

### Other Coding Agents

- When asked to interface with Antigravity, Claude, or Codex, invoke their respective CLI harnesses directly on the command line (`agy`, `claude`, and `codex`) rather than trying to invoke another agent from inside the current harness.

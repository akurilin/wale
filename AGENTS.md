# AGENTS.md

Wale is a web-based document editor — a reimagining of Kale (an Electron markdown editor) for the web. It's a prose-first writing app with inline comments, AI integration, and Git-like versioning, all backed by a database instead of a filesystem.

### Testing

- don't bother with unit tests and integration tests
- only implement a few solid high-leverag e2e smoke tests to validate you didn't break core flows

### Temporary Files

All temporary files (screenshots, logs, scratch files, etc.) must be written under `/tmp/`, not inside the repository. Use a subdirectory like `/tmp/wale/` to keep things organized.

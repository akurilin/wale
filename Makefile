.DEFAULT_GOAL := help
.PHONY: help setup dev stop migrate migration build test test-property test-integration test-ui screenshots wt-init wt-reset wt-new wt-rm wt-prune

WEB := cd web && INIT_CWD="$(CURDIR)" ./scripts/with-node.sh
TRUTHY := 1 true yes on TRUE YES ON

help: ## Show available commands
	@awk 'BEGIN {FS = ":.*## "; printf "\nWale commands:\n\n"} /^[a-zA-Z_-]+:.*?## / {printf "  \033[36mmake %-11s\033[0m %s\n", $$1, $$2} END {printf "\n"}' $(MAKEFILE_LIST)

setup: ## Install dependencies, bootstrap .env, and run DB migrations (worktree-aware)
	$(WEB) node scripts/worktree.mjs setup

wt-init: ## Isolate and bootstrap the current git worktree (schema, .env, deps, migrations)
	$(WEB) node scripts/worktree.mjs init $(if $(filter $(TRUTHY),$(FORCE)),--force,) $(if $(FROM),--from "$(FROM)",)

wt-reset: ## Drop and recreate the current worktree's isolated Postgres schemas and re-run migrations
	$(WEB) node scripts/worktree.mjs reset

wt-new: ## Create and bootstrap an isolated git worktree (NAME=<slug> [DIR=<dir>] [BASE=<ref>])
	@test -n "$(NAME)" || (echo "Usage: make wt-new NAME=<branch-slug> [DIR=<parent-dir>] [BASE=<git-ref>]" >&2; exit 1)
	$(WEB) node scripts/worktree.mjs new "$(NAME)" $(if $(DIR),--dir "$(DIR)",) $(if $(BASE),--base "$(BASE)",)

wt-rm: ## Stop dev server, drop isolated DB schema, and remove a worktree (NAME=<slug-or-path>)
	@test -n "$(NAME)" || (echo "Usage: make wt-rm NAME=<slug-or-path> [FORCE=1]" >&2; exit 1)
	$(WEB) node scripts/worktree.mjs rm "$(NAME)" $(if $(filter $(TRUTHY),$(FORCE)),--force,)

wt-prune: ## Drop orphaned Postgres schemas for deleted git worktrees
	$(WEB) node scripts/worktree.mjs prune $(if $(filter $(TRUTHY),$(DRY_RUN)),--dry-run,)

NO_OPEN ?=
OPEN ?=

dev: ## Start the Wale dev server and open browser (use NO_OPEN=1 or OPEN=0 to skip)
	cd web && INIT_CWD="$(CURDIR)" NO_OPEN=$(NO_OPEN) OPEN=$(OPEN) ./scripts/with-node.sh npm run dev

stop: ## Stop the running local Wale dev server
	$(WEB) npm run stop

migrate: ## Run Postgres database migrations
	$(WEB) npm run db:migrate

migration: ## Create a UTC-timestamped SQL migration file (NAME=<short_description>)
	@test -n "$(NAME)" || (echo "Usage: make migration NAME=<short_description>" >&2; exit 1)
	$(WEB) node scripts/worktree.mjs migration "$(NAME)"

build: ## Typecheck and build the production app
	$(WEB) npm run typecheck
	$(WEB) npm run build

test: ## Run property, integration and end-to-end smoke tests
	$(WEB) npm run test:property
	$(WEB) npm run test:integration
	$(WEB) npm run test:e2e

test-property: ## Run fast-check property tests (no browser/DB, seconds)
	$(WEB) npm run test:property

test-integration: ## Smoke-test the HTTP APIs and MCP tools against wale_test
	$(WEB) npm run test:integration

test-ui: ## Open Playwright interactive test runner
	$(WEB) npm run test:e2e:ui

screenshots: ## Regenerate README demo screenshots using isolated wale_test data
	$(WEB) npm run screenshots

.PHONY: bench-cache
bench-cache: ## Inspect cache prefixes locally, or compare billed sessions with LIVE=1
	$(WEB) node --env-file-if-exists=.env scripts/bench-cache.mjs

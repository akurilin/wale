.DEFAULT_GOAL := help
.PHONY: help setup dev stop migrate build test test-ui

WEB := cd web && ./scripts/with-node.sh

help: ## Show available commands
	@awk 'BEGIN {FS = ":.*## "; printf "\nWale commands:\n\n"} /^[a-zA-Z_-]+:.*?## / {printf "  \033[36mmake %-10s\033[0m %s\n", $$1, $$2} END {printf "\n"}' $(MAKEFILE_LIST)

setup: ## Install dependencies, bootstrap .env, and run DB migrations
	@if [ ! -f web/.env ]; then cp web/.env.example web/.env && echo "Created web/.env — add your OPENROUTER_API_KEY and DATABASE_URL."; fi
	$(WEB) npm install
	$(WEB) npm run db:migrate

NO_OPEN ?=
OPEN ?=

dev: ## Start the Wale dev server and open browser (use NO_OPEN=1 or OPEN=0 to skip)
	NO_OPEN=$(NO_OPEN) OPEN=$(OPEN) $(WEB) npm run dev

stop: ## Stop the running local Wale dev server
	$(WEB) npm run stop

migrate: ## Run Postgres database migrations
	$(WEB) npm run db:migrate

build: ## Typecheck and build the production app
	$(WEB) npm run typecheck
	$(WEB) npm run build

test: ## Run Playwright end-to-end smoke tests
	$(WEB) npm run test:e2e

test-ui: ## Open Playwright interactive test runner
	$(WEB) npm run test:e2e:ui

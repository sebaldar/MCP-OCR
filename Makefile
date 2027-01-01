# Comandi del progetto. `make` senza argomenti mostra l'elenco.

SERVICE    := mcp-ocr-anagrafica
IMAGE      := mcp-ocr-anagrafica
TEST_IMAGE := $(IMAGE):test

.DEFAULT_GOAL := help
.PHONY: help install dev build lint typecheck test check test-docker audit \
        up down restart ps logs backup deploy rollback

help: ## Mostra questo elenco
	@grep -hE '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | \
		awk 'BEGIN {FS = ":.*## "} {printf "  make %-12s %s\n", $$1, $$2}'

# --- Sviluppo ---------------------------------------------------------------

install: ## Installa le dipendenze dal lockfile
	npm ci

dev: ## Avvio locale con watch
	npm run dev

build: ## Compila TypeScript in dist/
	npm run build

lint: ## ESLint
	npm run lint

typecheck: ## Controllo dei tipi
	npm run typecheck

test: ## Test unitari e di integrazione (nessun provider AI reale)
	npm run test

check: ## Gate completo: lint, typecheck e test in parallelo
	@$(MAKE) --no-print-directory -j3 -k --output-sync=target lint typecheck test

test-docker: ## Test nell'immagine reale (Node 20 e poppler: include i PDF)
	docker build -q -t $(TEST_IMAGE) .
	docker run --rm --tmpfs /tmp:exec -w /t \
		-v "$(CURDIR)/src:/t/src:ro" \
		-v "$(CURDIR)/tests:/t/tests:ro" \
		-v "$(CURDIR)/node_modules:/t/node_modules:ro" \
		-v "$(CURDIR)/package.json:/t/package.json:ro" \
		-v "$(CURDIR)/tsconfig.json:/t/tsconfig.json:ro" \
		$(TEST_IMAGE) npx vitest run --cache=false

audit: ## Vulnerabilità note nelle dipendenze di produzione
	npm audit --omit=dev

# --- Container (agiscono sul servizio in produzione su questo host) ---------

up: ## Costruisce e avvia il container, attende che sia healthy
	docker compose up -d --build --wait

down: ## Ferma e rimuove il container
	docker compose down

restart: ## Riavvia il container senza ricostruirlo
	docker compose restart

ps: ## Stato del container
	docker compose ps

logs: ## Segue i log (Ctrl+C per uscire)
	docker compose logs -f --tail=100

backup: ## Salva l'immagine in esecuzione come :previous
	docker tag "$$(docker inspect -f '{{.Image}}' $(SERVICE))" $(IMAGE):previous

deploy: ## check, backup e up, in quest'ordine
	@$(MAKE) --no-print-directory check
	@$(MAKE) --no-print-directory backup
	@$(MAKE) --no-print-directory up

rollback: ## Torna all'immagine :previous salvata da backup/deploy
	docker tag $(IMAGE):previous $(IMAGE):latest
	docker compose up -d --no-build --wait

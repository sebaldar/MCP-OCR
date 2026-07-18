# CLAUDE.md — mcp-ocr-anagrafica

## Cos'è questo progetto

Server MCP remoto (Streamable HTTP) che estrae dati anagrafici strutturati
da immagini e PDF tramite provider LLM Vision, destinati a un gestionale
fiscale. Stateless, containerizzato, esposto su internet dietro reverse proxy.

## Documento vincolante

La specifica completa è in:

    docs/SPEC.md

La specifica è VINCOLANTE. In caso di conflitto tra questo file e la
specifica, prevale la specifica. In caso di ambiguità: FERMATI e chiedi,
non decidere autonomamente su punti architetturali.

## Protocollo di esecuzione

- Si procede per macro-step secondo il PIANO DI ESECUZIONE in docs/SPEC.md.
- Al termine di ogni macro-step: fermati, riassumi cosa è stato fatto,
  elenca i file creati/modificati e ATTENDI conferma esplicita.
- Non anticipare step successivi, nemmeno parzialmente.
- Non "migliorare" la specifica di tua iniziativa: proponi, non implementare.

## Stack e vincoli non negoziabili

- TypeScript strict, nessun uso di `any` (nemmeno `as any` nei test:
  usare mock tipizzati).
- SDK MCP ufficiale: `@modelcontextprotocol/sdk`. Nessuna implementazione
  manuale del protocollo.
- Trasporto: SOLO Streamable HTTP stateless con `enableJsonResponse: true`.
  Vietati stdio e HTTP+SSE legacy.
- Validazione: SOLO Zod, SOLO `safeParse()`. Un `parse()` nudo è un errore
  da correggere, non uno stile alternativo.
- Config: tutte le variabili passano da `src/config/env.ts` validato
  all'avvio (fail-fast). Nessun `process.env.X` fuori da env.ts.
- DI esplicita via costruttore. Nessun singleton importato, nessun
  service locator.
- Il core (services, providers, schemas) non deve importare nulla dal
  layer HTTP. Verificalo prima di dichiarare completo uno step.

## Sicurezza (regole operative)

- Nessun documento persistito su disco: elaborazione solo in memoria.
- MAI loggare: API key, bearer token, base64, contenuto documenti,
  URL completi, dati anagrafici estratti. Loggabile: request-id,
  hash SHA-256, tool, esito, durata, retry count.
- Confronto token in tempo costante (`crypto.timingSafeEqual`).
- SSRF: le protezioni del loader URL (blocco IP privati, solo https,
  controllo redirect) sono requisiti testati, non best-effort.
- Gli errori restituiti al client non contengono stack trace, path
  interni o versioni.

## Test come criterio di accettazione

- Vitest. Uno step NON è completo se i suoi test non passano.
- Prima di dichiarare completo uno step eseguire sempre:

      npm run lint && npm run typecheck && npm run test

  e riportare l'output.
- I test di integrazione con provider AI reale sono opt-in via
  `RUN_LIVE_TESTS=1` e non fanno parte del gate standard.
- Mai indebolire un'asserzione per far passare un test: se un test
  fallisce, l'errore è nel codice o nel test, e va capito quale.

## Cosa NON fare

- Non aggiungere dipendenze non previste dalla specifica senza chiederlo
  prima (motivazione + alternativa vagliata).
- Non creare file fuori dalla struttura definita in docs/SPEC.md.
- Non implementare caching (solo predisposizione via hash).
- Non implementare OAuth 2.1 (solo interfaccia AuthStrategy).
- Non toccare docs/SPEC.md: è read-only. Le modifiche alla specifica
  le decide l'autore, non l'agente.
- Non generare fixture con dati personali reali: usare dati sintetici
  plausibili (P.IVA e CF con checksum validi ma fittizi).

## Comandi

    npm run dev        # avvio locale con watch
    npm run build      # compilazione TypeScript
    npm run lint       # ESLint
    npm run typecheck  # tsc --noEmit
    npm run test       # Vitest (unit + integration senza provider live)
    docker compose up -d --build

## Convenzioni

- Lingua del codice e dei commenti: inglese.
- Lingua di README e docs: italiano.
- Commit: conventional commits (feat/fix/test/docs/chore), un commit
  per macro-step completato e confermato.

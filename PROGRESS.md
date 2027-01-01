# Stato dei lavori

Ultimo aggiornamento: 2027-01-01. Da aggiornare a ogni commit o deploy
rilevante. Il dettaglio delle modifiche è in `git log`.

## Situazione

| Dove                                     | Versione                                    |
| ---------------------------------------- | ------------------------------------------- |
| Produzione                               | `a8636b7`                                   |
| GitHub, branch `feat/ionos-ocr-provider` | ultimo commit del branch                    |
| `master`                                 | `1d944e9`, non include il lavoro del branch |

## Fatto

- [x] Motore di estrazione, `extract_demographics`, server MCP e Docker
- [x] `extract_invoice`, con XML FatturaPA e `.p7m`
- [x] Documenti in più parti (fronte/retro)
- [x] Provider IONOS e scelta del provider per richiesta
- [x] Download da URL su Node 20 (`241b206`)
- [x] Merge delle fatture su più pagine e dei riepiloghi IVA (`241b206`)
- [x] Autenticazione e rate limit prima del body (`e76b274`)
- [x] Dipendenze di produzione: da 12 vulnerabilità a 1 (`a8636b7`)
- [x] Retry Anthropic non più moltiplicati (`a38c9a5`, **non ancora in
      produzione**)
- [x] Rispetto di `Retry-After` (**non ancora in produzione**)
- [x] Timeout complessivo dell'estrazione, PDF compresi (**non ancora in
      produzione**)
- [x] CI su GitHub Actions
- [x] Makefile, `ARCHITECTURE.md`, `PROGRESS.md`, `AGENTS.md`

## Da fare

In ordine di priorità:

- [ ] Prova reale di `extract_invoice` da un client MCP: fattura fittizia di
      più pagine, passata tramite URL
- [ ] Unione del branch a `master`
- [ ] `zod` 4, che chiude l'ultima vulnerabilità di produzione
- [ ] Messaggi d'errore dei PDF corrotti senza dettagli interni
- [ ] README, sezione GDPR: citare IONOS oltre ad Anthropic
- [ ] Vitest 5 e `typescript-eslint` ≥ 8.73 (solo sviluppo; il secondo
      segnala 29 errori nei test attuali)
- [ ] Formattazione Prettier dei file che non la rispettano

## Non coperto dai test standard

- Estrazione con i provider AI reali: il test Anthropic si attiva solo con
  `RUN_LIVE_TESTS=1`, per IONOS non esiste un test equivalente.

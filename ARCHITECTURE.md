# Architettura

Decisioni, invarianti e limiti del sistema. Per diagrammi, flusso di una
richiesta, configurazione e deployment vedi il [README](README.md). La fonte
vincolante resta [`docs/SPEC.md`](docs/SPEC.md).

## In breve

Un motore generico, `ExtractionService.extractStructuredData()`, riceve
documento, prompt e schema Zod e restituisce un oggetto validato. I tool MCP
sono configurazioni di questo motore: `extract_demographics` ed
`extract_invoice`.

Il MIME type reale del documento decide la strada:

| Documento                 | Strategia                  | Come si ottengono i campi                            |
| ------------------------- | -------------------------- | ---------------------------------------------------- |
| Immagine/PDF, `anthropic` | `VisionExtractionStrategy` | Il modello restituisce JSON                          |
| Immagine/PDF, `ionos`     | `VisionExtractionStrategy` | Il modello trascrive, `text.parser.ts` cerca i campi |
| XML/`.p7m`                | `ParserExtractionStrategy` | Lettura deterministica, nessuna chiamata AI          |

## Dipendenze tra layer

```
mcp (HTTP, auth, tool) ──> services ──> document, providers ──> schemas, utils
        │
        └──> config, normalizers, validators
```

- Il core (`services`, `providers`, `document`, `schemas`) non importa nulla
  da `mcp` né da Express.
- `src/mcp/server.ts` è l'unica composition root: crea tutte le istanze e le
  passa via costruttore.
- Solo `src/config/env.ts` legge `process.env`.

## Invarianti

Da preservare in ogni modifica:

1. **Header prima del body.** Su `/mcp` l'ordine è: rate limit per IP,
   autenticazione, rate limit per token, lettura del body. Chi non ha un
   token non può far caricare dati in memoria.
2. **Nessun documento su disco.** L'unica scrittura è quella di `pdftoppm` in
   `/tmp`, che in produzione deve essere tmpfs.
3. **IP controllato = IP usato.** Il loader URL risolve il DNS, rifiuta gli
   indirizzi non pubblici e si connette proprio all'indirizzo verificato, a
   ogni redirect.
4. **Un solo livello di retry.** Decide `VisionExtractionStrategy` tramite
   `retryWithBackoff`. I retry interni degli SDK vanno disattivati,
   altrimenti si moltiplicano.
5. **I validator non scartano.** Un valore che fallisce il checksum resta nel
   risultato, con un avviso in `warnings`.
6. **Mai inventare.** Un campo non riconosciuto è `null`.
7. **Errori stabili.** Il client riceve solo `code` e `message` delle classi
   di errore note; tutto il resto diventa `internal_error`
   (`src/mcp/tools/base.tool.ts`).

## Decisioni

### Merge delle pagine

Ogni pagina viene estratta da sola, poi:

1. `postProcess` normalizza e valida ogni pagina;
2. `reconcilePages` applica le regole che confrontano più pagine;
3. `MergeService` unisce: per i campi singoli vince la confidence più alta,
   **le liste vengono accodate** in ordine di pagina.

Accodando, gli indici in `confidence_fields` e `warnings` vengono spostati
sulla lista finale. Non c'è deduplica: due righe uguali possono essere
legittime.

Per le fatture, `reconcilePages` scarta i riepiloghi IVA calcolati dalle righe
quando un'altra pagina riporta quello stampato, che le include già.

### Retry e `Retry-After`

`MAX_RETRIES` conta i retry **dopo** la prima chiamata: con 3 si arriva a 4
chiamate per pagina. Si ritentano timeout, 429, errori 5xx e connessioni
interrotte. L'attesa chiesta dal provider viene rispettata fino a 20 secondi
totali per pagina; oltre, l'errore torna subito al client.

### Timeout

`REQUEST_TIMEOUT_MS` limita una singola chiamata, `EXTRACTION_TIMEOUT_MS`
l'intera estrazione. Alla scadenza `ExtractionService` risponde subito con
`extraction_timeout` e annulla un `AbortSignal` passato a ogni passo: download,
processi poppler, chiamate al provider e attese tra i retry. Un nuovo passo
lento deve accettare quel segnale. Il limite sta sotto i 70 secondi di nginx,
così il client riceve un errore chiaro e non si pagano chiamate inutili.

### Provider per richiesta

Un provider è disponibile se nell'ambiente ci sono tutte le sue credenziali.
`OCR_PROVIDER` indica solo il default. `outputFormat` (`json` o `text`) dice
alla strategia come leggere la risposta.

### Versione di `@hono/node-server`

È una dipendenza dell'SDK MCP, bloccata alla 2.1.x con un `override` in
`package.json`: la 2.2.0 richiede Node 22 e l'immagine usa Node 20. Il blocco
si può togliere quando si aggiorna l'immagine base.

## Estendere il sistema

| Cosa           | Dove intervenire                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------------------- |
| Nuovo tool     | Prompt, schema Zod e un file in `src/mcp/tools/`, poi la registrazione in `server.ts`                |
| Nuovo provider | Una classe `VisionProvider`, il nome in `ocrProviderSchema`, le credenziali in `env.ts`, `server.ts` |
| Nuovo formato  | Un mapper passato come `parseStructuredDocument`                                                     |
| Nuova auth     | Una classe `AuthStrategy`                                                                            |

## Limiti noti

- Un documento che richiede più di `EXTRACTION_TIMEOUT_MS` fallisce per
  intero: le pagine già lette non vengono restituite.
- Se il client si disconnette, l'estrazione prosegue fino alla fine o alla
  scadenza.
- `numero_linea` riparte da 1 a ogni pagina con `ionos`: non è una chiave.
- La firma dei `.p7m` non viene verificata, per scelta.
- I dettagli di `pdfinfo` e `pdftoppm` compaiono nel messaggio d'errore di un
  PDF corrotto.

Lo stato dei lavori è in [PROGRESS.md](PROGRESS.md).

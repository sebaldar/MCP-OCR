# Istruzioni per gli agenti

Le regole del progetto sono in [`CLAUDE.md`](CLAUDE.md) e valgono per
qualunque agente, non solo Claude. Questo file non le ripete: indica da dove
partire e gli errori già commessi.

## Da leggere prima di modificare

1. [`docs/SPEC.md`](docs/SPEC.md): vincolante e in sola lettura.
2. [`CLAUDE.md`](CLAUDE.md): vincoli, sicurezza, test, convenzioni.
3. [`ARCHITECTURE.md`](ARCHITECTURE.md): invarianti e decisioni.
4. [`PROGRESS.md`](PROGRESS.md): cosa è fatto, in corso e da fare.

## Comandi

`make` mostra l'elenco completo.

- `make check`: obbligatorio prima di dichiarare finito un lavoro.
- `make test-docker`: da usare quando cambiano dipendenze, Dockerfile, PDF o
  rete. L'host può avere un'altra versione di Node e non avere poppler.

**Solo su richiesta esplicita dell'autore**: `make up`, `down`, `restart`,
`deploy` e `rollback`. Questo host è la produzione.

I divieti in `.claude/settings.json` valgono anche se l'operazione è
possibile per altre vie: non si aggirano passando da `make`, Node o altri
strumenti. Se serve un comando vietato, lo lancia l'autore.

## Errori da non ripetere

- **Mock che nascondono il guasto.** Il download da URL non funzionava in
  produzione, ma i test passavano perché simulavano `https`. Per rete,
  processi e SDK serve anche una prova reale.
- **Test scritto dopo.** Per un bug, prima un test che fallisce sul codice
  attuale, poi la correzione.
- **Versione di Node.** Un aggiornamento può richiedere un Node più recente
  di quello dell'immagine: controllare `engines`.
- **Retry doppi.** Gli SDK ritentano da soli: verificare le chiamate reali.

## A fine lavoro

- Aggiornare `PROGRESS.md`, e `ARCHITECTURE.md` se cambia una decisione.
- Dire cosa non è stato verificato.
- Commit, push e deploy solo se richiesti.

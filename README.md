# Gym Tracker

Web app installabile (PWA) per segnare gli allenamenti in palestra dal telefono, usando come database il foglio Google **Scheda allenamento 2.0**.

- Il foglio resta la fonte di verità: programmi, esercizi, serie e sessioni vivono lì e restano leggibili e modificabili a mano.
- L'app legge e scrive tramite un piccolo backend Apps Script legato al foglio.
- Funziona anche offline: le serie vanno in coda e partono appena torna la rete.

Stato: **fase 5**: Allenamento (con riepilogo finale e calcolo dei dischi), Storico con grafici, correzione delle serie e Progressi (serie a settimana per muscolo, bilancio del bimestre), Database (esercizi e programmi), Impostazioni, backup settimanale del foglio, condensazione mensile dei dati vecchi e scheda Giorni per Turboanalisi.

## Come è fatto

```
Telefono (PWA su GitHub Pages)  ──fetch──▶  Apps Script (web app)  ──▶  Google Sheet
index.html, app.js, sw.js                    apps-script/Code.gs          Scheda allenamento 2.0
```

| Scheda del foglio | Contenuto |
|---|---|
| Dashboard | Programma attivo, ultimo allenamento, ultima volta di ogni giorno e, per ogni esercizio del programma attivo, ultimo carico × rip e record. Solo formule |
| Programma | Una riga per esercizio: programma (A, B…), giorno, ordine, esercizio, serie, drop set, range di ripetizioni, recupero, note, monolaterale |
| Esercizi | Database degli esercizi: gruppo, **secondari** (colonna L: codici dei gruppi lavorati in parte, per esempio *Tr, FD*; contano mezza serie nei Progressi), attrezzo, **passo** dei pulsanti − / + (vuoto = quello dell'attrezzo), **Lateralità** (colonna F *Mono/bi*: *sì* = svincolata, si fa sia a due lati sia a uno e ha il selettore Bilaterale | Monolaterale; vuota = vincolata, conta solo il bilaterale), note, **Volume ×2** (colonna M: *sì* / *no* / vuota = di base, cioè doppio con i manubri; conta solo per la lateralità vincolata). Le colonne C, H:K (gruppo muscolare, ultima volta, record) e N (*Fattore volume*, 2 o 1) sono formule |
| Log | Una riga per serie: data, ora, sessione, giorno, esercizio, n° serie, carico, ripetizioni, tipo (normale / drop / riscaldamento), cedimento, note, ID, ordine, monolaterale, **peso corporeo** (O: solo negli esercizi a corpo libero, il peso del giorno). e1RM e volume (P:Q) sono calcolati sul peso sollevato (carico + peso corporeo); il volume è × 2 per le serie monolaterali e per gli esercizi con *Fattore volume* 2 |
| Sessioni | Una riga per allenamento: ID, data, programma, giorno, inizio, fine, note |
| Archivio | Le serie dei mesi condensati, con le stesse colonne del Log (e1RM e Volume restano formule) |
| Mesi | Per ogni mese condensato (dal più recente) ed esercizio: sessioni, serie allenanti, miglior serie, record di 1RM stimato e volume. La riscrive lo script |
| Giorni | Una riga per giorno di allenamento: allenamenti, serie allenanti, volume (kg) e minuti. La scrive lo script, la legge Turboanalisi (vedi sotto). Non va modificata a mano |
| Impostazioni | Programma attivo e recupero predefinito (celle gialle), ID o link del foglio **Turboanalisi** (B4, da cui si legge il peso corporeo), elenco programmi e giorni, codici dei gruppi muscolari, passo predefinito e peso del bilanciere per attrezzo (L:N, colonna N *Bilanciere (kg)*), serie minime e massime a settimana per gruppo (P:S) |
| Valori di partenza | Stesse colonne del Log: i carichi importati dalla scheda originale. Precompilano la prima volta di ogni esercizio (sulla card: *Partenza …*) ma non sono storico: niente sessioni, record né grafici. Lo storico parte dal 30/11/2026 |

## Pubblicazione dell'app

Repo → **Settings → Pages** → *Source*: **Deploy from a branch**, branch `main`, cartella `/ (root)` → Save. Dopo un minuto l'app è su `https://dukko90.github.io/gym-app/`.

## Sul telefono

1. Apri l'indirizzo con Chrome.
2. Nella schermata **Impostazioni** incolla URL dello script e token → **Salva e prova**. Da lì in poi il riquadro resta nascosto: per cambiarli, **✎ Modifica collegamento** in fondo alle Impostazioni.
3. Menu del browser → **Aggiungi a schermata Home** / "Installa app".

## Uso

- In cima c'è il **programma attivo**: resta caricato finché non lo cambi (toccandolo, o da Impostazioni). Sotto, i giorni del programma con l'ultima volta che li hai fatti: scegli tu quello di oggi, non c'è nessuna rotazione automatica.
- Ogni esercizio è una card con le serie previste **già compilate con l'ultima volta nello stesso programma** (i due bimestri possono avere range diversi, per esempio 5-7 e 8-10; se in questo programma non l'hai mai fatto, l'ultima volta in assoluto e sulla card c'è scritto di quale programma), su sfondo rigato finché non le fai. Le serie dopo una che hai cambiato di carico ripartono dal carico nuovo.
- **− / +** cambiano carico (passo dell'esercizio, o quello del suo attrezzo: 2,5 kg bilanciere, 2 kg manubri…) e ripetizioni senza aprire la tastiera; toccando il numero lo scrivi a mano (il valore si seleziona, così lo sostituisci).
- **✓** registra la serie così com'è e fa partire il **recupero** in alto (quello dell'esercizio nella scheda Programma, altrimenti quello predefinito), con vibrazione alla fine. Toccando il timer: − / + 15 s o ferma. Un altro ✓ su una serie fatta la toglie (con Annulla).
- Toccando il **numero della serie** (o tenendo premuta la riga) scegli normale / drop set / riscaldamento, segni il **cedimento** (pallino rosso) e aggiungi una nota.
- Sotto il nome: le serie dell'ultima volta (o *Partenza* se dal 30/11/2026 non l'hai ancora fatto) (`*` = cedimento) e, se le hai chiuse tutte al massimo del range, il suggerimento **prova … kg** (solo se l'ultima volta era nello stesso programma).
- Sotto ogni serie da fare c'è il **record a quelle ripetizioni**: il carico più alto che hai sollevato per almeno tante rip (85 × 7 vale anche come record a 5 e a 6). Se il carico scelto lo supera diventa *nuovo record a N rip*, in verde; una serie fatta lo segna con ★.
- **✎ cambia** sostituisce un esercizio solo per oggi; **+ Esercizio per oggi** ne aggiunge uno; **+ Serie** aggiunge una riga. Il programma nel foglio non cambia. Da qui puoi anche creare un esercizio nuovo: finisce nella scheda Esercizi.
- Sotto il nome compaiono anche le **note dell'esercizio** (Database → Esercizi, per esempio la regolazione della macchina) e poi quelle della riga del programma.
- Per gli esercizi col **bilanciere** (attrezzo *Bilanciere* o *Bilanciere EZ*) in fondo alla card c'è **Dischi per lato** della prossima serie da fare; si aggiorna mentre cambi il carico. Toccandolo vedi i dischi disegnati, cambi il peso del bilanciere di quell'esercizio (0 se segni solo i dischi; la base per attrezzo si cambia in Impostazioni → **Attrezzi**) e scegli i dischi che ci sono in palestra. Queste scelte restano sul telefono.
- **Termina allenamento** salva l'ora di fine e apre il **riepilogo**: durata, serie, volume e record battuti (1RM stimato, carico massimo oltre il record di sempre o record a un numero di ripetizioni), con le frecce rispetto all'ultima volta dello stesso giorno, e per ogni esercizio l'1RM stimato di oggi contro quello dell'ultima volta. Un allenamento lasciato aperto si chiude da solo il giorno dopo, se da 4 ore non registri serie (uno a cavallo della mezzanotte non si interrompe).
- **Volume** = peso sollevato × ripetizioni, senza riscaldamento, e conta **doppio** quando lavorano entrambi i lati uno alla volta o con due attrezzi: le serie **monolaterali**, gli esercizi con i **manubri** (di base) e gli esercizi a lateralità vincolata con **Volume ×2** acceso nella scheda dell'esercizio (per esempio Kroc Row, Kneeling SA Pulldown). Lo stesso interruttore spento toglie il raddoppio a un esercizio con i manubri fatto con un manubrio solo. Vale per riepilogo, dettaglio e storico, anche per gli allenamenti già fatti.
- Nella scheda **Database**, sezione **Esercizi**: cerca per nome, filtra per gruppo muscolare, tocca un esercizio per cambiare nome, gruppo, muscoli secondari, attrezzo, passo, lateralità, volume doppio e note, e per vedere ultima volta e record di sempre (con lateralità svincolata, della variante scelta nel selettore; vincolata, del bilaterale). Rinominandolo, il nome cambia anche nei programmi e nelle serie già registrate. Un esercizio si elimina solo se non è in nessun programma.
- Sezione **Programmi**: ogni programma con i suoi giorni. Toccando un giorno vedi i suoi esercizi: tocca un esercizio per serie, drop set, range, recupero, note, per sostituirlo, spostarlo in un altro giorno o toglierlo; tienilo premuto e trascinalo per cambiare l'ordine. **✎ modifica** cambia descrizione, rende attivo o elimina il programma (non quello attivo); **+ Programma** ne crea uno nuovo, vuoto o copiato da un altro.
- **Bilaterale | Monolaterale** c'è solo per gli esercizi con lateralità *svincolata* e vale per la riga del programma: lo stesso esercizio può essere a un braccio/gamba in un giorno e a due in un altro (si cambia solo nell'editor della riga del programma; sulla card dell'allenamento si vede ma non si tocca). Aggiunto a un giorno o per oggi parte dalla variante che hai fatto l'ultima volta. Le serie lo ricordano (Log, colonna N), così ultima volta, suggerimento di carico e storico non mescolano le due varianti.
- Scheda **Storico**, sezione **Allenamenti**: tocca un allenamento per vederne le serie divise per esercizio. Tocca una serie per correggere carico, ripetizioni, tipo, cedimento e note, o per eliminarla (con Annulla). In fondo, **Elimina allenamento** cancella la sessione e tutte le sue serie dal foglio. L'allenamento in corso si modifica solo dalla schermata Allenamento.
- **Storico di un esercizio** (da *Storico* nel dettaglio, dalla sezione **Esercizi**, o toccando il nome di un esercizio durante l'allenamento): record di 1RM stimato e carico massimo, grafico dell'1RM stimato per allenamento (tocca il grafico per i valori), **record per ripetizioni** (per ogni numero di rip che hai fatto il carico più alto per almeno tante rip) ed elenco delle sessioni. Se l'hai fatto sia a due sia a un braccio/gamba, il selettore Bilaterale | Monolaterale mostra le due varianti separate. 1RM stimato = carico × (1 + ripetizioni / 30), senza le serie di riscaldamento.
- Scheda **Storico**, sezione **Progressi**:
  - **Serie a settimana per muscolo**: per ogni gruppo muscolare le serie della settimana (lunedì–domenica; normali e drop set, senza riscaldamento). Ogni serie conta 1 per il gruppo principale dell'esercizio (parte piena della barra) e ½ per ognuno dei suoi **muscoli secondari** (parte chiara). La fascia verde è quella del gruppo (Impostazioni P:S del foglio, si cambia anche da **✎ fasce**), la lineetta è la media delle 4 settimane prima. Con ‹ › cambi settimana. I gruppi sono quelli attuali dell'esercizio nella scheda Esercizi.
  - **Bilancio del bimestre**: gli allenamenti di fila con lo stesso programma formano un blocco. Per ogni esercizio del blocco, la serie migliore (1RM stimato) del primo e dell'ultimo allenamento, divisi per giorno, con la media dei progressi. Quando cambi programma attivo, l'avviso propone **Bilancio di …** di quello appena chiuso. Legge le ultime 26 settimane.
- **Esercizi a corpo libero** (attrezzo *Corpo libero*, per esempio trazioni e dips): nella card la colonna si chiama *In più* e ci segni solo il peso aggiunto (0 = solo il corpo; negativo se usi un'assistenza). Il peso sollevato è l'ultima pesata dell'app della salute (scheda *Misure* del foglio Turboanalisi) più il carico in più, e si vede in fondo alla card. Ogni serie tiene il peso corporeo del giorno in cui l'hai fatta (Log, colonna O), così 1RM stimato, volume, record e storico restano giusti quando il peso cambia. Se un esercizio diventa a corpo libero (o smette di esserlo) le sue serie già registrate prendono il peso della pesata di quel giorno (o lo perdono). Il peso attuale è in Impostazioni → **Peso corporeo**.
- **Attrezzi** (in Impostazioni): per ogni attrezzo il **passo** dei tasti − / + (vale per gli esercizi senza passo proprio) e il **peso del bilanciere** usato dal calcolo dei dischi (vuoto = niente dischi). Si salvano nel foglio, Impostazioni M e N.
- **Backup**: ogni lunedì notte lo script copia il foglio nella cartella *Backup Scheda allenamento*, accanto al foglio, e tiene le ultime 8 copie (le più vecchie vanno nel cestino di Drive). Una copia rinominata a mano (es. aggiungendo "tienila") non viene mai cestinata. In Impostazioni vedi l'ultimo backup e puoi farne uno subito.
- Il pallino in alto a destra: verde = sincronizzato, arancio = modifiche in coda, rosso = offline. Senza rete le serie restano sul telefono e partono da sole appena torna; una serie non ancora arrivata al foglio ha un puntino arancio accanto al numero.
- Gli aggiornamenti dell'app arrivano da soli alla prima apertura con la rete; la versione è in fondo alle Impostazioni.

## Installazione del backend (una volta sola)

1. Apri il foglio **Scheda allenamento 2.0** → menu **Estensioni → Apps Script**.
2. Sostituisci tutto il contenuto di `Codice.gs` con quello di [`apps-script/Code.gs`](apps-script/Code.gs) e aggiungi un secondo file `Comune.gs` con il contenuto di [`apps-script/Comune.gs`](apps-script/Comune.gs), il codice comune alle tre app (deve esserci una sola copia di ciascuno nel progetto).
3. Nelle **Impostazioni progetto** (icona ingranaggio) imposta il fuso orario *Europe/Rome*, oppure spunta "Mostra file manifest appsscript.json" e incolla [`apps-script/appsscript.json`](apps-script/appsscript.json).
4. Torna all'editor, scegli la funzione **`setup`** in alto e premi **Esegui**. Autorizza l'accesso al foglio. Nel log compare `TOKEN: ...`: copialo e tienilo per l'app.
5. Nel foglio, scheda Impostazioni, cella **B4**: incolla il link (o l'ID) del foglio **Turboanalisi** dell'app della salute, da cui si legge il peso corporeo.
6. Scegli la funzione **`inizializza`** e premi **Esegui**: chiede il permesso di usare Drive (per le copie) e i trigger, crea la scheda **Giorni** e installa il backup del lunedì notte e la manutenzione di ogni mattina (condensazione e Giorni). Rieseguirla non crea doppioni.
7. Esegui **`test`**: la prima volta chiede il permesso di leggere gli altri fogli (per Turboanalisi); il log mostra programma attivo, numero di esercizi, giorni e peso corporeo.
8. **Esegui il deployment → Nuovo deployment** → tipo **Applicazione web**:
   - Esegui come: **Me**
   - Chi ha accesso: **Chiunque**
9. Copia l'**URL dell'applicazione web** (finisce con `/exec`).

"Chiunque" serve perché il telefono possa chiamare lo script senza login Google; senza il token però lo script risponde solo con un errore.

## Aggiornare il backend

Lo pubblica Claude con `clasp` (carica `Code.gs` e `Comune.gs` e aggiorna il deployment esistente: l'URL resta lo stesso). A mano: incolla i due file, poi **Esegui il deployment → Gestisci deployment → modifica (matita) → Versione: Nuova versione → Esegui il deployment**.

## Condensazione mensile

- Ogni mattina tra le 4 e le 5 il trigger `manutenzione` controlla se c'è un mese da chiudere: dal **15** di ogni mese le serie del mese precedente passano dal **Log** all'**Archivio** (stesse colonne) e la scheda **Mesi** si riscrive con un riepilogo per mese ed esercizio. Il Log resta così corto (al massimo un mese e mezzo).
- Non cambia nulla di quello che vedi: storico, record, ultime volte, Progressi, le formule di Esercizi e la scheda Giorni leggono anche l'Archivio. Le sessioni restano tutte in Sessioni. Una serie archiviata si corregge o si elimina dallo Storico come le altre (Mesi si ricalcola).
- È ripetibile senza doppioni: se si interrompe a metà, il giro dopo riconosce le serie già archiviate dall'ID.
- Dall'editor: **`anteprimaCondensazione`** mostra nel log cosa verrebbe spostato senza toccare il foglio; **`manutenzione`** la esegue subito.

## File comuni alle tre app

Nutrition Panel, Gym Tracker e Turboanalisi condividono alcuni file, **identici nei tre repository** (che stanno uno accanto all'altro, in `~/Projects`):

| File | Cosa contiene |
|---|---|
| `comune.js` | Interfaccia: avvisi (toast), rotella dei pulsanti, pannello dal basso trascinabile, tastiera, date, salvataggio locale |
| `apps-script/Comune.gs` | Backend: token, richieste POST, lock, lettura dei valori, backup settimanale, scheda Giorni |
| `tests/fake-sheets.js`, `tests/e2e-base.cjs` | Fogli Google simulati e base delle prove nel browser |
| `strumenti/comune.sh`, `strumenti/togli-funzioni.py` | Controllo delle copie e strumento di pulizia |

Si cambiano in un repository e si ricopiano negli altri con `strumenti/comune.sh copia`; `strumenti/comune.sh` da solo controlla che siano uguali. Le funzioni che dipendono dall'app restano nel suo `app.js` / `Code.gs`.

## Scheda Giorni (il collegamento con Turboanalisi)

- Lo script tiene aggiornata la scheda **Giorni**: a ogni serie registrata, corretta o eliminata e a ogni fine allenamento ricalcola quel giorno; ogni mattina la ricostruisce per intero (così prende anche le modifiche fatte a mano nel Log). Se cambi attrezzo, lateralità o *Volume ×2* di un esercizio, la ricostruisce subito.
- Le regole della palestra restano qui: serie allenanti senza riscaldamento, volume come la colonna Volume (peso corporeo a corpo libero, doppio con manubri e monolaterali), minuti da Inizio a Fine (senza fine, fino all'ultima serie). Il giorno è quello in cui inizia l'allenamento e, come nelle altre app, **cambia alle 5 del mattino**: lo decide l'app quando inizi (all'una di notte è ancora il giorno prima) e lo script lo usa così com'è.
- Turboanalisi legge solo Giorni, cercando le colonne per nome: i nomi delle colonne non vanno cambiati.

## Test

- `node tests/backend.test.js`: lo script su fogli simulati (serie, sessioni, scheda Giorni, condensazione, trigger).
- `node tests/e2e.cjs [cartella-screenshot]`: l'app in Chromium collegata al vero Code.gs su fogli simulati, con la coda offline; con la cartella salva gli screenshot in tema chiaro e scuro.
- La prova dell'integrazione con Nutrition e Turboanalisi sta nel repository health-app (`tests/integrazione.test.js`).
- Playwright è installato una volta sola in `~/.local/lib/node_modules` (`NODE_PATH` in `~/.bashrc`); il browser è Brave se c'è, oppure quello in `CHROME`.

Ad ogni rilascio incrementa `APP_VERSION` in `app.js` e `VERSION` in `sw.js`.

## Cosa sa fare lo script

Tutte le richieste sono POST con corpo JSON (`Content-Type: text/plain`, così il browser non fa la richiesta preliminare CORS) e contengono `token` e `action`. La risposta ha sempre `ok`; in caso di errore `error` e `retry` (true = errore passeggero, l'app tiene l'operazione in coda e riprova).

| Azione | Parametri | Cosa fa |
|---|---|---|
| `ping` | | Verifica URL e token |
| `bootstrap` | | Impostazioni (con l'ultimo backup), programmi, giorni, gruppi, attrezzi, esercizi, programma completo, **le serie dell'ultima volta per ogni esercizio** (cercate anche nell'Archivio, con il programma della sessione) e anche **per programma** (`ultimeProg`), i **record di sempre** di ogni esercizio (1RM stimato, carico massimo e carico più alto per ogni numero di ripetizioni, bilaterale e monolaterale separati), ultima data di ogni giorno per programma, ultime 5 sessioni, **peso corporeo** (`{ kg, data }` dell'ultima pesata in Turboanalisi, o `{ errore }`) |
| `addSets` | `sets: [{ id, sessione, data, ora, giorno, programma, esercizio, n, carico, rip, tipo, cedimento, note, ordine, mono, pc }]` | Registra le serie (`pc` = peso corporeo, solo per gli esercizi a corpo libero; se manca usa l'ultima pesata). Idempotente sull'`id` (un ritentativo non crea doppioni); crea la sessione in Sessioni se manca |
| `updateSet` | `id` + campi da cambiare | Modifica una serie, anche archiviata |
| `deleteSet` | `id` | Elimina una serie (`false` se non c'era più) |
| `saveSession` | `session: { id, data, programma, giorno, inizio, fine, note }` | Crea o aggiorna una sessione (solo i campi mandati); se cambi data o giorno si aggiornano anche le sue serie |
| `deleteSession` | `id` | Elimina la sessione e tutte le sue serie |
| `session` | `id` | Una sessione con le sue serie |
| `sessions` | `limit`, `offset` | Elenco delle sessioni dalla più recente, con serie, esercizi e volume |
| `history` | `esercizio`, `limit`, `mono?` | Le sessioni di un esercizio, dalla più recente, con le loro serie (record e 1RM stimato li calcola l'app). Con `mono` solo le serie a un braccio/gamba (`true`) o a due (`false`) |
| `stats` | `dal?` (yyyy-MM-dd, di default 26 settimane fa) | Tutte le serie (compatte: id, data, sessione, esercizio, carico, rip, tipo, mono, peso corporeo) e le sessioni da quella data, da Log e Archivio: servono ai Progressi |
| `backup` | | Copia subito il foglio nella cartella dei backup (vedi `inizializza`) |
| `saveExercise` | `vecchioNome?`, `esercizio: { nome, gruppo, attrezzo, passo, monoBi, note, secondari, nuovo }` | Crea o modifica un esercizio. Rinominandolo, il nome cambia anche in Programma, Log e Archivio |
| `deleteExercise` | `nome` | Elimina un esercizio dal database (rifiuta se è ancora in un programma; le serie registrate restano) |
| `saveProgram` | `programma`, `giorni: { 'Pull 1': [{ esercizio, serie, drop, ripMin, ripMax, recupero, note, mono }] }`, `descrizione?` | Sostituisce gli esercizi dei giorni indicati, nell'ordine della lista: copre aggiunte, modifiche, eliminazioni, riordino e spostamenti tra giorni. Un programma o un esercizio nuovo viene aggiunto da solo. Con la sola `descrizione` cambia la descrizione |
| `deleteProgram` | `programma` | Elimina un programma e i suoi esercizi (rifiuta quello attivo) |
| `setSettings` | `programmaAttivo?`, `recupero?`, `volumi?: { codice: { min, max } }`, `attrezzi?: [{ nome, passo, barra }]` | Cambia programma attivo e recupero predefinito (Impostazioni B2, B3), le fasce di serie a settimana (P:S) e passo e bilanciere degli attrezzi (M, N) |

Lo script scrive solo le colonne di dati: le colonne calcolate (Esercizi C e H:K, Log O:P, Dashboard) restano formule. Le formule di Esercizi, Log e Archivio stanno nella riga di intestazione, così eliminare o riordinare le righe dei dati non le cancella. Quando una scheda si allunga, bande e formati si allargano con lei.

## Sicurezza

- Il token sta solo nelle proprietà dello script e nel telefono, mai nel repo. Per cambiarlo esegui `resetToken()` e aggiorna il token nell'app.
- Il token viaggia nel corpo della richiesta e non compare mai in un indirizzo: lo script rifiuta le richieste GET.
- Lo script scrive i testi in modo che il foglio non li scambi mai per formule; un nome di esercizio non può cominciare con `=`, `+` o `@`.
- Il repo è pubblico ma contiene solo codice: nessun dato del foglio.

## Sviluppo

Nessuna build: sono file statici. Per provarla in locale `python3 -m http.server` nella cartella del repo. A ogni rilascio si incrementano `APP_VERSION` in `app.js` e `VERSION` in `sw.js`.

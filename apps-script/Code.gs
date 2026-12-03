/**
 * Gym Tracker - backend Apps Script.
 *
 * Va incollato nell'editor Apps Script del foglio "Scheda allenamento 2.0"
 * (Estensioni > Apps Script) e pubblicato come applicazione web.
 * Tutte le richieste devono contenere il token salvato nelle proprietà
 * dello script (vedi setup()).
 *
 * Il foglio resta la fonte di verità. Lo script scrive solo le colonne di dati:
 * le colonne calcolate (Esercizi C e H:K, Log/Archivio P:Q, Dashboard) restano formule.
 */

const SH = {
  PROGRAMMA: 'Programma',
  ESERCIZI: 'Esercizi',
  LOG: 'Log',
  SESSIONI: 'Sessioni',
  ARCHIVIO: 'Archivio', // le righe del Log dei mesi condensati (fase 5), stesse colonne
  // I carichi con cui riparti: precompilano la prima volta di ogni esercizio, ma non sono storico
  // (niente sessioni, record, grafici). Stesse colonne del Log; può non esistere.
  PARTENZA: 'Valori di partenza',
  IMPOSTAZIONI: 'Impostazioni',
};
// Fuso orario: quello del foglio. Le ore (Inizio, Fine, Ora) sono date del 1899 e vanno lette
// con lo stesso fuso con cui il foglio le ha scritte, altrimenti si spostano di qualche minuto.
let TZ_ = null;
function tz_() {
  if (!TZ_) TZ_ = ss_().getSpreadsheetTimeZone() || 'Europe/Rome';
  return TZ_;
}

// Log e Archivio: A Data, B Ora, C Sessione, D Giorno, E Esercizio, F Serie n°, G Carico (kg), H Rip,
// I Tipo, J Cedimento, K Note, L ID, M Ordine, N Monolaterale, O Peso corporeo (kg).
// P (e1RM) e Q (Volume) sono ARRAYFORMULA: non si scrivono.
// Esercizi a corpo libero (attrezzo "Corpo libero"): G è il peso in più, O il peso corporeo di quel giorno;
// il peso sollevato è G + O e vale per e1RM, volume e record.
// Volume = (G + O) × H × 2 se N = sì, altrimenti × Esercizi!N (Fattore volume): vedi volumeDoppio_.
const L = { DATA: 0, ORA: 1, SESS: 2, GIORNO: 3, ES: 4, N: 5, CARICO: 6, RIP: 7, TIPO: 8, CED: 9, NOTE: 10, ID: 11, ORD: 12, MONO: 13, PC: 14 };
const TIPI = ['normale', 'drop', 'riscaldamento'];

// Programma: A Programma, B Giorno, C Ordine, D Esercizio, E Serie, F Drop set, G Rip min, H Rip max, I Recupero (s),
// J Note, K Monolaterale
const P_MONO = 10;

/*
 * La colonna Monolaterale (Log/Archivio N, Programma K) è arrivata dopo: finché nel foglio non c'è,
 * lo script legge e scrive le colonne di prima, così non finisce mai sopra le formule di e1RM e Volume.
 */
const MONO = 'Monolaterale';
const PC_HEAD = 'Peso corporeo (kg)';
const CORPO_LIBERO = 'corpo libero'; // attrezzo degli esercizi in cui si solleva il proprio peso (chiave)
const COLS_ = {};
function colonne_(sheet, colMono) {
  if (!sheet) return colMono;
  const n = sheet.getName();
  if (COLS_[n] === undefined) {
    COLS_[n] = sheet.getMaxColumns() > colMono && String(sheet.getRange(1, colMono + 1).getValue()).trim() === MONO
      ? colMono + 1 : colMono;
  }
  return COLS_[n];
}
/** Colonne di dati di Log/Archivio: fino a N (Monolaterale) e, se c'è, O (Peso corporeo). */
function logCols_(sheet) {
  const base = colonne_(sheet, L.MONO);
  if (!sheet || base <= L.MONO) return base;
  const k = sheet.getName() + '|pc';
  if (COLS_[k] === undefined) {
    COLS_[k] = sheet.getMaxColumns() > L.PC && String(sheet.getRange(1, L.PC + 1).getValue()).trim() === PC_HEAD
      ? L.PC + 1 : base;
  }
  return COLS_[k];
}
function progCols_(sheet) { return colonne_(sheet, P_MONO); }
/** Chiave dell'ultima volta: le serie a un braccio/gamba sono separate da quelle a due. */
function chiaveUltime_(nome, mono) { return key_(nome) + (mono ? '|mono' : ''); }

// Esercizi: A Esercizio, B Gruppo (codice), C Gruppo muscolare (formula), D Attrezzo, E Passo (kg),
// F Monolaterale, G Note, H:K ultima volta e record (formule), L Secondari (codici dei gruppi, contano mezza serie),
// M Volume ×2 (sì / no / vuota = di base), N Fattore volume (formula: 2 o 1, la usa la colonna Volume di Log e Archivio)
const ES_COLS = 11;
const ES_SEC = 11; // indice della colonna L
const ES_DOPPIO = 12; // indice della colonna M
const ES_DOPPIO_H = 'Volume ×2';
/** Colonne di Esercizi da leggere: con Secondari (L) e Volume ×2 (M) se ci sono. */
function esCols_(sheet) {
  if (COLS_.Esercizi === undefined) {
    const h = sheet.getRange(1, 1, 1, Math.min(sheet.getMaxColumns(), ES_DOPPIO + 1)).getValues()[0]
      .map(x => String(x || '').trim());
    COLS_.Esercizi = h[ES_DOPPIO] === ES_DOPPIO_H ? ES_DOPPIO + 1 : h[ES_SEC] === 'Secondari' ? ES_SEC + 1 : ES_COLS;
  }
  return COLS_.Esercizi;
}

/*
 * Volume di una serie = peso sollevato × rip × fattore. Il fattore è 2 (contano entrambi i lati) per:
 * le serie monolaterali; gli esercizi con i manubri (di base); gli esercizi a lateralità vincolata con
 * Volume ×2 = sì (es. Kroc Row, Kneeling SA Pulldown). Volume ×2 = no toglie il raddoppio a un esercizio
 * con i manubri (es. un manubrio solo a due mani). Per gli esercizi svincolati conta solo l'attrezzo.
 */
const MANUBRI = 'manubri';
/** Colonna M: true (sì), false (no) o null (vuota: decide l'attrezzo). */
function doppio_(v) {
  if (v === true || v === false) return v;
  const t = String(v === undefined || v === null ? '' : v).trim().toLowerCase();
  return !t ? null : t === 'no' ? false : si_(t) ? true : null;
}
/** Le serie a due lati di questo esercizio contano doppio nel volume? */
function volumeDoppio_(monoBi, attrezzo, scelta) {
  const man = key_(attrezzo) === MANUBRI;
  return monoBi || scelta === null || scelta === undefined ? man : Boolean(scelta);
}
/** Esercizi le cui serie (a due lati) contano doppio nel volume: { chiave: true }. */
function doppiVolume_() {
  const s = sheet_(SH.ESERCIZI);
  const last = lastRow_(s);
  const out = {};
  if (last < 2) return out;
  s.getRange(2, 1, last - 1, esCols_(s)).getValues().forEach(r => {
    if (String(r[0]).trim() && volumeDoppio_(si_(r[5]), r[3], doppio_(r[ES_DOPPIO]))) out[key_(r[0])] = true;
  });
  return out;
}
function fattoreVolume_(s, doppi) { return s.mono || doppi[key_(s.esercizio)] ? 2 : 1; }
/** "Tr, FD" o ['Tr', 'FD'] → ['Tr', 'FD'] (senza doppioni e vuoti). */
function codici_(v) {
  const list = Array.isArray(v) ? v : String(v || '').split(/[,;\s]+/);
  const out = [];
  list.map(x => String(x || '').trim()).filter(Boolean).forEach(x => { if (out.indexOf(x) < 0) out.push(x); });
  return out;
}

// Sessioni: A ID, B Data, C Programma, D Giorno, E Inizio, F Fine, G Note
const SES_COLS = 7;

/* ------------------------------------------------------------------ */
/* Setup (dall'editor)                                                 */
/* ------------------------------------------------------------------ */

/** Genera il token di accesso (esegui una volta dall'editor). */
function setup() {
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty('TOKEN');
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    props.setProperty('TOKEN', token);
  }
  Logger.log('TOKEN: ' + token);
  return token;
}

/** Rigenera il token (invalida quello vecchio sul telefono). */
function resetToken() {
  PropertiesService.getScriptProperties().deleteProperty('TOKEN');
  return setup();
}

/** Prova rapida dall'editor: stampa programma attivo, esercizi e ultime serie trovate. */
function test() {
  const b = bootstrap_();
  const conUltima = Object.keys(b.ultime).length;
  Logger.log('Programma attivo: %s. Esercizi: %s (%s con un\'ultima volta). Righe di programma: %s. Giorni: %s',
    b.impostazioni.programmaAttivo, b.esercizi.length, conUltima, b.programma.length, b.giorni.join(', '));
  const p = b.pesoCorporeo;
  Logger.log(p.kg ? 'Peso corporeo: %s kg (pesata del %s)' : 'Peso corporeo: %s', p.kg || p.errore, p.data);
}

/* ------------------------------------------------------------------ */
/* Entry points                                                        */
/* ------------------------------------------------------------------ */

/** Solo POST: in GET il token finirebbe nell'indirizzo (cronologia, log). */
function doGet() {
  return json_({ ok: false, error: 'Usa una richiesta POST' });
}

function doPost(e) {
  let body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'JSON non valido' });
  }
  return handle_(body);
}

function handle_(req) {
  try {
    checkToken_(req.token);
    switch (req.action) {
      case 'ping':
        return json_({ ok: true, sheet: ss_().getName(), now: fmtDate_(new Date()) });
      case 'bootstrap':
        return json_(Object.assign({ ok: true }, bootstrap_()));
      // allenamento
      case 'addSets':
        return json_({ ok: true, sets: withLock_(() => addSets_(req.sets || [])) });
      case 'updateSet':
        return json_({ ok: true, set: withLock_(() => updateSet_(req)) });
      case 'deleteSet':
        return json_({ ok: true, deleted: withLock_(() => deleteSet_(req.id)) });
      case 'saveSession':
        return json_({ ok: true, session: withLock_(() => saveSession_(req.session || {})) });
      case 'deleteSession':
        return json_(Object.assign({ ok: true }, withLock_(() => deleteSession_(req.id))));
      // storico
      case 'session':
        return json_(Object.assign({ ok: true }, session_(req.id)));
      case 'sessions':
        return json_(Object.assign({ ok: true }, sessions_(req.limit, req.offset)));
      case 'history':
        return json_(Object.assign({ ok: true }, history_(req.esercizio, req.limit, req.mono)));
      case 'stats':
        return json_(Object.assign({ ok: true }, stats_(req.dal)));
      // backup
      case 'backup':
        return json_({ ok: true, backup: withLock_(() => backup_()) });
      // programma ed esercizi
      case 'saveExercise':
        return json_({ ok: true, esercizio: withLock_(() => saveExercise_(req.vecchioNome, req.esercizio || {})) });
      case 'deleteExercise':
        return json_({ ok: true, deleted: withLock_(() => deleteExercise_(req.nome)) });
      case 'saveProgram':
        return json_({ ok: true, programma: withLock_(() => saveProgram_(req.programma, req.giorni || {}, req.descrizione)) });
      case 'deleteProgram':
        return json_({ ok: true, deleted: withLock_(() => deleteProgram_(req.programma)) });
      case 'setSettings':
        return json_({ ok: true, impostazioni: withLock_(() => setSettings_(req)) });
      default:
        throw new Error('Azione sconosciuta: ' + req.action);
    }
  } catch (err) {
    // retry: errore passeggero (token, foglio occupato): l'app tiene l'operazione in coda e riprova
    return json_({ ok: false, error: String((err && err.message) || err), retry: Boolean(err && err.retry) });
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function ss_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function sheet_(name) {
  const s = ss_().getSheetByName(name);
  if (!s) throw new Error('Scheda mancante: ' + name);
  return s;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function checkToken_(token) {
  const expected = PropertiesService.getScriptProperties().getProperty('TOKEN');
  if (!expected) throw retry_('Token non configurato: esegui setup() nell\'editor Apps Script');
  if (!token || String(token) !== expected) throw retry_('Token non valido');
}

/** Errore passeggero: l'app non scarta l'operazione, la riprova più tardi. */
function retry_(msg) {
  const err = new Error(msg);
  err.retry = true;
  return err;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (err) {
    throw retry_('Foglio occupato da un\'altra operazione: riprovo più tardi');
  }
  try {
    return fn();
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

/** Numero o null se la cella/il campo è vuoto (accetta anche la virgola). */
function numOrNull_(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  return isFinite(n) ? n : null;
}

/** Numero, 0 se vuoto o non valido. */
function num_(v) {
  return numOrNull_(v) || 0;
}

/** "sì" nel foglio ↔ true nell'app. */
function si_(v) {
  if (v === true) return true;
  return ['sì', 'si', 'x', 'true', '1', 'yes'].indexOf(String(v || '').trim().toLowerCase()) >= 0;
}

/** Chiave per confrontare i nomi: maiuscole, spazi agli estremi e accenti non contano. */
function key_(name) {
  return String(name || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Testo da scrivere in una cella: se comincia con = + - @ il foglio lo leggerebbe come formula,
 * quindi lo forzo a testo con l'apostrofo, che non fa parte del valore e non si vede.
 */
function txt_(v) {
  const s = String(v === null || v === undefined ? '' : v).trim();
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

/** Nome di un esercizio: obbligatorio e mai scambiabile per una formula. */
function nome_(v) {
  const s = String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim();
  if (!s) throw new Error('Nome mancante');
  if (/^[=+@]/.test(s)) throw new Error('Il nome non può cominciare con ' + s.charAt(0));
  return s;
}

function fmtDate_(d) {
  return Utilities.formatDate(d, tz_(), 'yyyy-MM-dd');
}

function parseDate_(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) throw new Error('Data non valida: ' + s);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** Data di una cella come yyyy-MM-dd (anche se scritta a mano come 27/11/2026). */
function cellDate_(v) {
  if (v instanceof Date) return fmtDate_(v);
  if (typeof v === 'string') {
    const it = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v.trim());
    if (it) return it[3] + '-' + ('0' + it[2]).slice(-2) + '-' + ('0' + it[1]).slice(-2);
    return v.trim();
  }
  return '';
}

function cellTime_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, tz_(), 'HH:mm');
  return String(v || '').trim();
}

/** Ora "HH:mm" da scrivere: vuota o valida, mai testo libero. */
function ora_(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  if (!/^\d{1,2}:\d{2}$/.test(s)) throw new Error('Ora non valida: ' + s);
  return s;
}

/**
 * Ultima riga con un valore nella colonna indicata (A di default). Non uso getLastRow():
 * le formule MAP di Esercizi e le ARRAYFORMULA del Log riempiono la scheda fino in fondo.
 */
function lastRow_(sheet, col) {
  const max = sheet.getMaxRows();
  if (max < 2) return 1;
  const v = sheet.getRange(2, col || 1, max - 1, 1).getValues();
  for (let i = v.length - 1; i >= 0; i--) {
    if (v[i][0] !== '' && v[i][0] !== null) return i + 2;
  }
  return 1;
}

/**
 * Si assicura che la scheda arrivi almeno alla riga lastNeeded, lasciando una riga libera in fondo.
 * Se in fondo c'è già una riga libera inserisco prima di quella, così bande, formati,
 * convalide e formattazione condizionale si allargano da soli. Se non c'è (scheda piena
 * fino all'ultima riga) aggiungo in fondo e allargo a mano bande e formattazione condizionale.
 */
function ensureRows_(sheet, lastNeeded) {
  const max = sheet.getMaxRows();
  if (lastNeeded < max) return;
  const add = lastNeeded - max + 50;
  if (lastRow_(sheet) < max) {
    sheet.insertRowsAfter(max - 1, add);
    return;
  }
  const cols = sheet.getMaxColumns();
  sheet.insertRowsAfter(max, add);
  const nuove = sheet.getRange(max + 1, 1, add, cols);
  sheet.getRange(max, 1, 1, cols).copyTo(nuove, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  sheet.getRange(max, 1, 1, cols).copyTo(nuove, SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false);
  const allarga = r => (r.getLastRow() === max
    ? sheet.getRange(r.getRow(), r.getColumn(), max + add - r.getRow() + 1, r.getNumColumns()) : r);
  sheet.getBandings().forEach(b => b.setRange(allarga(b.getRange())));
  const regole = sheet.getConditionalFormatRules();
  if (regole.length) {
    sheet.setConditionalFormatRules(regole.map(c => c.copy().setRanges(c.getRanges().map(allarga)).build()));
  }
}

/**
 * Le righe di dati di una scheda (dalla 2 all'ultima con un valore in A): { sheet, rows }.
 * cols = numero di colonne, o funzione che lo calcola dalla scheda. La scheda può mancare (rows vuote).
 */
function righe_(s, cols) {
  const last = s ? lastRow_(s) : 1;
  if (last < 2) return { sheet: s, rows: [] };
  return { sheet: s, rows: s.getRange(2, 1, last - 1, typeof cols === 'function' ? cols(s) : cols).getValues() };
}

/** Raggruppa indici ordinati in blocchi contigui: [{ start, len }]. */
function blocchi_(idx) {
  const out = [];
  idx.forEach(i => {
    const last = out[out.length - 1];
    if (last && last.start + last.len === i) last.len++;
    else out.push({ start: i, len: 1 });
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* Lettura delle schede                                                */
/* ------------------------------------------------------------------ */

/**
 * Impostazioni: A:B valori (B2 programma attivo, B3 recupero, B4 ID o link del foglio Turboanalisi), D:E programmi,
 * G giorni, I:J codici dei gruppi muscolari, L:M passo predefinito per attrezzo, N peso del bilanciere,
 * poi la tabella delle serie a settimana per gruppo (codice, nome = formula, minimo, massimo).
 * Le colonne N e della tabella si trovano dall'intestazione: possono mancare o spostarsi.
 */
const IMP_BARRA = 'Bilanciere (kg)';
const IMP_VOL_MIN = 'Serie min / sett.';
/** Posizione delle colonne facoltative dall'intestazione: { barra, volCod, volMin } (-1 = assente). */
function layoutImp_(header) {
  const h = header.map(x => String(x || '').trim());
  const min = h.indexOf(IMP_VOL_MIN);
  return { barra: h.indexOf(IMP_BARRA), volCod: min >= 2 ? min - 2 : -1, volMin: min };
}
function impostazioni_() {
  const s = sheet_(SH.IMPOSTAZIONI);
  const nCol = Math.min(s.getMaxColumns(), 40);
  const all = s.getRange(1, 1, Math.max(s.getLastRow(), 3), nCol).getValues();
  const lay = layoutImp_(all[0]);
  const v = all.slice(1);
  const col = (c, d) => v.filter(r => String(r[c]).trim() !== '').map(r => ({ a: String(r[c]).trim(), b: r[d] }));
  const vol = {};
  if (lay.volMin >= 0) {
    v.forEach(r => {
      const c = String(r[lay.volCod] || '').trim();
      if (c) vol[key_(c)] = { min: numOrNull_(r[lay.volMin]), max: numOrNull_(r[lay.volMin + 1]) };
    });
  }
  const gruppi = col(8, 9).map(x => {
    const g = { codice: x.a, nome: String(x.b || '').trim() };
    const f = vol[key_(x.a)];
    if (f) { g.min = f.min; g.max = f.max; }
    return g;
  });
  const attrezzi = v.filter(r => String(r[11]).trim() !== '').map(r => ({
    nome: String(r[11]).trim(), passo: numOrNull_(r[12]), barra: lay.barra >= 0 ? numOrNull_(r[lay.barra]) : null,
  }));
  const gruppoNome = {};
  gruppi.forEach(g => { gruppoNome[key_(g.codice)] = g.nome; });
  const passoAttrezzo = {};
  attrezzi.forEach(a => { passoAttrezzo[key_(a.nome)] = a.passo; });
  return {
    sheet: s,
    layout: lay,
    programmaAttivo: String(v[0][1] || '').trim(),
    recupero: num_(v[1][1]) || 120,
    turboanalisi: idFoglio_(v[2] ? v[2][1] : ''),
    programmi: col(3, 4).map(x => ({ codice: x.a, descrizione: String(x.b || '').trim() })),
    giorni: col(6, 6).map(x => x.a),
    gruppi: gruppi,
    attrezzi: attrezzi,
    gruppoNome: gruppoNome,
    passoAttrezzo: passoAttrezzo,
  };
}

function esercizioDaRiga_(r, imp) {
  const passoProprio = numOrNull_(r[4]);
  const attrezzo = String(r[3] || '').trim();
  const def = attrezzo ? imp.passoAttrezzo[key_(attrezzo)] : null;
  const gruppo = String(r[1] || '').trim();
  return {
    nome: String(r[0]).trim(),
    gruppo: gruppo,
    gruppoMuscolare: imp.gruppoNome[key_(gruppo)] || '',
    attrezzo: attrezzo,
    passo: passoProprio || def || null, // passo effettivo dei pulsanti − / + (null = predefinito dell'app)
    passoProprio: passoProprio,
    monoBi: si_(r[5]), // colonna F "Mono/bi": si fa sia a due lati sia a uno (selettore Bilaterale | Monolaterale)
    note: String(r[6] || '').trim(),
    secondari: codici_(r[ES_SEC]), // colonna L: gruppi lavorati in parte (mezza serie)
    volumeDoppio: doppio_(r[ES_DOPPIO]), // colonna M: true / false / null (= di base, sì con i manubri)
    ultimaData: cellDate_(r[7]), // dalla formula H (Log + Archivio)
  };
}

function eserciziRows_() { return righe_(sheet_(SH.ESERCIZI), esCols_); }

function esercizi_(imp) {
  const e = eserciziRows_();
  const list = [];
  const byKey = {};
  e.rows.forEach((r, i) => {
    if (!String(r[0]).trim()) return;
    const ex = esercizioDaRiga_(r, imp);
    ex.row = i + 2;
    list.push(ex);
    byKey[key_(ex.nome)] = ex;
  });
  return { sheet: e.sheet, list: list, byKey: byKey };
}

function rigaProgramma_(r) {
  return {
    programma: String(r[0]).trim(),
    giorno: String(r[1]).trim(),
    ordine: num_(r[2]),
    esercizio: String(r[3]).trim(),
    serie: num_(r[4]) || 3,
    drop: si_(r[5]),
    ripMin: numOrNull_(r[6]),
    ripMax: numOrNull_(r[7]),
    recupero: numOrNull_(r[8]),
    note: String(r[9] || '').trim(),
    mono: si_(r[P_MONO]),
  };
}

function programmaRows_() {
  const p = righe_(sheet_(SH.PROGRAMMA), progCols_);
  p.rows = p.rows.filter(r => String(r[0]).trim() && String(r[3]).trim());
  return p;
}

function programma_() {
  return programmaRows_().rows.map(rigaProgramma_);
}

function logRows_() { return righe_(sheet_(SH.LOG), logCols_); }
/** Archivio: può non esistere ancora (si crea con la condensazione). */
function archivioRows_() { return righe_(ss_().getSheetByName(SH.ARCHIVIO), logCols_); }
/** Valori di partenza: solo per precompilare, mai nello storico. */
function partenzaRows_() { return righe_(ss_().getSheetByName(SH.PARTENZA), logCols_); }

function rowToSet_(r) {
  return {
    id: String(r[L.ID] || ''),
    data: cellDate_(r[L.DATA]),
    ora: cellTime_(r[L.ORA]),
    sessione: String(r[L.SESS] || ''),
    giorno: String(r[L.GIORNO] || ''),
    esercizio: String(r[L.ES] || ''),
    n: num_(r[L.N]),
    carico: num_(r[L.CARICO]),
    rip: num_(r[L.RIP]),
    tipo: String(r[L.TIPO] || 'normale').trim() || 'normale',
    cedimento: si_(r[L.CED]),
    note: String(r[L.NOTE] || ''),
    ordine: numOrNull_(r[L.ORD]),
    mono: si_(r[L.MONO]),
    pc: numOrNull_(r[L.PC]), // peso corporeo (solo esercizi a corpo libero)
  };
}

/** Peso sollevato: il carico più il peso corporeo negli esercizi a corpo libero. */
function tot_(s) {
  return Math.round((s.carico + (s.pc || 0)) * 100) / 100;
}

function setToRow_(s, cols) {
  const row = [parseDate_(s.data), s.ora, txt_(s.sessione), txt_(s.giorno), txt_(s.esercizio), s.n, s.carico, s.rip,
    s.tipo, s.cedimento ? 'sì' : '', txt_(s.note), txt_(s.id), s.ordine === null ? '' : s.ordine];
  if (cols > L.MONO) row.push(s.mono ? 'sì' : '');
  if (cols > L.PC) row.push(s.pc ? s.pc : '');
  return row;
}

function rowToSession_(r) {
  return {
    id: String(r[0] || ''),
    data: cellDate_(r[1]),
    programma: String(r[2] || '').trim(),
    giorno: String(r[3] || '').trim(),
    inizio: cellTime_(r[4]),
    fine: cellTime_(r[5]),
    note: String(r[6] || ''),
  };
}

function sessioniRows_() { return righe_(sheet_(SH.SESSIONI), SES_COLS); }

/**
 * Cerca una riga per ID in una colonna senza leggere tutta la scheda.
 * Restituisce { sheet, rowNum, row } oppure null.
 */
function trovaPerId_(s, idCol, nCols, id) {
  const last = s ? lastRow_(s) : 1;
  if (last < 2) return null;
  const cell = s.getRange(2, idCol, last - 1, 1).createTextFinder(String(id)).matchEntireCell(true).findNext();
  if (!cell) return null;
  const rowNum = cell.getRow();
  return { sheet: s, rowNum: rowNum, row: s.getRange(rowNum, 1, 1, nCols).getValues()[0] };
}

/** La serie con questo ID: prima nel Log, poi nell'Archivio (archiviata = true). */
function trovaSerie_(id) {
  if (!id) throw new Error('ID mancante');
  const log = sheet_(SH.LOG);
  const d = trovaPerId_(log, L.ID + 1, logCols_(log), id);
  if (d) return d;
  const arch = ss_().getSheetByName(SH.ARCHIVIO);
  const a = trovaPerId_(arch, L.ID + 1, logCols_(arch), id);
  if (a) a.archiviata = true;
  return a;
}

/* ------------------------------------------------------------------ */
/* Bootstrap                                                           */
/* ------------------------------------------------------------------ */

/**
 * Tutto ciò che serve all'app per aprire la schermata Allenamento:
 * impostazioni, esercizi, programma e, per ogni esercizio, le serie dell'ultima volta.
 */
function bootstrap_() {
  const imp = impostazioni_();
  const es = esercizi_(imp);
  const sessioni = sessioniRows_().rows.map(rowToSession_).filter(s => s.id);
  const log = logRows_().rows;
  const arch = archivioRows_().rows;
  const progDi = {}; // sessione → programma
  sessioni.forEach(s => { progDi[s.id] = s.programma; });
  return {
    impostazioni: { programmaAttivo: imp.programmaAttivo, recupero: imp.recupero, backup: ultimoBackup_() },
    pesoCorporeo: pesoCorporeo_(imp),
    programmi: imp.programmi,
    giorni: imp.giorni,
    gruppi: imp.gruppi,
    attrezzi: imp.attrezzi,
    esercizi: es.list.map(e => { const o = Object.assign({}, e); delete o.row; return o; }),
    programma: programma_(),
    ultime: ultime_(es, log, arch, progDi),
    ultimeProg: ultimeProg_(log, arch, progDi),
    record: record_(log, arch),
    giorniUltimi: giorniUltimi_(sessioni),
    sessioniRecenti: sessioni.sort(cmpSessioni_).slice(0, 5),
    oggi: fmtDate_(new Date()),
  };
}

/**
 * Per ogni esercizio, le serie dell'ultima sessione in cui l'hai fatto:
 * { chiave: { esercizio, data, sessione, giorno, serie: [...] } }.
 * Legge il Log; l'Archivio solo per gli esercizi che lì non ci sono ma hanno
 * un'ultima volta (succede quando torni al programma dell'altro bimestre).
 */
function ultime_(es, log, archRows, progDi) {
  const out = {};
  ultimeDa_(log || logRows_().rows, out);
  const mancano = es.list.some(e => e.ultimaData && !out[chiaveUltime_(e.nome, false)] && !out[chiaveUltime_(e.nome, true)]);
  if (mancano) {
    const arch = {};
    ultimeDa_(archRows || archivioRows_().rows, arch);
    Object.keys(arch).forEach(k => { if (!out[k]) out[k] = arch[k]; });
  }
  // programma della sessione: l'app non suggerisce di salire se l'ultima volta era in un altro programma
  Object.keys(out).forEach(k => { const p = (progDi || {})[out[k].sessione]; if (p) out[k].programma = p; });
  // esercizi mai fatti da quando c'è lo storico: si riparte dai valori di partenza
  const part = {};
  ultimeDa_(partenzaRows_().rows, part);
  Object.keys(part).forEach(k => { if (!out[k]) out[k] = Object.assign(part[k], { partenza: true }); });
  Object.keys(out).forEach(k => out[k].serie.sort((a, b) => a.n - b.n));
  return out;
}

/**
 * Le serie dell'ultima volta di ogni esercizio, separate per programma: { A: { chiave: {...} }, B: {...} }.
 * Con due programmi a range diversi (es. 5-7 e 8-10) l'app precompila dall'ultima volta nello stesso programma.
 * Legge Log e Archivio (tornando a un programma dopo un bimestre, le sue serie possono essere archiviate).
 */
function ultimeProg_(log, archRows, progDi) {
  const per = {};
  archRows.concat(log).forEach(r => {
    const p = progDi[String(r[L.SESS] || '')];
    if (p) (per[p] = per[p] || []).push(r);
  });
  const out = {};
  Object.keys(per).forEach(p => {
    const o = {};
    ultimeDa_(per[p], o);
    Object.keys(o).forEach(k => { o[k].programma = p; o[k].serie.sort((a, b) => a.n - b.n); });
    out[p] = o;
  });
  return out;
}

function ultimeDa_(rows, out) {
  rows.forEach(r => {
    const nome = String(r[L.ES] || '').trim();
    if (!nome) return;
    const s = rowToSet_(r);
    const k = chiaveUltime_(nome, s.mono);
    const cur = out[k];
    // a parità di data vince la sessione scritta più in basso (la più recente)
    if (!cur || s.data > cur.data || (s.data === cur.data && s.sessione !== cur.sessione)) {
      out[k] = { esercizio: nome, mono: s.mono, data: s.data, sessione: s.sessione, giorno: s.giorno, serie: [s] };
    } else if (s.data === cur.data && s.sessione === cur.sessione) {
      cur.serie.push(s);
    }
  });
}

/** 1RM stimato (Epley), come nell'app: carico × (1 + rip / 30), arrotondato a 0,1. */
function e1rm_(carico, rip) {
  return carico > 0 && rip > 0 ? Math.round(carico * (1 + rip / 30) * 10) / 10 : 0;
}

/**
 * Record di sempre di ogni esercizio (bilaterale e monolaterale separati), da Log e Archivio,
 * senza riscaldamento e senza i valori di partenza:
 * { chiave: { e1rm, carico, rip, data, sessione, maxCarico, maxRip, maxData, maxSessione, perRip } }.
 * perRip = carico più alto per ogni numero esatto di ripetizioni: { 7: { carico, data, sessione } }.
 * I carichi sono il peso sollevato (a corpo libero col peso corporeo).
 * L'app li usa per il riepilogo di fine allenamento (record battuti).
 */
function record_(log, archRows) {
  const out = {};
  (archRows || archivioRows_().rows).concat(log || logRows_().rows).forEach(r => {
    const nome = String(r[L.ES] || '').trim();
    if (!nome) return;
    const s = rowToSet_(r);
    const t = tot_(s); // a corpo libero conta anche il peso corporeo
    if (s.tipo === 'riscaldamento' || t <= 0 || s.rip <= 0) return;
    const k = chiaveUltime_(nome, s.mono);
    const e = e1rm_(t, s.rip);
    const cur = out[k];
    if (!cur) {
      out[k] = { e1rm: e, carico: t, rip: s.rip, data: s.data, sessione: s.sessione,
        maxCarico: t, maxRip: s.rip, maxData: s.data, maxSessione: s.sessione,
        perRip: { [s.rip]: { carico: t, data: s.data, sessione: s.sessione } } };
      return;
    }
    const pr = cur.perRip[s.rip];
    if (!pr || t > pr.carico) cur.perRip[s.rip] = { carico: t, data: s.data, sessione: s.sessione };
    if (e > cur.e1rm) Object.assign(cur, { e1rm: e, carico: t, rip: s.rip, data: s.data, sessione: s.sessione });
    if (t > cur.maxCarico || (t === cur.maxCarico && s.rip > cur.maxRip)) {
      Object.assign(cur, { maxCarico: t, maxRip: s.rip, maxData: s.data, maxSessione: s.sessione });
    }
  });
  return out;
}

/** Ultima data di ogni giorno, per programma: { A: { 'Pull 1': '2026-11-27' } }. */
function giorniUltimi_(sessioni) {
  const out = {};
  sessioni.forEach(s => {
    if (!s.programma || !s.giorno || !s.data) return;
    const p = out[s.programma] = out[s.programma] || {};
    if (!p[s.giorno] || s.data > p[s.giorno]) p[s.giorno] = s.data;
  });
  return out;
}

/** Sessioni dalla più recente: data, poi ora di inizio. */
function cmpSessioni_(a, b) {
  if (a.data !== b.data) return a.data < b.data ? 1 : -1;
  if (a.inizio !== b.inizio) return a.inizio < b.inizio ? 1 : -1;
  return 0;
}

/* ------------------------------------------------------------------ */
/* Allenamento: serie e sessioni                                       */
/* ------------------------------------------------------------------ */

/** Controlla e completa una serie arrivata dall'app. */
function normSet_(s) {
  if (!s || typeof s !== 'object') throw new Error('Serie non valida');
  const tipo = String(s.tipo || 'normale').trim().toLowerCase();
  const set = {
    id: String(s.id || Utilities.getUuid()),
    data: cellDate_(s.data) || fmtDate_(new Date()),
    ora: ora_(s.ora),
    sessione: String(s.sessione || '').trim(),
    giorno: String(s.giorno || '').trim(),
    esercizio: nome_(s.esercizio),
    n: num_(s.n) || 1,
    carico: num_(s.carico),
    rip: num_(s.rip),
    tipo: TIPI.indexOf(tipo) >= 0 ? tipo : 'normale',
    cedimento: si_(s.cedimento),
    note: String(s.note || '').trim(),
    ordine: numOrNull_(s.ordine),
    mono: si_(s.mono),
    pc: numOrNull_(s.pc),
  };
  if (!(set.pc > 0)) set.pc = null;
  parseDate_(set.data); // solleva un errore se la data non è valida
  if (!set.sessione) set.sessione = 'sess-' + set.data + '-' + key_(set.giorno || 'libero').replace(/\s+/g, '');
  if (set.carico < 0 || set.rip < 0) throw new Error('Carico e ripetizioni non possono essere negativi');
  return set;
}

/**
 * Registra una o più serie. Idempotente sull'ID: un ritentativo dalla coda
 * offline non crea doppioni. Se la sessione non è ancora in Sessioni la crea.
 */
function addSets_(sets) {
  if (!Array.isArray(sets) || !sets.length) return [];
  const sheet = sheet_(SH.LOG);
  const cols = logCols_(sheet);
  const last = lastRow_(sheet);
  const existing = {};
  if (last > 1) sheet.getRange(2, L.ID + 1, last - 1, 1).getValues().forEach(r => { if (r[0]) existing[String(r[0])] = true; });
  const rows = [];
  const result = [];
  const nuoveSessioni = {};
  const cl = corpoLibero_();
  let peso; // peso corporeo attuale, letto solo se serve
  sets.forEach(x => {
    const s = normSet_(x);
    // corpo libero: il peso corporeo lo manda l'app (quello che vedevi); se manca, l'ultima pesata
    if (!cl[key_(s.esercizio)]) s.pc = null;
    else if (!s.pc) {
      if (peso === undefined) peso = pesoCorporeo_(impostazioni_()).kg || null;
      s.pc = peso;
    }
    result.push(s);
    if (existing[s.id]) return; // già salvata
    existing[s.id] = true;
    rows.push(setToRow_(s, cols));
    if (!nuoveSessioni[s.sessione]) {
      nuoveSessioni[s.sessione] = { id: s.sessione, data: s.data, giorno: s.giorno, inizio: s.ora, programma: x.programma };
    }
  });
  if (rows.length) {
    const start = last + 1;
    ensureRows_(sheet, start + rows.length - 1);
    sheet.getRange(start, 1, rows.length, cols).setValues(rows);
    creaSessioniMancanti_(Object.keys(nuoveSessioni).map(k => nuoveSessioni[k]));
  }
  return result;
}

function creaSessioniMancanti_(list) {
  if (!list.length) return;
  const ses = sessioniRows_();
  const ids = {};
  ses.rows.forEach(r => { if (r[0]) ids[String(r[0])] = true; });
  const nuove = list.filter(s => !ids[s.id]);
  if (!nuove.length) return;
  const attivo = impostazioni_().programmaAttivo;
  const rows = nuove.map(s => [txt_(s.id), parseDate_(s.data), txt_(s.programma || attivo), txt_(s.giorno), s.inizio || '', '', '']);
  const start = lastRow_(ses.sheet) + 1;
  ensureRows_(ses.sheet, start + rows.length - 1);
  ses.sheet.getRange(start, 1, rows.length, SES_COLS).setValues(rows);
}

/**
 * Crea o aggiorna una sessione: { id, data, programma, giorno, inizio, fine, note }.
 * I campi non mandati restano com'erano.
 */
function saveSession_(s) {
  const id = String(s.id || '').trim();
  if (!id) throw new Error('ID della sessione mancante');
  const ses = sessioniRows_();
  const i = ses.rows.findIndex(r => String(r[0]) === id);
  const cur = i >= 0 ? rowToSession_(ses.rows[i])
    : { id: id, data: fmtDate_(new Date()), programma: impostazioni_().programmaAttivo, giorno: '', inizio: '', fine: '', note: '' };
  if (s.data !== undefined) { cur.data = cellDate_(s.data); parseDate_(cur.data); }
  if (s.programma !== undefined) cur.programma = String(s.programma || '').trim();
  if (s.giorno !== undefined) cur.giorno = String(s.giorno || '').trim();
  if (s.inizio !== undefined) cur.inizio = ora_(s.inizio);
  if (s.fine !== undefined) cur.fine = ora_(s.fine);
  if (s.note !== undefined) cur.note = String(s.note || '').trim();
  const row = [txt_(cur.id), parseDate_(cur.data), txt_(cur.programma), txt_(cur.giorno), cur.inizio, cur.fine, txt_(cur.note)];
  let rowNum;
  if (i >= 0) {
    rowNum = i + 2;
  } else {
    rowNum = lastRow_(ses.sheet) + 1;
    ensureRows_(ses.sheet, rowNum);
  }
  ses.sheet.getRange(rowNum, 1, 1, SES_COLS).setValues([row]);
  // data o giorno cambiati: li allineo anche sulle serie della sessione nel Log
  if (i >= 0 && (s.data !== undefined || s.giorno !== undefined)) allineaSerie_(id, cur);
  return cur;
}

function allineaSerie_(id, cur) {
  const log = logRows_();
  const data = parseDate_(cur.data);
  log.rows.forEach((r, i) => {
    if (String(r[L.SESS]) !== id) return;
    if (cellDate_(r[L.DATA]) === cur.data && String(r[L.GIORNO]) === cur.giorno) return;
    log.sheet.getRange(i + 2, L.DATA + 1).setValue(data);
    log.sheet.getRange(i + 2, L.GIORNO + 1).setValue(txt_(cur.giorno));
  });
}

/**
 * Modifica una serie: { id, carico?, rip?, n?, tipo?, cedimento?, note?, ordine?, esercizio?, mono? }.
 * Vale anche per le serie già archiviate.
 */
function updateSet_(req) {
  const v = trovaSerie_(req.id);
  if (!v) throw new Error('Serie non trovata');
  const r = v.row;
  if (req.carico !== undefined) { const c = num_(req.carico); if (c < 0) throw new Error('Carico negativo'); r[L.CARICO] = c; }
  if (req.rip !== undefined) { const p = num_(req.rip); if (p < 0) throw new Error('Ripetizioni negative'); r[L.RIP] = p; }
  if (req.n !== undefined) r[L.N] = num_(req.n) || 1;
  if (req.tipo !== undefined) {
    const t = String(req.tipo || '').trim().toLowerCase();
    r[L.TIPO] = TIPI.indexOf(t) >= 0 ? t : 'normale';
  }
  if (req.cedimento !== undefined) r[L.CED] = si_(req.cedimento) ? 'sì' : '';
  if (req.note !== undefined) r[L.NOTE] = String(req.note || '').trim();
  if (req.ordine !== undefined) r[L.ORD] = numOrNull_(req.ordine) === null ? '' : numOrNull_(req.ordine);
  if (req.esercizio !== undefined) {
    r[L.ES] = nome_(req.esercizio);
    // spostata su un altro esercizio: il peso corporeo vale solo se il nuovo è a corpo libero
    if (r.length > L.PC) {
      if (!corpoLibero_()[key_(r[L.ES])]) r[L.PC] = '';
      else if (!(num_(r[L.PC]) > 0)) r[L.PC] = pesoCorporeo_(impostazioni_()).kg || '';
    }
  }
  if (req.mono !== undefined && r.length > L.MONO) r[L.MONO] = si_(req.mono) ? 'sì' : '';
  // da Sessione (C) all'ultima colonna di dati in una sola scrittura; data e ora restano quelle della cella
  const out = r.slice(L.SESS).map((x, i) => {
    const c = i + L.SESS;
    return c === L.SESS || c === L.GIORNO || c === L.ES || c === L.NOTE || c === L.ID ? txt_(x) : x;
  });
  v.sheet.getRange(v.rowNum, L.SESS + 1, 1, out.length).setValues([out]);
  const set = rowToSet_(r);
  set.archiviata = Boolean(v.archiviata);
  return set;
}

function deleteSet_(id) {
  const v = trovaSerie_(id);
  if (!v) return false; // già eliminata
  v.sheet.deleteRow(v.rowNum);
  return true;
}

/** Elimina una sessione e tutte le sue serie (Log e Archivio). */
function deleteSession_(id) {
  id = String(id || '').trim();
  if (!id) throw new Error('ID della sessione mancante');
  let serie = 0;
  [logRows_(), archivioRows_()].forEach(t => {
    if (!t.sheet) return;
    const idx = [];
    t.rows.forEach((r, i) => { if (String(r[L.SESS]) === id) idx.push(i); });
    blocchi_(idx).reverse().forEach(b => t.sheet.deleteRows(b.start + 2, b.len));
    serie += idx.length;
  });
  const ses = sessioniRows_();
  const i = ses.rows.findIndex(r => String(r[0]) === id);
  if (i >= 0) ses.sheet.deleteRow(i + 2);
  return { deleted: i >= 0 || serie > 0, serie: serie };
}

/* ------------------------------------------------------------------ */
/* Storico                                                             */
/* ------------------------------------------------------------------ */

/** Una sessione con le sue serie, in ordine di esercizio e di serie. */
function session_(id) {
  id = String(id || '').trim();
  if (!id) throw new Error('ID della sessione mancante');
  const ses = sessioniRows_().rows.map(rowToSession_).find(s => s.id === id) || null;
  let rows = logRows_().rows.filter(r => String(r[L.SESS]) === id);
  if (!rows.length) rows = archivioRows_().rows.filter(r => String(r[L.SESS]) === id);
  const serie = rows.map(rowToSet_);
  serie.sort((a, b) => (num_(a.ordine) - num_(b.ordine)) || a.esercizio.localeCompare(b.esercizio) || a.n - b.n);
  return { session: ses, serie: serie };
}

/** Riepilogo di un gruppo di serie (le serie di riscaldamento non contano). doppi = doppiVolume_(). */
function riepilogo_(serie, doppi) {
  const valide = serie.filter(s => s.tipo !== 'riscaldamento');
  const esercizi = [];
  valide.forEach(s => { if (esercizi.indexOf(s.esercizio) < 0) esercizi.push(s.esercizio); });
  return {
    serie: valide.length,
    esercizi: esercizi,
    volume: Math.round(valide.reduce((t, s) => t + tot_(s) * s.rip * fattoreVolume_(s, doppi || {}), 0)),
  };
}

/** Elenco delle sessioni dalla più recente, con un riepilogo: { sessioni, totale }. */
function sessions_(limit, offset) {
  limit = Math.max(1, Math.min(200, num_(limit) || 30));
  offset = Math.max(0, num_(offset));
  const all = sessioniRows_().rows.map(rowToSession_).filter(s => s.id).sort(cmpSessioni_);
  const page = all.slice(offset, offset + limit);
  const bySess = {};
  const raccogli = rows => rows.forEach(r => {
    const id = String(r[L.SESS] || '');
    if (id) (bySess[id] = bySess[id] || []).push(rowToSet_(r));
  });
  raccogli(logRows_().rows);
  if (page.some(s => !bySess[s.id])) raccogli(archivioRows_().rows);
  const doppi = doppiVolume_();
  return {
    totale: all.length,
    sessioni: page.map(s => Object.assign({}, s, riepilogo_(bySess[s.id] || [], doppi))),
  };
}

/**
 * Storico di un esercizio: le sessioni in cui l'hai fatto (dalla più recente), ognuna con le sue serie.
 * Record, 1RM stimato e grafico li calcola l'app, che separa bilaterale e monolaterale e tiene conto
 * delle modifiche ancora in coda. mono (true/false) tiene solo le serie a un braccio/gamba o solo quelle a due.
 */
function history_(esercizio, limit, mono) {
  const k = key_(esercizio);
  if (!k) throw new Error('Esercizio mancante');
  limit = Math.max(1, Math.min(500, num_(limit) || 50));
  const filtroMono = mono === undefined || mono === null || mono === '' ? null : si_(mono);
  const rows = archivioRows_().rows.concat(logRows_().rows)
    .filter(r => key_(r[L.ES]) === k && (filtroMono === null || si_(r[L.MONO]) === filtroMono));
  const gruppi = {};
  const ordine = [];
  rows.forEach(r => {
    const s = rowToSet_(r);
    const g = s.sessione || s.data;
    if (!gruppi[g]) { gruppi[g] = { sessione: s.sessione, data: s.data, giorno: s.giorno, serie: [] }; ordine.push(g); }
    gruppi[g].serie.push(s);
  });
  const sessioni = ordine.map(g => gruppi[g]);
  sessioni.forEach(x => x.serie.sort((a, b) => a.n - b.n));
  sessioni.sort((a, b) => (a.data < b.data ? 1 : a.data > b.data ? -1 : 0));
  return {
    esercizio: rows.length ? String(rows[rows.length - 1][L.ES]) : String(esercizio),
    mono: filtroMono,
    totaleSessioni: sessioni.length,
    sessioni: sessioni.slice(0, limit),
  };
}

/**
 * Dati per la sezione Progressi dell'app (serie a settimana per gruppo muscolare, bilancio del bimestre):
 * tutte le serie e le sessioni dalla data dal (yyyy-MM-dd; di default 26 settimane fa), da Log e Archivio.
 * Le serie sono compatte: [id, data, sessione, esercizio, carico, rip, tipo, mono (0/1), peso corporeo (0 = no)].
 */
function stats_(dal) {
  let da = String(dal || '').trim();
  if (!da) {
    const d = new Date();
    d.setDate(d.getDate() - 26 * 7);
    da = fmtDate_(d);
  }
  parseDate_(da); // solleva un errore se non è una data
  const serie = [];
  archivioRows_().rows.concat(logRows_().rows).forEach(r => {
    if (!String(r[L.ES] || '').trim()) return;
    const s = rowToSet_(r);
    if (!s.data || s.data < da) return;
    serie.push([s.id, s.data, s.sessione, s.esercizio, s.carico, s.rip, s.tipo, s.mono ? 1 : 0, s.pc || 0]);
  });
  const sessioni = sessioniRows_().rows.map(rowToSession_)
    .filter(s => s.id && s.data && s.data >= da)
    .map(s => ({ id: s.id, data: s.data, programma: s.programma, giorno: s.giorno, inizio: s.inizio, fine: s.fine }));
  return { dal: da, serie: serie, sessioni: sessioni };
}

/* ------------------------------------------------------------------ */
/* Peso corporeo (dal foglio Turboanalisi dell'app della salute)       */
/* ------------------------------------------------------------------ */

const TA_MISURE = 'Misure'; // Turboanalisi: A Data, B Peso (kg), una riga al giorno
const PESO_CACHE_S = 300;

/** ID di un foglio Google da un ID o da un link incollato in Impostazioni. */
function idFoglio_(v) {
  const s = String(v || '').trim();
  const m = /\/d\/([-\w]{25,})/.exec(s);
  return m ? m[1] : /^[-\w]{25,}$/.test(s) ? s : '';
}

/** Le pesate di Turboanalisi, dalla più vecchia: [{ data: 'yyyy-MM-dd', kg }]. */
function pesate_(imp) {
  if (!imp.turboanalisi) throw new Error('Manca il foglio Turboanalisi in Impostazioni (B4)');
  let ss;
  try {
    ss = SpreadsheetApp.openById(imp.turboanalisi);
  } catch (err) {
    throw new Error('Non riesco ad aprire il foglio Turboanalisi: ' + ((err && err.message) || err));
  }
  const s = ss.getSheetByName(TA_MISURE);
  if (!s) throw new Error('Nel foglio Turboanalisi manca la scheda ' + TA_MISURE);
  const last = s.getLastRow();
  if (last < 2) return [];
  const out = [];
  s.getRange(2, 1, last - 1, 2).getValues().forEach(r => {
    const data = cellDate_(r[0]);
    const kg = numOrNull_(r[1]);
    if (/^\d{4}-\d{2}-\d{2}$/.test(data) && kg > 0) out.push({ data: data, kg: kg });
  });
  return out.sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : 0));
}

/** Peso del giorno: l'ultima pesata fino a quella data; prima della prima pesata, la prima. */
function pesoAl_(pesate, data) {
  let p = null;
  pesate.forEach(x => { if (x.data <= data) p = x; });
  return p || pesate[0] || null;
}

/**
 * Peso corporeo attuale (l'ultima pesata): { kg, data } oppure { kg: null, errore }.
 * Tenuto in cache qualche minuto: aprire l'altro foglio costa.
 */
function pesoCorporeo_(imp) {
  const cache = CacheService.getScriptCache();
  const k = 'peso|' + imp.turboanalisi;
  const c = cache.get(k);
  if (c) return JSON.parse(c);
  let out;
  try {
    const p = pesate_(imp);
    const u = p[p.length - 1];
    out = u ? { kg: u.kg, data: u.data } : { kg: null, errore: 'Nessuna pesata in Turboanalisi' };
  } catch (err) {
    return { kg: null, errore: String((err && err.message) || err) };
  }
  cache.put(k, JSON.stringify(out), PESO_CACHE_S);
  return out;
}

/** Esercizi a corpo libero (attrezzo "Corpo libero"): { chiave: true }. */
function corpoLibero_() {
  const s = sheet_(SH.ESERCIZI);
  const last = lastRow_(s);
  const out = {};
  if (last < 2) return out;
  s.getRange(2, 1, last - 1, 4).getValues().forEach(r => {
    if (String(r[0]).trim() && key_(r[3]) === CORPO_LIBERO) out[key_(r[0])] = true;
  });
  return out;
}

/**
 * Un esercizio è diventato a corpo libero (on) o non lo è più: nelle sue serie già registrate
 * (Log, Archivio, Valori di partenza) scrivo il peso corporeo di quel giorno, o lo tolgo.
 */
function pesoSerie_(nome, on, imp) {
  const k = key_(nome);
  let pesate = null;
  if (on) {
    try { pesate = pesate_(imp); } catch (err) { pesate = []; }
    if (!pesate.length) return; // senza pesate le serie restano col solo carico
  }
  [sheet_(SH.LOG), ss_().getSheetByName(SH.ARCHIVIO), ss_().getSheetByName(SH.PARTENZA)].forEach(s => {
    if (!s || logCols_(s) <= L.PC) return;
    const t = righe_(s, logCols_);
    if (!t.rows.length) return;
    let cambiate = false;
    const col = t.rows.map(r => {
      if (key_(r[L.ES]) !== k) return [r[L.PC]];
      cambiate = true;
      if (!on) return [''];
      if (num_(r[L.PC]) > 0) return [r[L.PC]];
      const p = pesoAl_(pesate, cellDate_(r[L.DATA]));
      return [p ? p.kg : ''];
    });
    if (cambiate) s.getRange(2, L.PC + 1, col.length, 1).setValues(col);
  });
}

/* ------------------------------------------------------------------ */
/* Backup settimanale                                                  */
/* ------------------------------------------------------------------ */

const BACKUP_CARTELLA = 'Backup Scheda allenamento';
const BACKUP_TENUTI = 8; // le copie più vecchie finiscono nel cestino di Drive (recuperabili per 30 giorni)

/**
 * Attiva il backup automatico (esegui una volta dall'editor): ogni lunedì tra le 3 e le 4 di notte
 * una copia del foglio finisce nella cartella "Backup Scheda allenamento", accanto al foglio.
 * Fa subito anche il primo backup. Rieseguirla non crea doppioni del trigger.
 */
function installaBackup() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'backupSettimanale')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('backupSettimanale').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(3).create();
  PropertiesService.getScriptProperties().setProperty('BACKUP_AUTO', 'sì');
  const b = withLock_(() => backup_());
  Logger.log('Backup automatico attivo (ogni lunedì notte). Primo backup: %s', b.nome);
}

/** Lo chiama il trigger settimanale. */
function backupSettimanale() {
  withLock_(() => backup_());
}

/**
 * Copia del foglio nella cartella dei backup (la crea se manca). Un backup dello stesso giorno
 * sostituisce quello di prima; oltre BACKUP_TENUTI copie le più vecchie vanno nel cestino.
 */
function backup_() {
  const ss = ss_();
  const file = DriveApp.getFileById(ss.getId());
  const parents = file.getParents();
  const parent = parents.hasNext() ? parents.next() : DriveApp.getRootFolder();
  const it = parent.getFoldersByName(BACKUP_CARTELLA);
  const folder = it.hasNext() ? it.next() : parent.createFolder(BACKUP_CARTELLA);
  const adesso = new Date();
  const prefisso = ss.getName() + ' - backup ';
  const nome = prefisso + fmtDate_(adesso);
  const copie = [];
  const fi = folder.getFiles();
  while (fi.hasNext()) {
    const f = fi.next();
    if (f.getName() === nome) f.setTrashed(true);
    else if (f.getName().indexOf(prefisso) === 0) copie.push(f);
  }
  const copia = file.makeCopy(nome, folder);
  copie.sort((a, b) => b.getDateCreated().getTime() - a.getDateCreated().getTime());
  copie.slice(BACKUP_TENUTI - 1).forEach(f => f.setTrashed(true));
  const quando = Utilities.formatDate(adesso, tz_(), 'yyyy-MM-dd HH:mm');
  PropertiesService.getScriptProperties().setProperty('BACKUP_ULTIMO', quando);
  return { quando: quando, nome: nome, cartella: BACKUP_CARTELLA, url: copia.getUrl(), automatico: backupAttivo_() };
}

/** Il trigger settimanale è stato installato (lo segna installaBackup). */
function backupAttivo_() {
  return PropertiesService.getScriptProperties().getProperty('BACKUP_AUTO') === 'sì';
}

/** Per le Impostazioni dell'app: { quando: 'yyyy-MM-dd HH:mm' o '', automatico }. */
function ultimoBackup_() {
  return { quando: PropertiesService.getScriptProperties().getProperty('BACKUP_ULTIMO') || '', automatico: backupAttivo_() };
}

/* ------------------------------------------------------------------ */
/* Esercizi                                                            */
/* ------------------------------------------------------------------ */

/**
 * Crea o modifica un esercizio: { nome, gruppo, attrezzo, passo, monoBi, note, secondari, volumeDoppio, nuovo }.
 * volumeDoppio: true / false / null (null = di base: doppio con i manubri), colonna M.
 * (monolaterale è il vecchio nome di monoBi: stessa colonna F, vale ancora.)
 * Con nuovo = true rifiuta un nome già usato (senza, un nome esistente viene aggiornato).
 * Con vecchioNome diverso da nome lo rinomina anche in Programma, Log e Archivio
 * (le serie registrate tengono i loro valori). I campi non mandati restano com'erano.
 * Scrive solo A:B, D:G, L e M: C, H:K e N sono formule.
 */
function saveExercise_(vecchioNome, e) {
  const imp = impostazioni_();
  const es = esercizi_(imp);
  const nome = nome_(e.nome || vecchioNome);
  const cur = es.byKey[key_(vecchioNome || nome)] || null;
  if (cur && key_(nome) !== key_(cur.nome) && es.byKey[key_(nome)]) throw new Error('Esiste già un esercizio chiamato ' + nome);
  if (cur && e.nuovo && !vecchioNome) throw new Error('Esiste già un esercizio chiamato ' + cur.nome);
  const prev = cur || { gruppo: '', attrezzo: '', passoProprio: null, monoBi: false, note: '', secondari: [], volumeDoppio: null };
  const mb = e.monoBi !== undefined ? e.monoBi : e.monolaterale;
  const v = {
    gruppo: e.gruppo !== undefined ? String(e.gruppo || '').trim() : prev.gruppo,
    attrezzo: e.attrezzo !== undefined ? String(e.attrezzo || '').trim() : prev.attrezzo,
    passo: e.passo !== undefined ? numOrNull_(e.passo) : prev.passoProprio,
    monoBi: mb !== undefined ? si_(mb) : prev.monoBi,
    note: e.note !== undefined ? String(e.note || '').trim() : prev.note,
    secondari: e.secondari !== undefined ? codici_(e.secondari) : prev.secondari || [],
    volumeDoppio: e.volumeDoppio !== undefined ? doppio_(e.volumeDoppio) : prev.volumeDoppio === undefined ? null : prev.volumeDoppio,
  };
  if (v.passo !== null && v.passo <= 0) v.passo = null;
  const s = es.sheet;
  let rowNum;
  if (cur) {
    rowNum = cur.row;
  } else {
    rowNum = lastRow_(s) + 1;
    ensureRows_(s, rowNum);
  }
  s.getRange(rowNum, 1, 1, 2).setValues([[txt_(nome), txt_(v.gruppo)]]);
  s.getRange(rowNum, 4, 1, 4).setValues([[txt_(v.attrezzo), v.passo === null ? '' : v.passo, v.monoBi ? 'sì' : '', txt_(v.note)]]);
  if (esCols_(s) > ES_SEC) s.getRange(rowNum, ES_SEC + 1).setValue(txt_(v.secondari.join(', ')));
  if (esCols_(s) > ES_DOPPIO) s.getRange(rowNum, ES_DOPPIO + 1).setValue(v.volumeDoppio === null ? '' : v.volumeDoppio ? 'sì' : 'no');
  if (cur && nome !== cur.nome) rinomina_(cur.nome, nome);
  // diventato (o non più) a corpo libero: riempio (o tolgo) il peso corporeo delle serie già registrate
  const eraCl = Boolean(cur) && key_(cur.attrezzo) === CORPO_LIBERO;
  const ora = key_(v.attrezzo) === CORPO_LIBERO;
  if (cur && eraCl !== ora) pesoSerie_(nome, ora, imp);
  const out = esercizioDaRiga_([nome, v.gruppo, '', v.attrezzo, v.passo, v.monoBi, v.note, cur ? cur.ultimaData : '', '', '', '', v.secondari, v.volumeDoppio], imp);
  out.ultimaData = cur ? cur.ultimaData : '';
  return out;
}

/** Sostituisce il nome di un esercizio nelle celle che lo contengono per intero. */
function rinomina_(vecchio, nuovo) {
  const sostituisci = (s, col) => {
    const last = s ? lastRow_(s) : 1;
    if (last < 2) return;
    s.getRange(2, col, last - 1, 1).createTextFinder(vecchio).matchEntireCell(true).replaceAllWith(nuovo);
  };
  sostituisci(sheet_(SH.PROGRAMMA), 4);
  sostituisci(sheet_(SH.LOG), L.ES + 1);
  sostituisci(ss_().getSheetByName(SH.ARCHIVIO), L.ES + 1);
  sostituisci(ss_().getSheetByName(SH.PARTENZA), L.ES + 1);
}

/** Elimina un esercizio dal database. Le serie già registrate restano nel Log. */
function deleteExercise_(nome) {
  const k = key_(nome);
  if (!k) throw new Error('Nome mancante');
  const usi = programma_().filter(p => key_(p.esercizio) === k);
  if (usi.length) {
    throw new Error('È ancora nel programma ' + usi[0].programma + ', ' + usi[0].giorno + ': toglilo prima da lì');
  }
  const es = esercizi_(impostazioni_());
  const cur = es.byKey[k];
  if (!cur) return false; // già eliminato
  if (es.sheet.getMaxRows() - 1 <= 1) es.sheet.insertRowsAfter(es.sheet.getMaxRows(), 1); // non si può togliere l'ultima riga libera
  es.sheet.deleteRow(cur.row);
  return true;
}

/* ------------------------------------------------------------------ */
/* Programma                                                           */
/* ------------------------------------------------------------------ */

/**
 * Sostituisce gli esercizi di uno o più giorni di un programma:
 * giorni = { 'Pull 1': [{ esercizio, serie, drop, ripMin, ripMax, recupero, note }, ...] }.
 * L'ordine è quello della lista. Così un solo comando copre aggiunte, modifiche,
 * eliminazioni, riordino e spostamenti tra giorni (si mandano entrambi i giorni).
 * Un programma nuovo viene aggiunto in Impostazioni; un esercizio nuovo in Esercizi.
 * Restituisce il programma completo, riordinato come nel foglio.
 */
function saveProgram_(codice, giorni, descrizione) {
  codice = String(codice || '').trim();
  if (!codice) throw new Error('Programma mancante');
  if (/^[=+\-@]/.test(codice)) throw new Error('Codice del programma non valido');
  const nomiGiorni = Object.keys(giorni || {});
  const conDescrizione = descrizione !== undefined && descrizione !== null;
  if (!nomiGiorni.length && !conDescrizione) throw new Error('Nessun giorno da salvare');
  const imp = impostazioni_();

  // programma nuovo → Impostazioni D:E; per uno esistente aggiorno la descrizione, se mandata
  const iProg = imp.programmi.findIndex(p => p.codice === codice);
  if (iProg < 0) {
    const r = imp.programmi.length + 2;
    if (r > imp.sheet.getMaxRows()) imp.sheet.insertRowsAfter(imp.sheet.getMaxRows(), r - imp.sheet.getMaxRows());
    imp.sheet.getRange(r, 4, 1, 2).setValues([[txt_(codice), txt_(descrizione || '')]]);
    imp.programmi.push({ codice: codice, descrizione: String(descrizione || '') });
  } else if (conDescrizione) {
    imp.sheet.getRange(iProg + 2, 5).setValue(txt_(descrizione));
  }
  if (!nomiGiorni.length) return programma_();

  // esercizi nuovi → Esercizi (solo il nome; il resto si completa dopo)
  const es = esercizi_(imp);
  const nuovi = [];
  nomiGiorni.forEach(g => (giorni[g] || []).forEach(it => {
    const n = nome_(it && it.esercizio);
    if (!es.byKey[key_(n)] && !nuovi.some(x => key_(x) === key_(n))) nuovi.push(n);
  }));
  if (nuovi.length) {
    const start = lastRow_(es.sheet) + 1;
    ensureRows_(es.sheet, start + nuovi.length - 1);
    es.sheet.getRange(start, 1, nuovi.length, 1).setValues(nuovi.map(n => [txt_(n)]));
  }
  const nomeCanonico = n => (es.byKey[key_(n)] ? es.byKey[key_(n)].nome : nome_(n));

  const p = programmaRows_();
  const keep = p.rows.filter(r => !(String(r[0]).trim() === codice && nomiGiorni.indexOf(String(r[1]).trim()) >= 0));
  const add = [];
  nomiGiorni.forEach(g => (giorni[g] || []).forEach((it, i) => {
    const serie = num_(it.serie) || 3;
    const ripMin = numOrNull_(it.ripMin);
    const ripMax = numOrNull_(it.ripMax);
    const rec = numOrNull_(it.recupero);
    add.push([codice, g, i + 1, nomeCanonico(it.esercizio), serie, si_(it.drop) ? 'sì' : '',
      ripMin === null ? '' : ripMin, ripMax === null ? '' : ripMax, rec === null ? '' : rec, String(it.note || '').trim(),
      si_(it.mono) ? 'sì' : '']);
  }));
  const pIdx = c => { const i = imp.programmi.findIndex(x => x.codice === c); return i < 0 ? 999 : i; };
  const gIdx = g => { const i = imp.giorni.indexOf(g); return i < 0 ? 999 : i; };
  const cols = progCols_(p.sheet);
  const rows = keep.concat(add).map(r => r.slice(0, cols));
  rows.sort((a, b) => (pIdx(String(a[0]).trim()) - pIdx(String(b[0]).trim()))
    || (gIdx(String(a[1]).trim()) - gIdx(String(b[1]).trim()))
    || String(a[1]).localeCompare(String(b[1]))
    || (num_(a[2]) - num_(b[2])));
  scriviProgramma_(p.sheet, rows);
  return rows.map(rigaProgramma_);
}

/** Riscrive la scheda Programma e toglie le righe in più, lasciandone una libera in fondo. */
function scriviProgramma_(s, rows) {
  const out = rows.map(r => r.map((v, i) => (i === 0 || i === 1 || i === 3 || i === 9 ? txt_(v) : v)));
  const oldLast = lastRow_(s);
  ensureRows_(s, out.length + 2);
  const cols = progCols_(s);
  if (out.length) s.getRange(2, 1, out.length, cols).setValues(out);
  const firstFree = out.length + 2;
  if (oldLast >= firstFree) s.getRange(firstFree, 1, oldLast - firstFree + 1, cols).clearContent();
  const extra = s.getMaxRows() - firstFree;
  if (extra > 0) s.deleteRows(firstFree + 1, extra);
}

/**
 * Elimina un programma: le sue righe in Programma e la sua riga in Impostazioni D:E.
 * Non il programma attivo. Le serie e le sessioni già registrate restano.
 */
function deleteProgram_(codice) {
  codice = String(codice || '').trim();
  if (!codice) throw new Error('Programma mancante');
  const imp = impostazioni_();
  if (codice === imp.programmaAttivo) throw new Error('È il programma attivo: prima attivane un altro');
  const i = imp.programmi.findIndex(p => p.codice === codice);
  const p = programmaRows_();
  const keep = p.rows.filter(r => String(r[0]).trim() !== codice);
  const tolte = p.rows.length - keep.length;
  if (tolte) scriviProgramma_(p.sheet, keep);
  if (i < 0) return tolte > 0;
  // riscrivo l'elenco dei programmi senza buchi
  const resto = imp.programmi.filter(x => x.codice !== codice).map(x => [txt_(x.codice), txt_(x.descrizione)]);
  if (resto.length) imp.sheet.getRange(2, 4, resto.length, 2).setValues(resto);
  imp.sheet.getRange(resto.length + 2, 4, 1, 2).clearContent();
  return true;
}

/* ------------------------------------------------------------------ */
/* Impostazioni                                                        */
/* ------------------------------------------------------------------ */

/** { programmaAttivo?, recupero? } → Impostazioni B2 e B3. */
function setSettings_(req) {
  const imp = impostazioni_();
  if (req.programmaAttivo !== undefined) {
    const c = String(req.programmaAttivo || '').trim();
    if (!imp.programmi.some(p => p.codice === c)) throw new Error('Programma sconosciuto: ' + c);
    imp.sheet.getRange('B2').setValue(c);
    imp.programmaAttivo = c;
  }
  if (req.recupero !== undefined) {
    const r = num_(req.recupero);
    if (r <= 0 || r > 1800) throw new Error('Recupero non valido: ' + req.recupero);
    imp.sheet.getRange('B3').setValue(r);
    imp.recupero = r;
  }
  if (req.volumi && typeof req.volumi === 'object') setVolumi_(imp, req.volumi);
  if (Array.isArray(req.attrezzi)) setAttrezzi_(imp, req.attrezzi);
  return { programmaAttivo: imp.programmaAttivo, recupero: imp.recupero };
}

/**
 * Passo predefinito e peso del bilanciere per attrezzo: [{ nome, passo, barra }] → Impostazioni M e N.
 * Solo gli attrezzi che ci sono già (L); un campo non mandato resta com'era.
 */
function setAttrezzi_(imp, list) {
  const s = imp.sheet;
  const last = Math.max(s.getLastRow(), 2);
  const nomi = s.getRange(2, 12, last - 1, 1).getValues().map(r => key_(r[0]));
  list.forEach(a => {
    const i = nomi.indexOf(key_(a && a.nome));
    if (i < 0) throw new Error('Attrezzo sconosciuto: ' + (a && a.nome));
    const row = i + 2;
    const num = (v, nome) => {
      const n = numOrNull_(v);
      if (n !== null && n < 0) throw new Error(nome + ' negativo per ' + a.nome);
      return n === null || n === 0 && nome === 'Passo' ? '' : n;
    };
    if (a.passo !== undefined) s.getRange(row, 13).setValue(num(a.passo, 'Passo'));
    if (a.barra !== undefined) {
      if (imp.layout.barra < 0) throw new Error('Nel foglio manca la colonna "' + IMP_BARRA + '" in Impostazioni');
      s.getRange(row, imp.layout.barra + 1).setValue(num(a.barra, 'Bilanciere'));
    }
  });
}

/**
 * Serie a settimana per gruppo: { codice: { min, max } } → tabella in Impostazioni (trovata dall'intestazione).
 * Aggiorna la riga del gruppo (o ne aggiunge una in fondo alla tabella); il nome è una formula e non si tocca.
 */
function setVolumi_(imp, volumi) {
  const s = imp.sheet;
  if (imp.layout.volMin < 0) throw new Error('Nel foglio manca la tabella "' + IMP_VOL_MIN + '" in Impostazioni');
  const IMP_VOL = imp.layout.volCod;
  const last = Math.max(s.getLastRow(), 2);
  const codici = s.getRange(2, IMP_VOL + 1, last - 1, 1).getValues().map(r => key_(r[0]));
  let fine = codici.reduce((m, c, i) => (c ? i + 2 : m), 1);
  Object.keys(volumi).forEach(c => {
    const f = volumi[c] || {};
    const min = numOrNull_(f.min), max = numOrNull_(f.max);
    if ((min !== null && min < 0) || (max !== null && max < 0) || (min !== null && max !== null && min > max)) {
      throw new Error('Fascia non valida per ' + c);
    }
    let row = codici.indexOf(key_(c)) + 2;
    if (row < 2) {
      row = ++fine;
      if (row > s.getMaxRows()) s.insertRowsAfter(s.getMaxRows(), row - s.getMaxRows());
      s.getRange(row, IMP_VOL + 1).setValue(txt_(c));
    }
    s.getRange(row, IMP_VOL + 3, 1, 2).setValues([[min === null ? '' : min, max === null ? '' : max]]);
  });
}

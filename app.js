// Gym Tracker - PWA collegata al foglio Google tramite Apps Script.
// Nessuna dipendenza: lo stato vive in localStorage e nel foglio.

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

/* ------------------------------------------------------------------ */
/* Storage                                                             */
/* ------------------------------------------------------------------ */

const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem('gt:' + key);
      return v === null ? fallback : JSON.parse(v);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem('gt:' + key, JSON.stringify(value)); } catch { /* quota o modalità privata */ }
  },
};

/* ------------------------------------------------------------------ */
/* Stato                                                               */
/* ------------------------------------------------------------------ */

const APP_VERSION = '2026-12-11.1';
const PASSO_DEF = 2.5;   // passo del carico se l'esercizio e il suo attrezzo non ne hanno uno
const RECUPERO_DEF = 120;
const BOOT_MAX_AGE = 10 * 60 * 1000; // ricarico il programma dal foglio se è più vecchio di 10 minuti
const API_TIMEOUT = 45 * 1000; // oltre, la chiamata si considera persa e l'operazione resta in coda
const STALE_AFTER = 4 * 60 * 60 * 1000; // un allenamento senza serie da 4 ore, di un altro giorno, si chiude da solo
const DISCHI_DEF = [25, 20, 15, 10, 5, 2.5, 1.25]; // dischi della palestra (ce ne sono quante coppie servono)
const DISCHI_TUTTI = [25, 20, 15, 10, 5, 2.5, 2, 1.25, 1, 0.5];
const BARRA_DEF = { 'bilanciere': 20, 'bilanciere ez': 10 }; // peso del bilanciere per attrezzo
const STATS_MAX_AGE = 5 * 60 * 1000;
const STATS_SETTIMANE = 26; // i Progressi leggono le ultime 26 settimane
// serie a settimana per gruppo muscolare: fascia di riferimento se nel foglio (Impostazioni O:R) non c'è
const VOL_DEF = { S: [10, 20], RD: [10, 22], T: [4, 12], Bi: [8, 16], P: [10, 20], FD: [0, 8], SD: [10, 22], Tr: [8, 16], A: [4, 8], Q: [10, 20], Hs: [8, 16], G: [8, 16], Pl: [8, 16] };
const VOL_ALTRO = [10, 20];

const state = {
  cfg: store.get('cfg', { url: '', token: '' }),
  boot: store.get('boot', null),     // risposta di bootstrap: programma, esercizi, ultime serie…
  bootAt: store.get('bootAt', 0),
  cur: store.get('cur', null),       // allenamento in corso
  sets: store.get('sets', []),       // serie dell'allenamento in corso (anche quelle già nel foglio)
  outbox: store.get('outbox', []),   // modifiche da mandare al foglio
  recent: store.get('recent', null), // ultime sessioni (Storico)
  timer: store.get('timer', null),   // recupero: { end, total, label }
  view: 'workout',
  dbTab: store.get('dbTab', 'ex'), // Database: 'ex' esercizi, 'prog' programmi
  histTab: store.get('histTab', 'sess'), // Storico: 'sess' allenamenti, 'ex' esercizi, 'prog' progressi
  dischi: store.get('dischi', { dischi: DISCHI_DEF, barre: {} }), // calcolo dei dischi: dischi che hai, bilanciere per esercizio
  stats: store.get('stats', null),   // Progressi: { at, dal, serie, sessioni } dal foglio
  statsError: '',
  progWeek: 0,   // settimana mostrata nei Progressi: 0 = questa, 1 = la scorsa…
  progBlock: null, // bimestre mostrato nel bilancio: id del blocco (programma|prima data)
  recentTotal: 0,
  recentAt: 0,
  bootStale: false, // da rileggere dal foglio appena la coda è vuota (modifiche dallo storico, ricarica rimandata)
  opSeq: 0,         // cresce a ogni modifica messa in coda: una lettura partita prima non deve sovrascriverla
  dbCat: '',
  inflight: null,
  syncing: false,
  loading: false,
  bootError: '',
};

/* ------------------------------------------------------------------ */
/* Utilità                                                             */
/* ------------------------------------------------------------------ */

function pad(n) { return String(n).padStart(2, '0'); }
function dateStr(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function todayStr() { return dateStr(new Date()); }
function parseDate(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
function nowTime() { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function norm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim(); }
function uid() { return crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2); }
/** Numero senza decimali inutili: 42,5 · 7 · 1,25. */
function fmtN(n) { return (Number(n) || 0).toLocaleString('it-IT', { maximumFractionDigits: 2 }); }
/** Numero scritto dall'utente, anche con la virgola. */
function numIn(v) { const n = Number(String(v ?? '').trim().replace(',', '.')); return isFinite(n) ? n : 0; }
function rq(n) { return Math.round((n || 0) * 100) / 100; }
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtSec(s) { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${pad(s % 60)}`; }
/** Data relativa breve: oggi, ieri, 3 g fa, 27 nov. */
function relDay(s) {
  if (!s) return 'mai';
  const days = Math.round((parseDate(todayStr()) - parseDate(s)) / 86400000);
  if (days === 0) return 'oggi';
  if (days === 1) return 'ieri';
  if (days > 1 && days < 7) return `${days} g fa`;
  return shortDay(s);
}
/** 27 nov. */
function shortDay(s) { return parseDate(s).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }); }
/** Filtro di ricerca: tutte le parole cercate devono comparire nel testo (maiuscole e accenti non contano). */
function cerca(q) {
  const words = norm(q).split(' ').filter(Boolean);
  return text => words.every(w => norm(text).includes(w));
}
function prettyDate(s) {
  const r = relDay(s);
  if (r === 'oggi' || r === 'ieri') return r.charAt(0).toUpperCase() + r.slice(1);
  return parseDate(s).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short' });
}

let toastTimer, toastFade;
/** Nasconde l'avviso con una rapida dissolvenza. */
function hideToast() {
  const t = $('#toast');
  clearTimeout(toastTimer);
  if (t.hidden) return;
  t.classList.add('out');
  clearTimeout(toastFade);
  toastFade = setTimeout(() => { t.hidden = true; t.classList.remove('out'); }, 250);
}
function toast(msg, action) {
  const t = $('#toast');
  clearTimeout(toastFade);
  t.classList.remove('out');
  t.innerHTML = esc(msg) + (action ? ` <button>${esc(action.label)}</button>` : '');
  t.hidden = false;
  if (action) $('button', t).onclick = () => { hideToast(); action.fn(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 5000 : 2800);
}

/* ------------------------------------------------------------------ */
/* Dati del programma                                                  */
/* ------------------------------------------------------------------ */

function boot() { return state.boot || { impostazioni: {}, programmi: [], giorni: [], esercizi: [], programma: [], ultime: {}, giorniUltimi: {} }; }
function activeProgram() { return boot().impostazioni.programmaAttivo || (boot().programmi[0] || {}).codice || ''; }
function recuperoDef() { return Number(boot().impostazioni.recupero) || RECUPERO_DEF; }
function exOf(nome) { return boot().esercizi.find(e => norm(e.nome) === norm(nome)) || null; }
function passoOf(nome) { const e = exOf(nome); return (e && e.passo) || PASSO_DEF; }
/** Esercizio a corpo libero (attrezzo "Corpo libero"): il peso sollevato è il peso corporeo più il carico in più. */
function isCL(nome) { const e = exOf(nome); return Boolean(e && norm(e.attrezzo) === 'corpo libero'); }
/** Peso corporeo attuale: l'ultima pesata di Turboanalisi, letta dallo script ({ kg, data } o { errore }). */
function pesoCorporeo() { const p = boot().pesoCorporeo; return p && p.kg > 0 ? p.kg : null; }
/** Peso sollevato da una serie: il carico più il peso corporeo, se registrato (corpo libero). */
function tot(x) { return rq((Number(x.carico) || 0) + (Number(x.pc) || 0)); }
/** Peso corporeo di una riga dell'allenamento: quello registrato, o per le serie da fare quello attuale. */
function pcOf(s, set) { return set.pc > 0 ? set.pc : isCL(s.nome) ? pesoCorporeo() : null; }
/** Esercizio che si fa sia a due lati sia a uno: solo lui ha il selettore Bilaterale | Monolaterale. */
function monoBi(nome) { const e = exOf(nome); return Boolean(e && e.monoBi); }
/*
 * Volume di una serie = peso sollevato × rip × fattore. Il fattore è 2 (contano entrambi i lati) per le serie
 * monolaterali e per le serie degli esercizi a volume doppio: di base quelli con i manubri; un esercizio a
 * lateralità vincolata può sceglierlo (volumeDoppio: true / false, null = di base). Come lo script.
 */
function volDoppioDef(attrezzo) { return norm(attrezzo) === 'manubri'; }
function volDoppio(e) {
  if (!e) return false;
  return e.monoBi || e.volumeDoppio === null || e.volumeDoppio === undefined ? volDoppioDef(e.attrezzo) : Boolean(e.volumeDoppio);
}
function volSerie(s) { return tot(s) * s.rip * (s.mono || volDoppio(exOf(s.esercizio)) ? 2 : 1); }
/** Volume di un gruppo di serie già senza riscaldamento, arrotondato al kg. */
function volumeOf(valide) { return Math.round(valide.reduce((t, s) => t + volSerie(s), 0)); }
/** Variante con cui parte quando lo aggiungi a un giorno o per oggi: l'ultima che hai fatto, altrimenti bilaterale. */
function monoDef(nome) {
  if (!monoBi(nome)) return false;
  const u = boot().ultime, b = u[vk(nome, false)], m = u[vk(nome, true)];
  return Boolean(m && (!b || m.data > b.data));
}
/** Selettore Bilaterale | Monolaterale, uguale in ogni scheda. ro = solo da leggere (card dell'allenamento). */
function monoSeg(id, mono, ro = false) {
  const b = (m, t) => (ro
    ? `<span data-m="${m}" class="${Boolean(m) === Boolean(mono) ? 'on' : ''}">${t}</span>`
    : `<button type="button" data-m="${m}" class="${Boolean(m) === Boolean(mono) ? 'on' : ''}">${t}</button>`);
  return `<div class="seg mono-seg${ro ? ' ro' : ''}${mono ? ' is-mono' : ''}"${id ? ` id="${id}"` : ''}${ro ? ' aria-label="' + (mono ? 'Monolaterale' : 'Bilaterale') + '"' : ''}>${b(0, 'Bilaterale')}${b(1, 'Monolaterale')}</div>`;
}
/** Collega un selettore: onChange(mono) a ogni cambio. Restituisce la lettura del valore. */
function bindMonoSeg(el, onChange) {
  $$('button', el).forEach(b => {
    b.onclick = () => {
      $$('button', el).forEach(x => x.classList.toggle('on', x === b));
      el.classList.toggle('is-mono', b.dataset.m === '1');
      if (onChange) onChange(b.dataset.m === '1');
    };
  });
  return () => Boolean($('button[data-m="1"]', el).classList.contains('on'));
}
/** Chiave delle "ultime volte": a un braccio/gamba e a due sono separate, i carichi non si confrontano. */
function vk(nome, mono) { return norm(nome) + (mono ? '|mono' : ''); }
function planOf(programma, giorno) {
  return boot().programma.filter(p => p.programma === programma && p.giorno === giorno).sort((a, b) => a.ordine - b.ordine);
}
function saveBoot() { store.set('boot', state.boot); store.set('bootAt', state.bootAt); }

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

const pausa = ms => new Promise(r => { setTimeout(r, ms); });
/** Aspetta che finiscano la lettura dal foglio e l'invio della coda già in corso. */
async function attendi() { while (state.loading || state.syncing) await pausa(150); }

/**
 * Pulsante che fa partire un aggiornamento: finché dura mostra una rotella e il testo "testo".
 * Resta così almeno mezzo secondo, perché si veda anche quando la risposta è immediata; altri tocchi non fanno nulla.
 */
async function conRotella(btn, testo, fn) {
  if (btn.classList.contains('busy')) return;
  const prima = btn.textContent;
  btn.classList.add('busy');
  btn.setAttribute('aria-busy', 'true');
  btn.textContent = testo;
  try {
    await Promise.all([fn(), pausa(500)]);
  } finally {
    btn.classList.remove('busy');
    btn.removeAttribute('aria-busy');
    btn.textContent = prima;
  }
}

function configured() { return Boolean(state.cfg.url && state.cfg.token); }

/** Chiamata allo script. Sempre in POST, anche per le letture: così il token non finisce mai in un URL. */
async function api(action, body = {}) {
  // con la rete della palestra una richiesta può restare appesa per minuti: oltre API_TIMEOUT la considero persa
  // (errore passeggero: l'operazione resta in coda; le scritture sono idempotenti, ripeterle non crea doppioni)
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT);
  try {
    const res = await fetch(state.cfg.url, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // niente preflight CORS
      body: JSON.stringify({ ...body, action, token: state.cfg.token }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    let data;
    // pagina non JSON (quota, login Google, URL sbagliato): errore passeggero, la coda non si svuota
    try { data = await res.json(); } catch (err) {
      if (ctrl.signal.aborted) throw err;
      throw new Error('Risposta non valida dallo script (URL corretto?)');
    }
    if (!data.ok) throw new ServerError(data.error || 'Errore sconosciuto', Boolean(data.retry));
    return data;
  } catch (err) {
    if (ctrl.signal.aborted) throw new Error('Lo script non risponde (rete lenta?)');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Errore restituito dallo script. retry = errore passeggero: l'operazione resta in coda. */
class ServerError extends Error {
  constructor(msg, retry = false) { super(msg); this.retry = retry; }
}

/** Ricarica programma, esercizi e ultime serie dal foglio. */
async function loadBoot(showToast = false) {
  if (!configured() || state.loading) return;
  // il foglio non ha ancora le modifiche in coda: rileggerlo ora le farebbe sparire dal telefono.
  // Lo rileggo appena la coda si svuota (vedi flush).
  if (state.boot && state.outbox.length) {
    state.bootStale = true;
    if (showToast) toast('Prima invio le modifiche in coda, poi aggiorno dal foglio');
    flush();
    return;
  }
  state.loading = true;
  const seq = state.opSeq;
  try {
    const data = await api('bootstrap');
    // una modifica fatta mentre leggevo non è nella risposta: la scarto e rileggo dopo averla inviata
    if (state.boot && state.opSeq !== seq) { state.bootStale = true; return; }
    state.boot = data;
    state.bootAt = Date.now();
    state.bootError = '';
    if (!state.recent) state.recent = data.sessioniRecenti || [];
    saveBoot();
    // l'allenamento in corso tiene le sue "ultime volte": non devono diventare le serie di oggi
    if (showToast) toast('Programma aggiornato dal foglio');
  } catch (err) {
    state.bootError = err.message;
    if (showToast || !state.boot) toast('Non riesco a leggere il foglio: ' + err.message);
  } finally {
    state.loading = false;
    if (state.bootStale) flush(); // la rilettura rimandata parte da lì, a coda vuota
    render();
  }
}

/* ------------------------------------------------------------------ */
/* Sincronizzazione                                                    */
/* ------------------------------------------------------------------ */

function saveOutbox() { store.set('outbox', state.outbox); updateSyncDot(); }
/** Un'operazione in coda che si può ancora fondere o togliere (non quella in invio). */
function free(o) { return !(state.inflight && state.inflight.includes(o)); }

function queue(op) {
  state.opSeq++;
  if (op.type === 'delete') {
    // gli aggiornamenti in coda di una serie che sparisce non servono più
    state.outbox = state.outbox.filter(o => !free(o) || !(o.type === 'update' && o.id === op.id));
    const add = state.outbox.find(o => free(o) && o.type === 'add' && o.set.id === op.id);
    if (add) { state.outbox = state.outbox.filter(o => o !== add); saveOutbox(); return; } // mai arrivata al foglio
  }
  if (op.type === 'update') {
    const add = state.outbox.find(o => free(o) && o.type === 'add' && o.set.id === op.id);
    if (add) { Object.assign(add.set, op.patch); saveOutbox(); return; }
    const prev = state.outbox.find(o => free(o) && o.type === 'update' && o.id === op.id);
    if (prev) { Object.assign(prev.patch, op.patch); saveOutbox(); return; }
  }
  if (op.type === 'session') {
    const prev = state.outbox.find(o => free(o) && o.type === 'session' && o.session.id === op.session.id);
    if (prev) { Object.assign(prev.session, op.session); saveOutbox(); return; }
  }
  if (op.type === 'program') {
    // conta solo l'ultima versione di ogni giorno dello stesso programma
    const prev = state.outbox.find(o => free(o) && o.type === 'program' && o.programma === op.programma);
    if (prev) {
      Object.assign(prev.giorni, op.giorni);
      if (op.descrizione !== undefined) prev.descrizione = op.descrizione;
      saveOutbox();
      return;
    }
  }
  if (op.type === 'settings') {
    const prev = state.outbox.find(o => free(o) && o.type === 'settings');
    if (prev) {
      const volumi = prev.patch.volumi && op.patch.volumi ? { ...prev.patch.volumi, ...op.patch.volumi } : null;
      const attrezzi = prev.patch.attrezzi && op.patch.attrezzi
        ? [...prev.patch.attrezzi.filter(a => !op.patch.attrezzi.some(b => norm(b.nome) === norm(a.nome))), ...op.patch.attrezzi] : null;
      Object.assign(prev.patch, op.patch);
      if (volumi) prev.patch.volumi = volumi;
      if (attrezzi) prev.patch.attrezzi = attrezzi;
      saveOutbox();
      return;
    }
  }
  state.outbox.push(op);
  saveOutbox();
}

async function flush() {
  if (state.syncing || !configured() || !state.outbox.length || !navigator.onLine) {
    updateSyncDot();
    rileggiSeServe();
    return;
  }
  state.syncing = true;
  updateSyncDot();
  const done = ops => { state.outbox = state.outbox.filter(o => !ops.includes(o)); saveOutbox(); };
  try {
    while (state.outbox.length) {
      const op = state.outbox[0];
      // le serie nuove in fila partono insieme: in palestra la rete è lenta
      let batch = [op];
      if (op.type === 'add') {
        batch = [];
        for (const o of state.outbox) { if (o.type !== 'add') break; batch.push(o); }
      }
      state.inflight = batch;
      try {
        if (op.type === 'add') await api('addSets', { sets: batch.map(o => o.set) });
        else if (op.type === 'update') await api('updateSet', { id: op.id, ...op.patch });
        else if (op.type === 'delete') await api('deleteSet', { id: op.id });
        else if (op.type === 'session') await api('saveSession', { session: op.session });
        else if (op.type === 'settings') await api('setSettings', op.patch);
        else if (op.type === 'exercise') await api('saveExercise', { vecchioNome: op.vecchioNome, esercizio: op.esercizio });
        else if (op.type === 'deleteExercise') await api('deleteExercise', { nome: op.nome });
        else if (op.type === 'program') await api('saveProgram', { programma: op.programma, giorni: op.giorni, descrizione: op.descrizione });
        else if (op.type === 'deleteProgram') await api('deleteProgram', { programma: op.programma });
        else if (op.type === 'deleteSession') await api('deleteSession', { id: op.id });
        if (op.type === 'add') batch.forEach(o => { const s = state.sets.find(x => x.id === o.set.id); if (s) s.synced = true; });
        done(batch);
        store.set('sets', state.sets);
      } catch (err) {
        if (err instanceof ServerError && !err.retry) {
          // il foglio ha rifiutato l'operazione: la scarto per non bloccare la coda
          done(batch);
          // un esercizio nuovo arrivato al foglio al tentativo precedente (risposta persa): è già a posto
          if (op.type === 'exercise' && op.esercizio.nuovo && /esiste già/i.test(err.message)) continue;
          if (/sconosciuta/i.test(err.message)) toast('Per salvare questa modifica serve la nuova versione dello script (Gestisci deployment, Nuova versione)');
          else if (!(op.type === 'update' && /non trovata/i.test(err.message))) toast('Non salvato nel foglio: ' + err.message);
        } else {
          // rete assente o errore passeggero: resta in coda e riparte da sola
          if (err instanceof ServerError) toast('Sincronizzazione in pausa: ' + err.message);
          break;
        }
      }
    }
  } finally {
    state.inflight = null;
    state.syncing = false;
    updateSyncDot();
    if (!rileggiSeServe() && !editing()) render();
  }
}

/** Rilettura dal foglio rimandata: parte quando la coda è vuota e nessun invio è in corso. */
/** Pulsante "Sincronizza ora": manda la coda, poi rilegge il foglio. */
async function rileggi() {
  if (!configured()) { toast('Prima collega lo script'); return; }
  await flush();
  await attendi();
  await loadBoot(true);
  await attendi();
}

function rileggiSeServe() {
  if (!state.bootStale || state.outbox.length || state.syncing || state.loading || !navigator.onLine) return false;
  state.bootStale = false;
  loadBoot();
  return true;
}

function updateSyncDot() {
  const dot = $('#syncDot');
  dot.className = 'sync-dot' + (!navigator.onLine ? ' offline' : state.outbox.length || state.syncing ? ' pending' : '');
  const qi = $('#queueInfo');
  if (qi) {
    qi.textContent = state.outbox.length
      ? `${state.outbox.length} modifiche in attesa di essere inviate al foglio.`
      : 'Tutto sincronizzato.';
  }
}

/** True mentre stai scrivendo in un campo: niente ridisegni che chiuderebbero la tastiera. */
function editing() {
  const a = document.activeElement;
  return Boolean(a && a.matches && a.matches('input, textarea, select'));
}

/* ------------------------------------------------------------------ */
/* Allenamento in corso                                                */
/* ------------------------------------------------------------------ */

function saveCur() { store.set('cur', state.cur); store.set('sets', state.sets); }
function curSets() { return state.cur ? state.sets.filter(s => s.sessione === state.cur.id) : []; }

/**
 * L'ultima volta di un esercizio per un programma: quella nello stesso programma (i range di ripetizioni
 * dei due bimestri possono essere diversi), altrimenti l'ultima in assoluto. Mai la sessione esclusa.
 */
function ultimaDi(k, programma, escludi) {
  const pp = (boot().ultimeProg || {})[programma] || {};
  const ok = u => u && u.sessione !== escludi;
  if (ok(pp[k])) return pp[k];
  return ok(boot().ultime[k]) ? boot().ultime[k] : null;
}
/** Copia delle "ultime volte" presa all'inizio: durante l'allenamento non devono diventare le serie di oggi. */
function snapshotLast(list, programma) {
  const out = {};
  const cur = state.cur;
  list.forEach(x => {
    const k = vk(x.nome, x.mono);
    const u = ultimaDi(k, programma || (cur && cur.programma), cur && cur.id);
    if (u) out[k] = u;
  });
  return out;
}

/** Copia dei record presa all'inizio: a fine allenamento dice quali hai battuto. */
function snapshotRec(list) {
  const out = {};
  list.forEach(x => {
    const k = vk(x.nome, x.mono);
    const r = (boot().record || {})[k];
    if (r && (!state.cur || (r.sessione !== state.cur.id && r.maxSessione !== state.cur.id))) out[k] = r;
  });
  return out;
}

/** Record di un esercizio senza le serie di oggi: la copia presa all'inizio, o quello del foglio. */
function recordDi(cur, k) {
  if (cur && cur.record && cur.record[k]) return cur.record[k];
  const r = (boot().record || {})[k];
  return r && (!cur || (r.sessione !== cur.id && r.maxSessione !== cur.id)) ? r : null;
}
/**
 * Record a R ripetizioni: il carico più alto sollevato per almeno R rip (85 × 7 vale anche come record a 5 e 6).
 * perRip = { rip: { carico, data, sessione } } (carico = peso sollevato). Restituisce { carico, rip, data } o null.
 */
function rmDa(perRip, R, escludi) {
  let best = null;
  Object.keys(perRip || {}).forEach(k => {
    const x = perRip[k], rip = Number(k);
    if (rip < R || !x || x.sessione === escludi) return;
    if (!best || x.carico > best.carico || (x.carico === best.carico && rip > best.rip)) best = { carico: x.carico, rip, data: x.data };
  });
  return best;
}
/** Carico più alto per ogni numero esatto di ripetizioni, da una lista di serie (riscaldamento escluso). */
function perRipDi(serie, data) {
  const out = {};
  serie.filter(x => x.tipo !== 'riscaldamento' && x.rip > 0 && tot(x) > 0).forEach(x => {
    const cur = out[x.rip];
    if (!cur || tot(x) > cur.carico) out[x.rip] = { carico: tot(x), data: x.data || data, sessione: x.sessione };
  });
  return out;
}

function startSession(giorno) {
  const programma = activeProgram();
  state.cur = {
    id: uid(), data: todayStr(), programma, giorno, inizio: '', lastAt: Date.now(),
    swaps: {}, extra: [], extraRows: {}, drafts: {}, ultime: {}, record: {},
  };
  const list = planOf(programma, giorno).map(p => ({ nome: p.esercizio, mono: p.mono }));
  state.cur.ultime = snapshotLast(list, programma);
  state.cur.record = snapshotRec(list.flatMap(x => [{ nome: x.nome, mono: false }, { nome: x.nome, mono: true }]));
  saveCur();
}

/** Chiude l'allenamento: salva l'ora di fine (se c'è almeno una serie) e torna alla scelta del giorno. */
function endSession(quiet = false) {
  const cur = state.cur;
  if (!cur) return;
  const n = curSets().length;
  let riep = null;
  if (n) {
    const fine = quiet ? '' : nowTime(); // chiuso da solo il giorno dopo: l'ora di fine non la conosco
    if (!quiet) riep = buildSummary(cur, curSets(), fine); // prima di aggiornare ultime volte e storico
    queue({ type: 'session', session: { id: cur.id, data: cur.data, programma: cur.programma, giorno: cur.giorno, inizio: cur.inizio, fine } });
    // aggiorno subito l'ultima volta del giorno e degli esercizi, senza aspettare il foglio
    const b = boot();
    b.giorniUltimi[cur.programma] = b.giorniUltimi[cur.programma] || {};
    b.giorniUltimi[cur.programma][cur.giorno] = cur.data;
    const byEx = {};
    curSets().forEach(s => { const k = vk(s.esercizio, s.mono); (byEx[k] = byEx[k] || []).push(s); });
    b.ultimeProg = b.ultimeProg || {};
    const up = b.ultimeProg[cur.programma] = b.ultimeProg[cur.programma] || {};
    Object.entries(byEx).forEach(([k, serie]) => {
      b.ultime[k] = { esercizio: serie[0].esercizio, mono: Boolean(serie[0].mono), data: cur.data, sessione: cur.id, giorno: cur.giorno, programma: cur.programma, serie: serie.sort((a, c) => a.n - c.n) };
      up[k] = b.ultime[k];
    });
    if (state.recent) {
      state.recent = [{ id: cur.id, data: cur.data, programma: cur.programma, giorno: cur.giorno, inizio: cur.inizio, fine,
        ...sessionSummary(curSets()), esercizi: [...new Set(curSets().map(s => s.esercizio))] },
      ...state.recent.filter(s => s.id !== cur.id)].slice(0, 30);
      store.set('recent', state.recent);
    }
    saveBoot();
  }
  state.sets = state.sets.filter(s => s.sessione !== cur.id);
  state.cur = null;
  saveCur();
  stopTimer();
  state.stats = state.stats ? { ...state.stats, at: 0 } : null; // i Progressi si rileggono con le serie nuove
  if (riep) openSummary(riep);
  else if (!quiet) { closeSheet(); toast('Allenamento chiuso'); }
  render();
  flush();
}

/** Esercizi della sessione: quelli del giorno (eventualmente cambiati per oggi) più gli extra. */
function slots() {
  const cur = state.cur;
  if (!cur) return [];
  const out = planOf(cur.programma, cur.giorno).map((p, i) => {
    const slot = 'p' + i;
    const nome = cur.swaps[slot] || p.esercizio;
    const def = cur.swaps[slot] ? monoDef(nome) : Boolean(p.mono);
    return { slot, plan: p, orig: p.esercizio, nome, mono: monoBi(nome) && def, ordine: i + 1 };
  });
  cur.extra.forEach((nome, i) => {
    out.push({ slot: 'x' + i, plan: { serie: 3, drop: false, ripMin: null, ripMax: null, recupero: null, note: '' }, orig: null, nome, mono: monoDef(nome), ordine: out.length + 1, extra: true });
  });
  return out;
}

function lastOf(s) {
  const k = vk(s.nome, s.mono);
  if (state.cur && state.cur.ultime[k]) return state.cur.ultime[k];
  return state.cur ? ultimaDi(k, state.cur.programma, state.cur.id) : boot().ultime[k] || null;
}

/** Le righe di un esercizio: le serie fatte oggi e quelle ancora da fare (rigate), già compilate. */
function rowsOf(s) {
  const cur = state.cur;
  const k = vk(s.nome, s.mono);
  const logged = curSets().filter(x => vk(x.esercizio, x.mono) === k).sort((a, b) => a.n - b.n);
  const serie = s.plan.serie || 3;
  const planned = serie + (s.plan.drop ? 1 : 0) + (cur.extraRows[s.slot] || 0);
  const count = Math.max(planned, ...logged.map(x => x.n), 0);
  const last = lastOf(s);
  const lastNormal = last ? last.serie.filter(x => x.tipo !== 'riscaldamento' && x.tipo !== 'drop') : [];
  const lastDrop = last ? last.serie.find(x => x.tipo === 'drop') : null;
  const passo = passoOf(s.nome);
  const rows = [];
  for (let n = 1; n <= count; n++) {
    const done = logged.find(x => x.n === n);
    if (done) { rows.push({ n, done, set: done }); continue; }
    const draft = cur.drafts[s.slot + '|' + n] || {};
    const isDrop = draft.tipo ? draft.tipo === 'drop' : (s.plan.drop && n === serie + 1);
    const ref = isDrop ? lastDrop : (lastNormal[n - 1] || lastNormal[lastNormal.length - 1] || null);
    // se oggi hai già cambiato carico su una serie prima di questa, continuo da lì
    const prevToday = logged.filter(x => x.n < n && x.tipo === 'normale').pop();
    let carico = draft.carico;
    if (carico === undefined) {
      if (isDrop) {
        const base = prevToday ? prevToday.carico : ref ? null : (lastNormal[0] || {}).carico;
        carico = ref ? ref.carico : base ? rq(Math.max(0, Math.round(base * 0.7 / passo) * passo)) : 0;
      } else {
        carico = prevToday ? prevToday.carico : ref ? ref.carico : 0;
      }
    }
    const rip = draft.rip !== undefined ? draft.rip : ref ? ref.rip : (s.plan.ripMax || s.plan.ripMin || 10);
    rows.push({
      n, done: null,
      set: { n, carico, rip, tipo: draft.tipo || (isDrop ? 'drop' : 'normale'), cedimento: Boolean(draft.cedimento), note: draft.note || '' },
    });
  }
  return rows;
}

/** Suggerimento di progressione: tutte le serie dell'ultima volta al massimo del range → prova a salire. */
function progressione(s) {
  const last = lastOf(s);
  const max = s.plan.ripMax;
  if (!last || !max) return null;
  // ultima volta in un altro programma: il range era diverso, il confronto col massimo non vale
  if (last.programma && state.cur && last.programma !== state.cur.programma) return null;
  const normali = last.serie.filter(x => x.tipo === 'normale');
  if (normali.length < (s.plan.serie || 1) || !normali.every(x => x.rip >= max)) return null;
  const carico = Math.max(...normali.map(x => x.carico));
  return rq(carico + passoOf(s.nome));
}

function logSet(s, row) {
  const cur = state.cur;
  const ora = nowTime();
  const set = {
    id: uid(), sessione: cur.id, data: cur.data, ora, giorno: cur.giorno, programma: cur.programma,
    esercizio: s.nome, n: row.n, carico: rq(row.set.carico), rip: Math.round(row.set.rip),
    tipo: row.set.tipo, cedimento: row.set.cedimento, note: row.set.note || '', ordine: s.ordine, mono: Boolean(s.mono),
  };
  const pc = isCL(s.nome) ? pesoCorporeo() : null;
  if (pc) set.pc = pc; // peso corporeo di oggi: resta con la serie anche quando cambierà
  state.sets.push(set);
  if (!cur.inizio) cur.inizio = ora;
  cur.lastAt = Date.now();
  delete cur.drafts[s.slot + '|' + row.n];
  saveCur();
  queue({ type: 'add', set: { ...set } });
  const rec = Number(s.plan.recupero) || recuperoDef();
  startTimer(rec, s.nome);
  render();
  flush();
}

function unlogSet(s, set) {
  const cur = state.cur;
  state.sets = state.sets.filter(x => x.id !== set.id);
  // i valori restano come bozza della riga, così un nuovo ✓ la registra uguale
  cur.drafts[s.slot + '|' + set.n] = { carico: set.carico, rip: set.rip, tipo: set.tipo, cedimento: set.cedimento, note: set.note };
  saveCur();
  queue({ type: 'delete', id: set.id });
  render();
  flush();
  toast('Serie tolta', {
    label: 'Annulla',
    fn: () => {
      state.sets.push(set);
      delete cur.drafts[s.slot + '|' + set.n];
      saveCur();
      queue({ type: 'add', set: { ...set } });
      render();
      flush();
    },
  });
}

/** Cambia un campo di una riga: serie fatta → aggiorna il foglio; da fare → bozza sul telefono. */
function setField(s, row, patch) {
  if (row.done) {
    Object.assign(row.done, patch);
    saveCur();
    queue({ type: 'update', id: row.done.id, patch });
    flush();
  } else {
    const key = s.slot + '|' + row.n;
    state.cur.drafts[key] = Object.assign(state.cur.drafts[key] || {}, row.set, patch);
    Object.assign(row.set, patch);
    saveCur();
  }
}

/* ------------------------------------------------------------------ */
/* Timer di recupero                                                   */
/* ------------------------------------------------------------------ */

let timerTick = null;
function startTimer(sec, label) {
  state.timer = { end: Date.now() + sec * 1000, total: sec, label };
  store.set('timer', state.timer);
  runTimer();
}
function stopTimer() {
  state.timer = null;
  store.set('timer', null);
  clearInterval(timerTick);
  timerTick = null;
  $('#timer').hidden = true;
  $('#timerBar').hidden = true;
}
function runTimer() {
  clearInterval(timerTick);
  const t = state.timer;
  if (!t) { stopTimer(); return; }
  const btn = $('#timer');
  btn.hidden = false;
  btn.classList.remove('done');
  $('#timerBar').hidden = false;
  const tick = () => {
    const left = (state.timer.end - Date.now()) / 1000;
    $('#timerTxt').textContent = fmtSec(Math.ceil(left));
    $('#timerFill').style.width = Math.max(0, Math.min(100, (1 - left / state.timer.total) * 100)) + '%';
    const big = $('#timerBig');
    if (big) big.textContent = fmtSec(Math.ceil(left));
    if (left <= 0) {
      clearInterval(timerTick);
      timerTick = null;
      const late = -left > 5; // tornando sull'app a recupero finito da un pezzo, niente vibrazione
      if (!late && navigator.vibrate) navigator.vibrate([250, 120, 250, 120, 400]);
      $('#timerTxt').textContent = 'Vai!';
      btn.classList.add('done');
      if (!late) toast('Recupero finito');
      state.timer = null;
      store.set('timer', null);
      setTimeout(() => { if (!state.timer) { btn.hidden = true; $('#timerBar').hidden = true; } }, late ? 0 : 4000);
    }
  };
  tick();
  if (state.timer) timerTick = setInterval(tick, 250);
}
function openTimer() {
  if (!state.timer) return;
  openSheet(`
    <h2>Recupero</h2>
    <p class="sheet-sub">${esc(state.timer.label || '')}</p>
    <div class="timer-big" id="timerBig">${fmtSec((state.timer.end - Date.now()) / 1000)}</div>
    <div class="row-btns">
      <button class="btn ghost" data-d="-15">− 15 s</button>
      <button class="btn ghost" data-d="15">+ 15 s</button>
    </div>
    <div class="sp"></div>
    <button class="btn danger" id="tStop">Ferma il recupero</button>`, body => {
    $$('[data-d]', body).forEach(b => {
      b.onclick = () => {
        if (!state.timer) return;
        const d = Number(b.dataset.d) * 1000;
        state.timer.end += d;
        state.timer.total = Math.max(1, state.timer.total + d / 1000);
        store.set('timer', state.timer);
        runTimer();
      };
    });
    $('#tStop', body).onclick = () => { stopTimer(); closeSheet(); };
  });
}

/* ------------------------------------------------------------------ */
/* Render                                                              */
/* ------------------------------------------------------------------ */

function render() {
  if (state.view === 'workout') renderWorkout();
  if (state.view === 'history') renderHistory();
  if (state.view === 'db') renderDb();
  if (state.view === 'settings') renderSettings();
  updateSyncDot();
  const cur = state.cur;
  $('#tbTitle').textContent = cur ? `${cur.giorno} · ${cur.programma}` : 'Gym Tracker';
}

function renderWorkout() {
  const box = $('#workout');
  if (!configured()) {
    box.innerHTML = `<div class="card"><h2>Benvenuto</h2>
      <p>Per iniziare collega lo script del foglio <b>Scheda allenamento 2.0</b>: servono l'URL della web app e il token.</p>
      <button class="btn" id="goSettings">Vai alle Impostazioni</button></div>`;
    $('#goSettings').onclick = () => switchView('settings');
    return;
  }
  if (!state.boot) {
    box.innerHTML = `<div class="card"><p class="muted">${state.bootError ? 'Non riesco a leggere il foglio: ' + esc(state.bootError) : 'Carico il programma dal foglio…'}</p>
      ${state.bootError ? '<button class="btn" id="retryBoot">Riprova</button>' : ''}</div>`;
    const r = $('#retryBoot');
    if (r) r.onclick = () => loadBoot(true);
    return;
  }
  const b = boot();
  const cur = state.cur;
  const prog = cur ? cur.programma : activeProgram();
  const progInfo = b.programmi.find(p => p.codice === prog) || { codice: prog, descrizione: '' };
  const ultimi = b.giorniUltimi[prog] || {};
  const giorni = b.giorni.filter(g => planOf(prog, g).length);
  let html = `<div class="card">
    <div class="prog-head"><span class="lbl">Programma</span>
      <button class="prog-btn" id="progBtn"><b>${esc(progInfo.codice)}</b>${progInfo.descrizione ? ' · ' + esc(progInfo.descrizione) : ''} ▾</button></div>
    <div class="days">${giorni.map(g => `<button class="day${cur && cur.giorno === g ? ' on' : ''}" data-g="${esc(g)}">
      <b>${esc(g)}</b><small>${esc(relDay(ultimi[g]))}</small></button>`).join('')}</div>
  </div>`;
  if (!giorni.length) html += `<p class="hint">Il programma ${esc(prog)} non ha giorni con esercizi.</p>`;
  if (!cur) {
    if (giorni.length) html += `<p class="hint">Scegli il giorno che fai oggi.</p>`;
    box.innerHTML = html;
    bindWorkoutTop();
    return;
  }
  const done = curSets();
  html += `<div class="sess-bar"><span>${done.length ? `Iniziato alle ${esc(cur.inizio)} · ${done.length} serie` : 'Allenamento pronto: registra la prima serie con ✓'}</span></div>`;
  html += slots().map(s => exCard(s)).join('');
  html += `<div class="end-btns">
    <button class="btn ghost" id="addEx">+ Esercizio per oggi</button>
    <button class="btn" id="endSess">${done.length ? 'Termina allenamento' : 'Chiudi senza salvare'}</button>
  </div>`;
  box.innerHTML = html;
  bindWorkoutTop();
  bindWorkout();
}

function exCard(s) {
  const ex = exOf(s.nome);
  const last = lastOf(s);
  const rows = rowsOf(s);
  const p = s.plan;
  const range = rangeTxt(p);
  const meta = [
    `${p.serie || 3}${p.drop ? ' + drop' : ''}${range ? ' × ' + range : ''}`,
    `rec ${fmtSec(Number(p.recupero) || recuperoDef())}`,
    ex && ex.gruppoMuscolare ? ex.gruppoMuscolare : '',
  ].filter(Boolean).join(' · ');
  const lastTxt = last
    ? (last.partenza ? `Partenza ${setsTxt(last.serie)}` : `Ultima volta ${setsTxt(last.serie)} · ${esc(relDay(last.data))}${last.programma && last.programma !== state.cur.programma ? ` · programma ${esc(last.programma)}` : ''}`)
    : '<span class="none">Prima volta</span>';
  const prog = progressione(s);
  const cl = isCL(s.nome);
  const setRow = r => {
    const st = r.set;
    const label = st.tipo === 'drop' ? 'D' : st.tipo === 'riscaldamento' ? 'R' : r.n;
    const tag = [st.tipo === 'drop' ? 'drop set' : '', st.tipo === 'riscaldamento' ? 'riscaldamento' : '', st.cedimento ? 'cedimento' : '', st.note || ''].filter(Boolean).join(' · ');
    const hint = recHint(s, r);
    const pending = r.done && state.outbox.some(o => o.type === 'add' && o.set.id === r.done.id);
    return `<div class="set ${r.done ? 'done' : 'ghost'}${pending ? ' pending' : ''}" data-n="${r.n}">
      <button class="set-n${st.cedimento ? ' ced' : ''}" aria-label="Dettagli serie ${r.n}">${label}</button>
      <div class="ctl" data-f="carico"><button class="qb" data-d="-1" aria-label="Meno carico">−</button><input class="qv" inputmode="decimal" enterkeyhint="done" value="${fmtN(st.carico)}" aria-label="Carico"><button class="qb" data-d="1" aria-label="Più carico">+</button></div>
      <div class="ctl" data-f="rip"><button class="qb" data-d="-1" aria-label="Meno ripetizioni">−</button><input class="qv" inputmode="numeric" enterkeyhint="done" value="${Math.round(st.rip)}" aria-label="Ripetizioni"><button class="qb" data-d="1" aria-label="Più ripetizioni">+</button></div>
      <button class="check" aria-label="${r.done ? 'Togli la serie' : 'Registra la serie'}">✓</button>
      <div class="tag${tag || hint ? '' : ' vuoto'}"><span class="tg">${esc(tag)}</span><span class="sep"${tag && hint ? '' : ' hidden'}> · </span><span class="rec-hint">${hint}</span></div>
    </div>`;
  };
  return `<div class="card ex" data-slot="${s.slot}">
    <div class="ex-head">
      <div class="ex-title"><h3 data-act="hist">${esc(s.nome)}</h3><button class="pill" data-act="swap">✎ cambia</button></div>
      ${monoBi(s.nome) ? monoSeg('', s.mono, true) : ''}
      ${s.orig && s.nome !== s.orig ? `<div class="ex-sub">al posto di ${esc(s.orig)}, solo per oggi</div>` : ''}
      ${s.extra ? '<div class="ex-sub">aggiunto per oggi</div>' : ''}
      <div class="ex-meta">${esc(meta)}</div>
      <div class="ex-last">${lastTxt}${prog ? ` <span class="prog-hint">prova ${cl ? '+' : ''}${fmtN(prog)} kg</span>` : ''}</div>
      ${ex && ex.note ? `<div class="ex-note">${esc(ex.note)}</div>` : ''}
      ${p.note ? `<div class="ex-note">${esc(p.note)}</div>` : ''}
    </div>
    <div class="set-head"><span>Serie</span><span>${cl ? 'In più (kg)' : 'Carico (kg)'}</span><span>Rip</span><span></span></div>
    <div class="sets">${rows.map(setRow).join('')}</div>
    <div class="ex-foot"><button class="mini" data-act="addset">+ Serie</button>${barOf(s.nome) !== null ? `<button class="plates-btn" data-act="plates">${platesLine(s, rows)}</button>` : ''}${cl ? `<div class="plates-btn bw-line">${bwLine(s, rows)}</div>` : ''}</div>
  </div>`;
}

function bindWorkoutTop() {
  $('#progBtn').onclick = () => openProgramPicker();
  $$('#workout .day').forEach(b => {
    b.onclick = () => chooseDay(b.dataset.g);
  });
}

function chooseDay(g) {
  const cur = state.cur;
  if (cur && cur.giorno === g) return;
  if (cur && curSets().length) {
    confirmSheet({
      title: 'Allenamento in corso',
      text: `Hai già registrato ${curSets().length} serie di <b>${esc(cur.giorno)}</b>. Vuoi terminarlo e iniziare <b>${esc(g)}</b>?`,
      ok: 'Termina e cambia',
      onOk: () => { endSession(); startSession(g); render(); }, // il riepilogo prende il posto della conferma
    });
    return;
  }
  startSession(g);
  render();
}

function bindWorkout() {
  const list = slots();
  $$('#workout .ex').forEach(card => {
    const s = list.find(x => x.slot === card.dataset.slot);
    if (!s) return;
    const rows = rowsOf(s);
    $('[data-act="swap"]', card).onclick = () => openExercisePicker(s);
    $('[data-act="hist"]', card).onclick = () => openExerciseHistory(s.nome, s.mono);
    const pb = $('[data-act="plates"]', card);
    if (pb) pb.onclick = () => openPlates(s);
    const bw = $('.bw-line', card);
    const refreshPlates = () => {
      const rr = rowsOf(s);
      if (pb) pb.innerHTML = platesLine(s, rr);
      if (bw) bw.innerHTML = bwLine(s, rr);
      // record a quelle rip: cambia col carico e con le ripetizioni
      $$('.set', card).forEach(el => {
        const r = rr.find(x => String(x.n) === el.dataset.n);
        const tagEl = $('.tag', el);
        if (!r || !tagEl) return;
        const h = recHint(s, r);
        const tg = $('.tg', tagEl).textContent;
        $('.rec-hint', tagEl).innerHTML = h;
        $('.sep', tagEl).hidden = !(tg && h);
        tagEl.classList.toggle('vuoto', !tg && !h);
      });
    };
    $('[data-act="addset"]', card).onclick = () => {
      state.cur.extraRows[s.slot] = (state.cur.extraRows[s.slot] || 0) + 1;
      saveCur();
      render();
    };
    $$('.set', card).forEach(el => {
      const row = rows.find(r => r.n === Number(el.dataset.n));
      $('.check', el).onclick = () => (row.done ? unlogSet(s, row.done) : logSet(s, row));
      $('.set-n', el).onclick = () => openSetSheet(s, row);
      longPress(el, () => openSetSheet(s, row));
      $$('.ctl', el).forEach(ctl => {
        const f = ctl.dataset.f;
        const input = $('.qv', ctl);
        $$('.qb', ctl).forEach(qb => {
          // il tocco su − / + non deve togliere il fuoco al campo: la tastiera, se aperta, resta aperta
          qb.addEventListener('pointerdown', e => e.preventDefault());
          qb.onclick = () => {
            const d = Number(qb.dataset.d);
            const step = f === 'carico' ? passoOf(s.nome) : 1;
            const v = Math.max(0, rq(numIn(input.value) + d * step));
            input.value = f === 'carico' ? fmtN(v) : String(Math.round(v));
            setField(s, row, { [f]: f === 'carico' ? v : Math.round(v) });
            if (row.done) markPending(el, row);
            refreshPlates();
          };
        });
        // toccando il campo il valore si seleziona, così scrivendo lo sostituisci
        selectOnFocus(input);
        input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); });
        input.addEventListener('change', () => {
          const v = Math.max(0, f === 'carico' ? rq(numIn(input.value)) : Math.round(numIn(input.value)));
          input.value = f === 'carico' ? fmtN(v) : String(v);
          setField(s, row, { [f]: v });
          if (row.done) markPending(el, row);
          refreshPlates();
        });
      });
    });
  });
  $('#addEx').onclick = () => openExercisePicker(null);
  $('#endSess').onclick = () => {
    if (!curSets().length) { endSession(); return; }
    confirmSheet({
      title: 'Termina allenamento',
      text: `${curSets().length} serie registrate di <b>${esc(state.cur.giorno)}</b>. Salvo l'ora di fine e torno alla scelta del giorno.`,
      cancel: 'Continua', ok: 'Termina',
      onOk: () => endSession(), // il riepilogo prende il posto della conferma
    });
  };
}

function markPending(el, row) {
  if (state.outbox.some(o => (o.type === 'add' && o.set.id === row.done.id) || (o.type === 'update' && o.id === row.done.id))) el.classList.add('pending');
}

/** Toccando il campo il valore si seleziona tutto, così scrivendo lo sostituisci. */
function selectOnFocus(input) {
  let fresh = false;
  // la seconda selezione serve su Android; solo se il campo ha ancora il fuoco, perché select() lo riprenderebbe
  input.addEventListener('focus', () => { fresh = true; input.select(); setTimeout(() => { if (document.activeElement === input) input.select(); }, 0); });
  // il rilascio del dito sposterebbe il cursore e toglierebbe la selezione
  input.addEventListener('mouseup', e => { if (fresh) e.preventDefault(); fresh = false; });
  input.addEventListener('blur', () => { fresh = false; });
}

/** Pressione prolungata (~450 ms) senza muovere il dito. */
function longPress(el, fn) {
  let t = null, x0 = 0, y0 = 0, fired = false;
  el.addEventListener('pointerdown', e => {
    if (e.target.closest('button, input')) return;
    fired = false; x0 = e.clientX; y0 = e.clientY;
    clearTimeout(t);
    t = setTimeout(() => { fired = true; if (navigator.vibrate) navigator.vibrate(20); fn(); }, 450);
  });
  el.addEventListener('pointermove', e => { if (t && Math.hypot(e.clientX - x0, e.clientY - y0) > 8) { clearTimeout(t); t = null; } });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => el.addEventListener(ev, () => { clearTimeout(t); t = null; }));
  el.addEventListener('contextmenu', e => { if (fired || t) e.preventDefault(); });
}

/* ------------------------------------------------------------------ */
/* Fogli dal basso                                                     */
/* ------------------------------------------------------------------ */

let sheetCleanup = null;
function openSheet(html, onMount) {
  if (typeof sheetCleanup === 'function') sheetCleanup();
  sheetCleanup = null;
  $('#sheetBody').innerHTML = html;
  $('#sheet').hidden = false;
  $('#backdrop').hidden = false;
  $('#sheet').scrollTop = 0;
  sheetCleanup = onMount ? onMount($('#sheetBody')) : null;
  if (!history.state || !history.state.sheet) history.pushState({ sheet: true }, '');
}
function closeSheet(fromPop = false) {
  if ($('#sheet').hidden) return;
  if (typeof sheetCleanup === 'function') sheetCleanup();
  sheetCleanup = null;
  if (document.activeElement && $('#sheet').contains(document.activeElement)) document.activeElement.blur();
  $('#sheet').hidden = true;
  $('#backdrop').hidden = true;
  $('#sheet').style.transform = $('#sheet').style.transition = '';
  $('#backdrop').style.opacity = $('#backdrop').style.transition = '';
  if (!fromPop && history.state && history.state.sheet) history.back();
}

/* Maniglia del pannello: trascinandola in basso il pannello segue il dito;
   oltre un quarto dell'altezza (almeno 80 px) o con un gesto rapido si chiude, altrimenti torna su. */
function setupSheetDrag() {
  const sheet = $('#sheet'), grip = $('.sheet-grip', sheet), back = $('#backdrop');
  let g = null;
  const move = y => {
    g.dy = Math.max(0, y - g.y0);
    sheet.style.transform = g.dy ? `translateY(${g.dy}px)` : '';
    back.style.opacity = String(Math.max(0, 1 - g.dy / g.h));
  };
  grip.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    e.preventDefault();
    g = { y0: e.clientY, dy: 0, t0: performance.now(), h: sheet.offsetHeight || 1, id: e.pointerId };
    try { grip.setPointerCapture(e.pointerId); } catch { /* niente */ }
    sheet.style.transition = back.style.transition = 'none';
  });
  grip.addEventListener('pointermove', e => { if (g && e.pointerId === g.id) move(e.clientY); });
  const end = e => {
    if (!g || e.pointerId !== g.id) return;
    const { dy, h, t0 } = g;
    g = null;
    const fast = dy > 30 && dy / Math.max(performance.now() - t0, 1) > 0.6;
    if (e.type === 'pointerup' && (dy > Math.max(80, h * 0.25) || fast)) {
      sheet.style.transition = 'transform .18s ease-in';
      back.style.transition = 'opacity .18s ease-in';
      sheet.style.transform = 'translateY(100%)';
      back.style.opacity = '0';
      setTimeout(() => closeSheet(), 180);
    } else {
      sheet.style.transition = 'transform .15s ease-out';
      back.style.transition = 'opacity .15s ease-out';
      sheet.style.transform = '';
      back.style.opacity = '';
    }
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
}

/** Pannello di conferma. title e text sono già HTML (con esc dove serve). */
function confirmSheet({ title, text, ok, danger = false, cancel = 'Annulla', onOk, onCancel = () => closeSheet() }) {
  openSheet(`<h2>${title}</h2>
    <p class="confirm-text">${text}</p>
    <div class="row-btns"><button class="btn ghost" id="cNo">${esc(cancel)}</button><button class="btn${danger ? ' danger' : ''}" id="cYes">${esc(ok)}</button></div>`, body => {
    $('#cNo', body).onclick = onCancel;
    $('#cYes', body).onclick = onOk;
  });
}

/** Dettagli di una serie: tipo, cedimento, note; elimina o registra. */
function openSetSheet(s, row) {
  const st = row.set;
  const planned = (s.plan.serie || 3) + (s.plan.drop ? 1 : 0);
  const canRemoveRow = !row.done && row.n > planned && row.n === rowsOf(s).length;
  openSheet(`
    <h2>${esc(s.nome)} · serie ${row.n}</h2>
    <p class="sheet-sub">${caricoTxt(st.carico, pcOf(s, st))} × ${Math.round(st.rip)}${row.done ? ` · registrata alle ${esc(row.done.ora)}` : ' · da fare'}</p>
    <div class="seg" id="ssTipo">${TIPI.map(([v, l]) => `<button data-v="${v}" class="${st.tipo === v ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="opt-row"><button class="toggle${st.cedimento ? ' on' : ''}" id="ssCed">Cedimento</button></div>
    <label class="field">Note
      <input id="ssNote" type="text" autocomplete="off" value="${esc(st.note || '')}" placeholder="es. lato sinistro, presa larga">
    </label>
    ${row.done ? '<button class="btn danger" id="ssDel">Elimina la serie</button>'
    : `<button class="btn" id="ssLog">Registra la serie</button>${canRemoveRow ? '<div class="sp"></div><button class="btn ghost" id="ssRow">Togli questa riga</button>' : ''}`}
  `, body => {
    $$('#ssTipo button', body).forEach(b => {
      b.onclick = () => {
        $$('#ssTipo button', body).forEach(x => x.classList.toggle('on', x === b));
        setField(s, row, { tipo: b.dataset.v });
      };
    });
    $('#ssCed', body).onclick = e => {
      const on = !e.currentTarget.classList.contains('on');
      e.currentTarget.classList.toggle('on', on);
      setField(s, row, { cedimento: on });
    };
    const note = $('#ssNote', body);
    note.addEventListener('change', () => setField(s, row, { note: note.value.trim() }));
    const del = $('#ssDel', body);
    if (del) del.onclick = () => { closeSheet(); unlogSet(s, row.done); };
    const lg = $('#ssLog', body);
    if (lg) lg.onclick = () => { if (note.value.trim() !== (row.set.note || '')) setField(s, row, { note: note.value.trim() }); closeSheet(); logSet(s, row); };
    const rr = $('#ssRow', body);
    if (rr) rr.onclick = () => {
      state.cur.extraRows[s.slot] = Math.max(0, (state.cur.extraRows[s.slot] || 0) - 1);
      delete state.cur.drafts[s.slot + '|' + row.n];
      saveCur();
      closeSheet();
    };
    // alla chiusura ridisegno, con le note e il tipo aggiornati
    return () => {
      if (note.value.trim() !== (row.set.note || '')) setField(s, row, { note: note.value.trim() });
      setTimeout(render, 0);
    };
  });
}

/** Scelta di un esercizio: per cambiarne uno solo per oggi (s) o aggiungerne uno (s = null). */
function openExercisePicker(s) {
  const restore = s && s.orig && s.nome !== s.orig;
  openPicker({
    title: s ? `Cambia ${s.nome}` : 'Aggiungi un esercizio',
    sub: "Vale solo per l'allenamento di oggi: il programma non cambia.",
    top: (restore ? `<button class="btn ghost" id="exRestore">Torna a ${esc(s.orig)}</button><div class="sp"></div>` : ''),
    onPick: nome => { pickExercise(s, nome); closeSheet(); },
    onMount: body => {
      const r = $('#exRestore', body);
      if (r) r.onclick = () => { pickExercise(s, s.orig); closeSheet(); };
    },
  });
}

/** Elenco degli esercizi con ricerca; "+ Nuovo esercizio" lo crea anche nella scheda Esercizi. */
function openPicker({ title, sub = '', top = '', onPick, onMount }) {
  openSheet(`
    <h2>${esc(title)}</h2>
    ${sub ? `<p class="sheet-sub">${esc(sub)}</p>` : ''}
    ${top}
    <input class="search" id="exQ" type="search" placeholder="Cerca esercizio o gruppo muscolare" autocomplete="off">
    <div class="pick-list" id="exList"></div>
  `, body => {
    const q = $('#exQ', body);
    const draw = () => {
      const ok = cerca(q.value);
      const list = boot().esercizi
        .filter(e => ok(e.nome + ' ' + e.gruppoMuscolare + ' ' + e.attrezzo))
        .sort((a, b) => a.nome.localeCompare(b.nome, 'it'));
      const exact = list.some(e => norm(e.nome) === norm(q.value));
      $('#exList', body).innerHTML = list.map(e => `<button class="pick" data-n="${esc(e.nome)}">
          <span class="nm"><div>${esc(e.nome)}</div><div class="meta">${esc([e.gruppoMuscolare, e.attrezzo].filter(Boolean).join(' · '))}</div></span>
          <span class="meta">${e.ultimaData ? esc(relDay(e.ultimaData)) : ''}</span></button>`).join('')
        + (q.value.trim() && !exact ? `<button class="pick" data-new="1"><span class="nm"><div>+ Nuovo esercizio «${esc(q.value.trim())}»</div><div class="meta">lo aggiungo anche alla scheda Esercizi</div></span></button>` : '')
        || '<p class="muted">Nessun esercizio trovato.</p>';
      $$('.pick', body).forEach(b => {
        b.onclick = () => {
          let nome = b.dataset.n;
          if (b.dataset.new) {
            nome = q.value.trim().replace(/\s+/g, ' ');
            if (!validName(nome)) return;
            addExerciseLocal({ nome });
          }
          onPick(nome);
        };
      });
    };
    q.oninput = draw;
    draw();
    if (onMount) onMount(body);
  });
}

function pickExercise(s, nome) {
  const cur = state.cur;
  // l'ultima volta di entrambe le varianti: per oggi vale quella predefinita dell'esercizio
  Object.assign(cur.ultime, snapshotLast([{ nome, mono: false }, { nome, mono: true }].filter(x => !cur.ultime[vk(x.nome, x.mono)])));
  cur.record = cur.record || {};
  Object.assign(cur.record, snapshotRec([{ nome, mono: false }, { nome, mono: true }].filter(x => !cur.record[vk(x.nome, x.mono)])));
  if (s) {
    if (s.extra) cur.extra[Number(s.slot.slice(1))] = nome;
    else if (s.orig && norm(nome) === norm(s.orig)) delete cur.swaps[s.slot];
    else cur.swaps[s.slot] = nome;
    // le bozze dell'esercizio di prima non valgono per quello nuovo
    Object.keys(cur.drafts).forEach(d => { if (d.startsWith(s.slot + '|')) delete cur.drafts[d]; });
  } else {
    cur.extra.push(nome);
  }
  saveCur();
  render();
}

function openProgramPicker() {
  const b = boot();
  const cur = state.cur;
  openSheet(`
    <h2>Programma attivo</h2>
    <p class="sheet-sub">Resta caricato finché non lo cambi.${cur ? ' L\'allenamento in corso resta su quello di prima.' : ''}</p>
    <div class="pick-list">${b.programmi.map(p => `<button class="pick" data-c="${esc(p.codice)}">
      <span class="nm"><div><b>${esc(p.codice)}</b>${p.codice === activeProgram() ? ' · attivo' : ''}</div><div class="meta">${esc(p.descrizione || '')}</div></span></button>`).join('')}</div>
  `, body => {
    $$('.pick', body).forEach(btn => {
      btn.onclick = () => { setActiveProgram(btn.dataset.c); closeSheet(); };
    });
  });
}

function setActiveProgram(c) {
  const prima = activeProgram();
  if (c === prima) return;
  state.boot.impostazioni.programmaAttivo = c;
  saveBoot();
  queue({ type: 'settings', patch: { programmaAttivo: c } });
  // cambio di bimestre: propongo il bilancio di quello appena chiuso
  if (prima && boot().giorniUltimi[prima] && Object.keys(boot().giorniUltimi[prima]).length) {
    toast('Programma attivo: ' + c, { label: 'Bilancio di ' + prima, fn: () => openBilancio(prima) });
  } else {
    toast('Programma attivo: ' + c);
  }
  render();
  flush();
}

/* ------------------------------------------------------------------ */
/* Database: esercizi e programmi                                      */
/* ------------------------------------------------------------------ */

function gruppoNome(code) { const g = (boot().gruppi || []).find(x => norm(x.codice) === norm(code)); return g ? g.nome : ''; }
function passoAttrezzo(attrezzo) { const a = (boot().attrezzi || []).find(x => norm(x.nome) === norm(attrezzo)); return a ? a.passo : null; }
/** Completa i campi calcolati di un esercizio come fa lo script (gruppo muscolare, passo effettivo). */
function fillExercise(e) {
  e.gruppoMuscolare = gruppoNome(e.gruppo);
  e.passo = e.passoProprio || passoAttrezzo(e.attrezzo) || null;
  return e;
}
function validName(nome, old = null) {
  if (!nome) { toast('Scrivi il nome'); return false; }
  if (/^[=+@]/.test(nome)) { toast('Il nome non può cominciare con ' + nome[0]); return false; }
  if (boot().esercizi.some(e => norm(e.nome) === norm(nome) && (!old || norm(old) !== norm(nome)))) { toast('Esiste già un esercizio chiamato ' + nome); return false; }
  return true;
}

/** Nuovo esercizio: subito sul telefono, poi nel foglio. */
function addExerciseLocal(f) {
  const e = fillExercise({ nome: f.nome, gruppo: f.gruppo || '', attrezzo: f.attrezzo || '', passoProprio: f.passoProprio || null, monoBi: Boolean(f.monoBi), note: f.note || '', secondari: f.secondari || [], volumeDoppio: f.volumeDoppio === undefined ? null : f.volumeDoppio, ultimaData: '' });
  boot().esercizi.push(e);
  saveBoot();
  queue({ type: 'exercise', esercizio: { nome: e.nome, gruppo: e.gruppo, attrezzo: e.attrezzo, passo: e.passoProprio, monoBi: e.monoBi, note: e.note, secondari: e.secondari, volumeDoppio: e.volumeDoppio, nuovo: true } });
  flush();
  return e;
}

/** Dove è usato un esercizio: [{ programma, giorno }]. */
function usageOf(nome) {
  return boot().programma.filter(p => norm(p.esercizio) === norm(nome)).map(p => ({ programma: p.programma, giorno: p.giorno }));
}

/** Rinomina sul telefono (programma, ultime volte, allenamento in corso); lo script fa lo stesso nel foglio. */
function renameLocal(old, nuovo) {
  const b = boot();
  b.programma.forEach(p => { if (norm(p.esercizio) === norm(old)) p.esercizio = nuovo; });
  const ko = norm(old), kn = norm(nuovo);
  ['', '|mono'].forEach(m => {
    if (b.ultime[ko + m]) { b.ultime[kn + m] = { ...b.ultime[ko + m], esercizio: nuovo }; if (ko !== kn) delete b.ultime[ko + m]; }
  });
  state.sets.forEach(s => { if (norm(s.esercizio) === ko) s.esercizio = nuovo; });
  const cur = state.cur;
  if (cur) {
    Object.keys(cur.swaps).forEach(k => { if (norm(cur.swaps[k]) === ko) cur.swaps[k] = nuovo; });
    cur.extra = cur.extra.map(n => (norm(n) === ko ? nuovo : n));
    ['', '|mono'].forEach(m => { if (cur.ultime[ko + m]) { cur.ultime[kn + m] = cur.ultime[ko + m]; if (ko !== kn) delete cur.ultime[ko + m]; } });
  }
  saveCur();
}

function renderDb() {
  $$('#dbSeg button').forEach(b => b.classList.toggle('on', b.dataset.t === state.dbTab));
  const box = $('#dbBody');
  if (!state.boot) { box.innerHTML = `<div class="card"><p class="muted">${configured() ? 'Carico i dati dal foglio…' : 'Prima collega lo script nelle Impostazioni.'}</p></div>`; return; }
  if (state.dbTab === 'prog') { renderDbPrograms(); return; }
  if (!$('#dbQ')) {
    box.innerHTML = `<div class="card">
        <button class="btn ghost" id="dbNewEx">+ Esercizio</button>
        <input class="search" id="dbQ" type="search" placeholder="Cerca esercizio" autocomplete="off">
        <div class="chips db-cats" id="dbCats"></div>
      </div>
      <p class="muted small db-count" id="dbCount"></p>
      <div class="card list" id="dbList"></div>`;
    $('#dbQ').oninput = () => renderDbExList();
    $('#dbNewEx').onclick = () => openExerciseEdit(null, { nome: $('#dbQ').value.trim() });
  }
  renderDbExList();
}

function renderDbExList() {
  const b = boot();
  const used = new Set(b.esercizi.map(e => e.gruppoMuscolare).filter(Boolean));
  const cats = (b.gruppi || []).map(g => g.nome).filter(n => used.has(n));
  if (state.dbCat && !cats.includes(state.dbCat) && state.dbCat !== '?') state.dbCat = '';
  const senza = b.esercizi.some(e => !e.gruppoMuscolare);
  $('#dbCats').innerHTML = [['', 'Tutti'], ...cats.map(c => [c, c]), ...(senza ? [['?', 'Senza gruppo']] : [])]
    .map(([v, l]) => `<button class="chip${state.dbCat === v ? ' on' : ''}" data-c="${esc(v)}">${esc(l)}</button>`).join('');
  $$('#dbCats .chip').forEach(c => { c.onclick = () => { state.dbCat = c.dataset.c; renderDbExList(); }; });
  const ok = cerca($('#dbQ').value);
  const list = b.esercizi
    .filter(e => !state.dbCat || (state.dbCat === '?' ? !e.gruppoMuscolare : e.gruppoMuscolare === state.dbCat))
    .filter(e => ok(e.nome + ' ' + e.gruppoMuscolare + ' ' + e.attrezzo))
    .sort((x, y) => x.nome.localeCompare(y.nome, 'it'));
  $('#dbCount').textContent = `${list.length} ${list.length === 1 ? 'esercizio' : 'esercizi'}`;
  $('#dbList').innerHTML = list.map(e => {
    const meta = [e.gruppoMuscolare, e.attrezzo, e.passo ? `passo ${fmtN(e.passo)} kg` : '', monoBi(e.nome) ? 'lateralità svincolata' : ''].filter(Boolean).join(' · ');
    const n = usageOf(e.nome).length;
    return `<button class="li db-item" data-n="${esc(e.nome)}">
      <span class="nm"><div>${esc(e.nome)}</div><div class="meta">${esc(meta || 'da completare')}</div></span>
      <span class="meta right">${n ? `in ${n} ${n === 1 ? 'giorno' : 'giorni'}` : 'non usato'}<br>${e.ultimaData ? esc(relDay(e.ultimaData)) : ''}</span></button>`;
  }).join('') || '<p class="muted">Nessun esercizio trovato.</p>';
  $$('#dbList .db-item').forEach(el => { el.onclick = () => openExerciseEdit(exOf(el.dataset.n)); });
}

function volTxt(on, base) {
  return (on ? 'Conta doppio: ogni serie vale carico × rip × 2, perché lavorano entrambi i lati (come Kroc Row o due manubri).'
    : 'Conta una volta: ogni serie vale carico × rip.') + (base ? ' È il valore di base per questo attrezzo.' : '');
}

function latTxt(on) {
  return on
    ? 'Si può fare a due lati o a un lato solo. Nel programma scegli Bilaterale o Monolaterale per ogni giorno: ultima volta e record restano separati.'
    : 'Si fa sempre allo stesso modo, a due lati (come bilanciere o trazioni) o a un lato solo (come Kroc Row). Ha un solo valore, senza scelta tra Bilaterale e Monolaterale.';
}

/** Scheda di un esercizio: nuovo (ex = null) o da modificare. */
function openExerciseEdit(ex, pre = {}) {
  const b = boot();
  const e = ex || { nome: pre.nome || '', gruppo: '', attrezzo: '', passoProprio: null, monoBi: false, note: '', secondari: [], volumeDoppio: null };
  const mb0 = ex ? monoBi(ex.nome) : false;
  const usi = ex ? usageOf(ex.nome) : [];
  const attrezzi = (b.attrezzi || []).map(a => a.nome);
  if (e.attrezzo && !attrezzi.some(a => norm(a) === norm(e.attrezzo))) attrezzi.push(e.attrezzo);
  const def = passoAttrezzo(e.attrezzo);
  openSheet(`
    <h2>${ex ? esc(ex.nome) : 'Nuovo esercizio'}</h2>
    ${ex ? `<p class="sheet-sub">${usi.length ? 'Nel programma: ' + esc(usi.map(u => `${u.programma} · ${u.giorno}`).join(', ')) : 'Non è in nessun programma'}${ex.ultimaData ? ' · ultima volta ' + esc(relDay(ex.ultimaData)) : ''}</p>` : ''}
    <label class="field">Nome
      <input id="eeNome" type="text" autocomplete="off" value="${esc(e.nome)}">
    </label>
    <div class="grid2">
      <label class="field">Gruppo muscolare
        <select id="eeGruppo"><option value="">—</option>${(b.gruppi || []).map(g => `<option value="${esc(g.codice)}"${norm(g.codice) === norm(e.gruppo) ? ' selected' : ''}>${esc(g.nome)}</option>`).join('')}</select>
      </label>
      <label class="field">Attrezzo
        <select id="eeAttr"><option value="">—</option>${attrezzi.map(a => `<option${norm(a) === norm(e.attrezzo) ? ' selected' : ''}>${esc(a)}</option>`).join('')}</select>
      </label>
    </div>
    <div class="field">Muscoli secondari <span class="small">(contano mezza serie nei Progressi)</span>
      <div class="chips wrap" id="eeSec">${(b.gruppi || []).map(g => `<button type="button" class="chip${(e.secondari || []).some(c => norm(c) === norm(g.codice)) ? ' on' : ''}" data-c="${esc(g.codice)}">${esc(g.nome)}</button>`).join('')}</div>
    </div>
    <label class="field">Passo − / + del carico (kg)
      <input id="eePasso" type="text" inputmode="decimal" autocomplete="off" value="${e.passoProprio ? fmtN(e.passoProprio) : ''}" placeholder="${def ? 'predefinito dell\'attrezzo: ' + fmtN(def) : 'predefinito: ' + fmtN(PASSO_DEF)}">
    </label>
    <div class="field">Lateralità
      <div class="opt-row"><button class="toggle lat${mb0 ? ' on' : ''}" id="eeMonoBi">${mb0 ? 'Svincolata' : 'Vincolata'}</button></div>
      <span class="muted small" id="eeLatTxt">${latTxt(mb0)}</span>
    </div>
    <div class="field" id="eeVolBox"${mb0 ? ' hidden' : ''}>Volume
      <div class="opt-row"><button class="toggle lat" id="eeVol"></button></div>
      <span class="muted small" id="eeVolTxt"></span>
    </div>
    ${ex ? '<div id="eeStats"></div>' : ''}
    <label class="field">Note
      <input id="eeNote" type="text" autocomplete="off" value="${esc(e.note || '')}">
    </label>
    <button class="btn" id="eeSave">${ex ? 'Salva' : 'Crea esercizio'}</button>
    ${ex ? '<div class="sp"></div><button class="btn danger" id="eeDel">Elimina esercizio</button>' : ''}
  `, body => {
    const mbBtn = $('#eeMonoBi', body);
    const secOn = () => {
      const g = $('#eeGruppo', body).value;
      $$('#eeSec .chip', body).forEach(c => { c.disabled = Boolean(g) && norm(c.dataset.c) === norm(g); if (c.disabled) c.classList.remove('on'); });
    };
    $$('#eeSec .chip', body).forEach(c => { c.onclick = () => c.classList.toggle('on'); });
    $('#eeGruppo', body).addEventListener('change', secOn);
    secOn();
    let variante = ex ? monoDef(ex.nome) : false;
    const stats = () => { if (ex) drawExStats(ex.nome, mbBtn.classList.contains('on'), variante, v => { variante = v; stats(); }); };
    // volume doppio (solo lateralità vincolata): null = di base (doppio con i manubri), true / false = scelto
    let volScelta = e.volumeDoppio === true || e.volumeDoppio === false ? e.volumeDoppio : null;
    const volBtn = $('#eeVol', body);
    const volDraw = () => {
      const base = volDoppioDef($('#eeAttr', body).value);
      if (volScelta === base) volScelta = null;
      const on = volScelta === null ? base : volScelta;
      volBtn.classList.toggle('on', on);
      volBtn.textContent = on ? 'Doppio' : 'Singolo';
      $('#eeVolTxt', body).textContent = volTxt(on, volScelta === null);
      $('#eeVolBox', body).hidden = mbBtn.classList.contains('on');
    };
    volBtn.onclick = () => { volScelta = !volBtn.classList.contains('on'); volDraw(); };
    volDraw();
    mbBtn.onclick = () => { const on = mbBtn.classList.toggle('on'); mbBtn.textContent = on ? 'Svincolata' : 'Vincolata'; $('#eeLatTxt', body).textContent = latTxt(on); volDraw(); stats(); };
    stats();
    if (ex) loadHist(ex.nome).then(stats);
    $('#eeAttr', body).onchange = () => {
      const d = passoAttrezzo($('#eeAttr', body).value);
      $('#eePasso', body).placeholder = d ? 'predefinito dell\'attrezzo: ' + fmtN(d) : 'predefinito: ' + fmtN(PASSO_DEF);
      volDraw();
    };
    selectOnFocus($('#eePasso', body));
    $('#eeSave', body).onclick = () => {
      const nome = $('#eeNome', body).value.trim().replace(/\s+/g, ' ');
      if (!validName(nome, ex && ex.nome)) return;
      const passo = numIn($('#eePasso', body).value);
      const f = {
        nome, gruppo: $('#eeGruppo', body).value, attrezzo: $('#eeAttr', body).value,
        passoProprio: passo > 0 ? rq(passo) : null, monoBi: mbBtn.classList.contains('on'), note: $('#eeNote', body).value.trim(),
        secondari: $$('#eeSec .chip.on', body).map(c => c.dataset.c),
      };
      f.volumeDoppio = f.monoBi ? null : volScelta;
      if (!ex) {
        addExerciseLocal(f);
        toast('Esercizio creato');
      } else {
        const old = ex.nome;
        Object.assign(ex, f);
        fillExercise(ex);
        if (old !== nome) renameLocal(old, nome);
        saveBoot();
        queue({ type: 'exercise', vecchioNome: old, esercizio: { nome, gruppo: f.gruppo, attrezzo: f.attrezzo, passo: f.passoProprio, monoBi: f.monoBi, note: f.note, secondari: f.secondari, volumeDoppio: f.volumeDoppio } });
        flush();
        toast('Esercizio salvato');
      }
      closeSheet();
      render();
    };
    const del = $('#eeDel', body);
    if (del) del.onclick = () => {
      if (usi.length) { toast(`È ancora in ${usi[0].programma} · ${usi[0].giorno}: toglilo prima dal programma`); return; }
      confirmSheet({
        title: `Eliminare ${esc(ex.nome)}?`,
        text: 'Sparisce dalla scheda Esercizi. Le serie già registrate restano nel Log e nello storico.',
        ok: 'Elimina', danger: true,
        onCancel: () => openExerciseEdit(ex),
        onOk: () => {
          boot().esercizi = boot().esercizi.filter(x => x !== ex);
          saveBoot();
          queue({ type: 'deleteExercise', nome: ex.nome });
          flush();
          closeSheet();
          toast('Esercizio eliminato');
          render();
        },
      });
    };
  });
}

/* Programmi */

function itemOf(p) {
  return { esercizio: p.esercizio, serie: p.serie, drop: p.drop, ripMin: p.ripMin, ripMax: p.ripMax, recupero: p.recupero, note: p.note || '', mono: Boolean(p.mono) };
}
function rangeTxt(p) {
  return p.ripMin && p.ripMax ? (p.ripMin === p.ripMax ? p.ripMin : `${p.ripMin}-${p.ripMax}`) : (p.ripMax || p.ripMin || '');
}
function rowMeta(p) {
  const r = rangeTxt(p);
  return [p.mono ? 'mono' : '', `${p.serie || 3}${p.drop ? ' + drop' : ''}${r ? ' × ' + r : ''}`, p.recupero ? 'rec ' + fmtSec(p.recupero) : '', p.note || ''].filter(Boolean).join(' · ');
}

/** Salva un giorno: subito sul telefono, poi nel foglio (sostituisce tutti gli esercizi di quel giorno). */
function saveDays(programma, giorni) {
  const b = boot();
  Object.entries(giorni).forEach(([g, items]) => {
    b.programma = b.programma.filter(p => !(p.programma === programma && p.giorno === g))
      .concat(items.map((it, i) => ({ programma, giorno: g, ordine: i + 1, ...itemOf(it) })));
  });
  saveBoot();
  queue({ type: 'program', programma, giorni: Object.fromEntries(Object.entries(giorni).map(([g, items]) => [g, items.map(itemOf)])) });
  flush();
}

function renderDbPrograms() {
  const b = boot();
  const att = activeProgram();
  $('#dbBody').innerHTML = `<div class="card"><button class="btn ghost" id="dbNewProg">+ Programma</button></div>`
    + b.programmi.map(p => `<div class="card prog-card" data-p="${esc(p.codice)}">
      <div class="pc-head">
        <h3>${esc(p.codice)}</h3>${p.codice === att ? '<span class="badge">attivo</span>' : ''}
        <span class="pc-desc">${esc(p.descrizione || '')}</span>
        <button class="pill" data-act="edit">✎ modifica</button>
      </div>
      ${b.giorni.map(g => {
        const plan = planOf(p.codice, g);
        return `<button class="li day-row" data-g="${esc(g)}"><span class="nm"><div><b>${esc(g)}</b></div>
          <div class="meta">${plan.length ? esc(plan.map(x => x.esercizio).join(' · ')) : 'Vuoto: tocca per aggiungere esercizi'}</div></span><span class="chev">›</span></button>`;
      }).join('')}
    </div>`).join('');
  $('#dbNewProg').onclick = () => openNewProgram();
  $$('#dbBody .prog-card').forEach(card => {
    const codice = card.dataset.p;
    $('[data-act="edit"]', card).onclick = () => openProgramEdit(codice);
    $$('.day-row', card).forEach(r => { r.onclick = () => openDayEditor(codice, r.dataset.g); });
  });
}

/** Esercizi di un giorno: tocca per modificare, tieni premuto e trascina per riordinare. */
function openDayEditor(programma, giorno) {
  const items = planOf(programma, giorno).map(itemOf);
  openSheet(`
    <h2>${esc(programma)} · ${esc(giorno)}</h2>
    <p class="sheet-sub">Tocca un esercizio per modificarlo · tienilo premuto e trascinalo per cambiare l'ordine</p>
    <div class="de-list" id="deList">${items.map((it, i) => `<div class="de-row" data-i="${i}" role="button" tabindex="0">
      <span class="de-n">${i + 1}</span><span class="nm"><div>${esc(it.esercizio)}</div><div class="meta">${esc(rowMeta(it))}</div></span><span class="chev">›</span></div>`).join('')
      || '<p class="muted">Nessun esercizio in questo giorno.</p>'}</div>
    <button class="btn ghost" id="deAdd">+ Esercizio</button>
  `, body => {
    $$('.de-row', body).forEach(r => {
      r.onclick = () => { if (!deDrag.justDropped) openRowEditor(programma, giorno, Number(r.dataset.i)); };
    });
    const stopDrag = setupListDrag($('#deList', body), '.de-row', order => {
      saveDays(programma, { [giorno]: order.map(i => items[i]) });
      setTimeout(() => openDayEditor(programma, giorno), 0);
    });
    $('#deAdd', body).onclick = () => openPicker({
      title: `Aggiungi a ${programma} · ${giorno}`,
      onPick: nome => {
        if (items.some(it => norm(it.esercizio) === norm(nome))) { toast(`${nome} c'è già in questo giorno`); return; }
        const last = items[items.length - 1];
        items.push({ esercizio: nome, serie: 3, drop: false, ripMin: last ? last.ripMin : 8, ripMax: last ? last.ripMax : 12, recupero: null, note: '', mono: monoDef(nome) });
        saveDays(programma, { [giorno]: items });
        openRowEditor(programma, giorno, items.length - 1);
      },
    });
    return () => { stopDrag(); if (state.view === 'db') setTimeout(render, 0); };
  });
}

/** Un esercizio del programma: serie, drop set, range, recupero, note; cambia, sposta o togli. */
function openRowEditor(programma, giorno, i) {
  const items = planOf(programma, giorno).map(itemOf);
  const it = items[i];
  if (!it) { openDayEditor(programma, giorno); return; }
  const altri = boot().giorni.filter(g => g !== giorno);
  const numField = (id, label, v, ph = '') => `<label class="field">${label}
    <input id="${id}" type="text" inputmode="numeric" autocomplete="off" value="${v === null || v === undefined ? '' : v}" placeholder="${ph}"></label>`;
  openSheet(`
    <div class="sheet-head"><h2>${esc(it.esercizio)}</h2><button class="pill" id="reSwap">✎ cambia</button></div>
    <p class="sheet-sub">${esc(programma)} · ${esc(giorno)} · posizione ${i + 1}</p>
    <div class="qty-line"><span>Serie</span>
      <button class="qb" data-d="-1">−</button><b id="reSerie">${it.serie}</b><button class="qb" data-d="1">+</button>
      <button class="toggle blue${it.drop ? ' on' : ''}" id="reDrop">+ drop set</button></div>
    ${monoBi(it.esercizio) ? `<div class="field">In questo giorno
      ${monoSeg('reMono', it.mono)}
      <span class="muted small">monolaterale = un braccio o una gamba alla volta: ultima volta e carichi separati</span>
    </div>` : ''}
    <div class="grid3">
      ${numField('reMin', 'Rip min', it.ripMin)}
      ${numField('reMax', 'Rip max', it.ripMax)}
      ${numField('reRec', 'Recupero (s)', it.recupero, String(recuperoDef()))}
    </div>
    <label class="field">Note
      <input id="reNote" type="text" autocomplete="off" value="${esc(it.note || '')}" placeholder="es. sali, fai 80">
    </label>
    <label class="field">Sposta in un altro giorno
      <select id="reMove"><option value="">— resta in ${esc(giorno)} —</option>${altri.map(g => `<option>${esc(g)}</option>`).join('')}</select>
    </label>
    <button class="btn" id="reDone">Fatto</button>
    <div class="sp"></div>
    <button class="btn danger" id="reDel">Togli da ${esc(giorno)}</button>
  `, body => {
    let serie = it.serie;
    ['#reMin', '#reMax', '#reRec'].forEach(id => selectOnFocus($(id, body)));
    $$('.qty-line .qb', body).forEach(b => {
      b.addEventListener('pointerdown', e => e.preventDefault());
      b.onclick = () => { serie = Math.max(1, Math.min(10, serie + Number(b.dataset.d))); $('#reSerie', body).textContent = serie; };
    });
    $('#reDrop', body).onclick = e => e.currentTarget.classList.toggle('on');
    const reMonoEl = $('#reMono', body);
    const reMono = reMonoEl ? bindMonoSeg(reMonoEl) : () => false;
    const read = () => {
      const n = v => { const x = Math.round(numIn(v)); return x > 0 ? x : null; };
      let ripMin = n($('#reMin', body).value), ripMax = n($('#reMax', body).value);
      if (ripMin && ripMax && ripMin > ripMax) [ripMin, ripMax] = [ripMax, ripMin];
      return { ...it, serie, drop: $('#reDrop', body).classList.contains('on'), mono: reMono(), ripMin, ripMax, recupero: n($('#reRec', body).value), note: $('#reNote', body).value.trim() };
    };
    $('#reDone', body).onclick = () => {
      const nuovo = read();
      const dest = $('#reMove', body).value;
      if (dest) {
        const destItems = planOf(programma, dest).map(itemOf);
        if (destItems.some(x => norm(x.esercizio) === norm(nuovo.esercizio))) { toast(`${nuovo.esercizio} c'è già in ${dest}`); return; }
        items.splice(i, 1);
        destItems.push(nuovo);
        saveDays(programma, { [giorno]: items, [dest]: destItems });
        toast(`Spostato in ${dest}`);
      } else if (JSON.stringify(nuovo) !== JSON.stringify(it)) {
        items[i] = nuovo;
        saveDays(programma, { [giorno]: items });
      }
      openDayEditor(programma, giorno);
    };
    $('#reDel', body).onclick = () => {
      items.splice(i, 1);
      saveDays(programma, { [giorno]: items });
      openDayEditor(programma, giorno);
      toast(`${it.esercizio} tolto da ${giorno}`, {
        label: 'Annulla',
        fn: () => {
          const now = planOf(programma, giorno).map(itemOf);
          now.splice(i, 0, it);
          saveDays(programma, { [giorno]: now });
          if (!$('#sheet').hidden) openDayEditor(programma, giorno); else render();
        },
      });
    };
    $('#reSwap', body).onclick = () => openPicker({
      title: `Al posto di ${it.esercizio}`,
      sub: `Nel programma ${programma}, ${giorno}. Serie, range e note restano.`,
      onPick: nome => {
        if (items.some((x, j) => j !== i && norm(x.esercizio) === norm(nome))) { toast(`${nome} c'è già in questo giorno`); return; }
        items[i] = { ...read(), esercizio: nome, mono: monoDef(nome) };
        saveDays(programma, { [giorno]: items });
        openRowEditor(programma, giorno, i);
      },
    });
  });
}

function openProgramEdit(codice) {
  const p = boot().programmi.find(x => x.codice === codice);
  if (!p) return;
  const attivo = codice === activeProgram();
  openSheet(`
    <h2>Programma ${esc(codice)}</h2>
    <label class="field">Descrizione
      <input id="peDesc" type="text" autocomplete="off" value="${esc(p.descrizione || '')}" placeholder="es. Gennaio-febbraio">
    </label>
    <button class="btn" id="peSave">Salva</button>
    <div class="sp"></div>
    ${attivo ? '<p class="muted small">È il programma attivo.</p>' : `<button class="btn ghost" id="peAct">Rendi attivo</button><div class="sp"></div>
    <button class="btn danger" id="peDel">Elimina programma</button>`}
  `, body => {
    $('#peSave', body).onclick = () => {
      const d = $('#peDesc', body).value.trim();
      if (d !== (p.descrizione || '')) {
        p.descrizione = d;
        saveBoot();
        queue({ type: 'program', programma: codice, giorni: {}, descrizione: d });
        flush();
      }
      closeSheet();
      render();
    };
    const act = $('#peAct', body);
    if (act) act.onclick = () => { setActiveProgram(codice); closeSheet(); };
    const del = $('#peDel', body);
    if (del) del.onclick = () => confirmSheet({
      title: `Eliminare il programma ${esc(codice)}?`,
      text: `Spariscono i suoi ${boot().programma.filter(x => x.programma === codice).length} esercizi dalla scheda Programma. Le serie e gli allenamenti già registrati restano.`,
      ok: 'Elimina', danger: true,
      onCancel: () => openProgramEdit(codice),
      onOk: () => {
        const b = boot();
        b.programmi = b.programmi.filter(x => x.codice !== codice);
        b.programma = b.programma.filter(x => x.programma !== codice);
        saveBoot();
        state.outbox = state.outbox.filter(o => !(free(o) && o.type === 'program' && o.programma === codice));
        queue({ type: 'deleteProgram', programma: codice });
        flush();
        closeSheet();
        toast(`Programma ${codice} eliminato`);
        render();
      },
    });
  });
}

function openNewProgram() {
  const b = boot();
  const used = new Set(b.programmi.map(p => p.codice));
  const next = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').find(c => !used.has(c)) || '';
  openSheet(`
    <h2>Nuovo programma</h2>
    <p class="sheet-sub">Per il prossimo bimestre: puoi partire da una copia di un programma che hai già.</p>
    <div class="grid2">
      <label class="field">Codice
        <input id="npCod" type="text" autocomplete="off" value="${esc(next)}" maxlength="12">
      </label>
      <label class="field">Copia da
        <select id="npFrom"><option value="">— vuoto —</option>${b.programmi.map(p => `<option value="${esc(p.codice)}"${p.codice === activeProgram() ? ' selected' : ''}>${esc(p.codice)}</option>`).join('')}</select>
      </label>
    </div>
    <label class="field">Descrizione
      <input id="npDesc" type="text" autocomplete="off" placeholder="es. Gennaio-febbraio">
    </label>
    <button class="btn" id="npSave">Crea programma</button>
  `, body => {
    $('#npSave', body).onclick = () => {
      const codice = $('#npCod', body).value.trim();
      if (!codice) { toast('Scrivi il codice'); return; }
      if (/^[=+\-@]/.test(codice)) { toast('Il codice non può cominciare con ' + codice[0]); return; }
      if (used.has(codice)) { toast(`Il programma ${codice} esiste già`); return; }
      const from = $('#npFrom', body).value;
      const descrizione = $('#npDesc', body).value.trim();
      b.programmi.push({ codice, descrizione });
      const giorni = {};
      b.giorni.forEach(g => { giorni[g] = from ? planOf(from, g).map(itemOf) : []; });
      Object.entries(giorni).forEach(([g, items]) => {
        b.programma = b.programma.concat(items.map((it, i) => ({ programma: codice, giorno: g, ordine: i + 1, ...it })));
      });
      saveBoot();
      queue({ type: 'program', programma: codice, giorni, descrizione });
      flush();
      closeSheet();
      toast(`Programma ${codice} creato`);
      render();
    };
  });
}

/* Trascinamento con pressione lunga dentro una lista (riordino degli esercizi di un giorno).
   Restituisce la funzione che toglie gli ascoltatori, da chiamare alla chiusura del pannello. */
const deDrag = { justDropped: false };
function setupListDrag(list, rowSel, onDrop) {
  if (!list) return () => {};
  let timer = null, start = null, row = null, ph = null, offset = 0, active = false;
  list.addEventListener('pointerdown', e => {
    const r = e.target.closest(rowSel);
    if (!r || e.button > 0 || active) return;
    start = { x: e.clientX, y: e.clientY };
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      active = true;
      row = r;
      const rect = r.getBoundingClientRect();
      offset = start.y - rect.top;
      ph = document.createElement('div');
      ph.className = 'de-row placeholder';
      ph.style.height = rect.height + 'px';
      r.parentNode.insertBefore(ph, r);
      Object.assign(r.style, { position: 'fixed', left: rect.left + 'px', width: rect.width + 'px', top: rect.top + 'px', margin: 0, zIndex: 70 });
      r.classList.add('dragging');
      if (navigator.vibrate) navigator.vibrate(25);
    }, 300);
  });
  const move = e => {
    if (!active) {
      if (timer && start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) { clearTimeout(timer); timer = null; }
      return;
    }
    row.style.top = (e.clientY - offset) + 'px';
    const after = $$(rowSel, list).filter(r => r !== row).find(r => { const b = r.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; });
    if (after) list.insertBefore(ph, after); else list.appendChild(ph);
  };
  const end = () => {
    clearTimeout(timer); timer = null;
    if (!active) return;
    active = false;
    deDrag.justDropped = true;
    setTimeout(() => { deDrag.justDropped = false; }, 350);
    list.insertBefore(row, ph);
    ph.parentNode.removeChild(ph);
    row.removeAttribute('style');
    row.classList.remove('dragging');
    const order = $$(rowSel, list).map(r => Number(r.dataset.i));
    row = null;
    if (order.some((v, i) => v !== i)) onDrop(order);
  };
  const noScroll = e => { if (active) e.preventDefault(); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
  document.addEventListener('touchmove', noScroll, { passive: false });
  list.addEventListener('contextmenu', e => { if (active || timer) e.preventDefault(); });
  return () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    document.removeEventListener('touchmove', noScroll);
  };
}

/* ------------------------------------------------------------------ */
/* Storico e impostazioni                                              */
/* ------------------------------------------------------------------ */

let recentLoading = false;
const sessCache = {}; // id → { session, serie } letti dal foglio
const histCache = {}; // norm(nome) → sessioni dell'esercizio (risposta di history)

/** 1RM stimato (Epley), come la colonna O del Log. */
function e1rm(carico, rip) { return rip > 0 && carico > 0 ? Math.round(carico * (1 + rip / 30) * 10) / 10 : 0; }
/** "42,5 × 10/10/9*": il carico (a corpo libero col peso corporeo) si ripete solo quando cambia. */
function setsTxt(serie) {
  return serie.filter(x => x.tipo !== 'riscaldamento')
    .map((x, i, a) => (i === 0 || tot(x) !== tot(a[i - 1]) ? fmtN(tot(x)) + ' × ' : '') + x.rip + (x.cedimento ? '*' : '')).join('/');
}
/** "99,6 kg (corpo 89,6 + 10)" a corpo libero, altrimenti "42,5 kg". */
function caricoTxt(carico, pc) {
  if (!(pc > 0)) return `${fmtN(carico)} kg`;
  const c = Number(carico) || 0;
  return `${fmtN(rq(pc + c))} kg (corpo ${fmtN(pc)}${c ? ` ${c > 0 ? '+' : '−'} ${fmtN(Math.abs(c))}` : ''})`;
}
/** Le modifiche ancora in coda valgono già: le applico ai dati letti dal foglio. */
function applyPending(serie) {
  let out = serie.map(s => ({ ...s }));
  state.outbox.forEach(o => {
    if (o.type === 'update') { const s = out.find(x => x.id === o.id); if (s) Object.assign(s, o.patch); }
    else if (o.type === 'delete') out = out.filter(x => x.id !== o.id);
  });
  return out;
}
const TIPI = [['normale', 'Normale'], ['drop', 'Drop set'], ['riscaldamento', 'Riscaldamento']];
function tipoLabel(t) { return (TIPI.find(x => x[0] === t) || TIPI[0])[1]; }

function renderHistory() {
  $$('#histSeg button').forEach(b => b.classList.toggle('on', b.dataset.t === state.histTab));
  if (state.histTab === 'ex') { renderHistExercises(); return; }
  if (state.histTab === 'prog') { renderProgress(); return; }
  drawSessions();
  if (Date.now() - (state.recentAt || 0) > 30000) refreshSessions();
}

function sessRow(s) {
  const live = state.cur && s.id === state.cur.id;
  return `<button class="li sess" data-id="${esc(s.id)}">
      <span class="nm"><b>${esc(prettyDate(s.data))} · ${esc(s.giorno || 'libero')}</b><small>Programma ${esc(s.programma || '–')}${s.inizio ? ' · ' + esc(s.inizio) + (s.fine ? '–' + esc(s.fine) : '') : ''}${live ? ' · in corso' : ''}</small></span>
      <span class="r"><b>${s.serie || 0} serie</b><small>${s.volume ? fmtN(s.volume) + ' kg' : ''}</small></span><span class="chev">›</span></button>`;
}

function drawSessions() {
  const list = state.recent || [];
  const more = state.recentTotal && state.recentTotal > list.length;
  $('#histBody').innerHTML = `<div class="card list" id="histList">${list.length ? list.map(sessRow).join('') : '<p class="muted">Ancora nessun allenamento.</p>'}</div>
    ${more ? '<button class="btn ghost" id="histMore">Carica altri</button>' : ''}`;
  $$('#histList .sess').forEach(b => { b.onclick = () => openSessionDetail(b.dataset.id); });
  const m = $('#histMore');
  if (m) m.onclick = () => refreshSessions(list.length);
}

async function refreshSessions(offset = 0) {
  if (recentLoading || !configured() || !navigator.onLine) return;
  recentLoading = true;
  try {
    const data = await api('sessions', { limit: 30, offset });
    const via = s => !state.outbox.some(o => o.type === 'deleteSession' && o.id === s.id);
    const prima = state.recent || [];
    state.recent = offset ? prima.concat(data.sessioni.filter(s => via(s) && !prima.some(x => x.id === s.id))) : data.sessioni.filter(via);
    state.recentTotal = data.totale;
    state.recentAt = Date.now();
    store.set('recent', state.recent);
  } catch { /* resta la copia sul telefono */ }
  recentLoading = false;
  if (state.view === 'history' && state.histTab === 'sess') drawSessions();
}

function renderHistExercises() {
  if (!$('#hxQ')) {
    $('#histBody').innerHTML = `<div class="card"><input class="search" id="hxQ" type="search" placeholder="Cerca esercizio" autocomplete="off"></div>
      <div class="card list" id="hxList"></div>`;
    $('#hxQ').oninput = drawHistExercises;
  }
  drawHistExercises();
}
function drawHistExercises() {
  const ok = cerca($('#hxQ').value);
  const list = boot().esercizi.filter(e => e.ultimaData)
    .filter(e => ok(e.nome + ' ' + e.gruppoMuscolare))
    .sort((a, b) => (a.ultimaData < b.ultimaData ? 1 : a.ultimaData > b.ultimaData ? -1 : a.nome.localeCompare(b.nome, 'it')));
  $('#hxList').innerHTML = list.map(e => `<button class="li db-item" data-n="${esc(e.nome)}">
      <span class="nm"><div>${esc(e.nome)}</div><div class="meta">${esc(e.gruppoMuscolare || '')}</div></span>
      <span class="meta right">${esc(relDay(e.ultimaData))}</span><span class="chev">›</span></button>`).join('')
    || '<p class="muted">Nessun esercizio con allenamenti registrati.</p>';
  $$('#hxList .db-item').forEach(b => { b.onclick = () => openExerciseHistory(b.dataset.n); });
}

/* ---------- dettaglio di un allenamento ---------- */

function showSessionDetail(id) {
  openSheet(`<div id="sdBox" data-id="${esc(id)}"></div>`, () => drawSessionDetail(id));
}
async function openSessionDetail(id) {
  showSessionDetail(id);
  if (!configured() || !navigator.onLine) return;
  try {
    const d = await api('session', { id });
    sessCache[id] = { session: d.session, serie: d.serie };
  } catch (err) {
    if (!sessCache[id]) sessCache[id] = { error: err.message };
  }
  drawSessionDetail(id);
}

function sessionSummary(serie) {
  const valide = serie.filter(s => s.tipo !== 'riscaldamento');
  return { serie: valide.length, volume: volumeOf(valide) };
}

function drawSessionDetail(id) {
  const box = $('#sdBox');
  if (!box || box.dataset.id !== id) return;
  const meta = (state.recent || []).find(s => s.id === id) || {};
  const c = sessCache[id];
  const ses = Object.assign({}, meta, (c && c.session) || {});
  const live = state.cur && state.cur.id === id;
  const serie = c && c.serie ? applyPending(c.serie) : null;
  const sum = serie ? sessionSummary(serie) : meta;
  const sub = [`Programma ${ses.programma || '–'}`, ses.inizio ? ses.inizio + (ses.fine ? '–' + ses.fine : '') : '',
    sum.serie !== undefined ? `${sum.serie} serie` : '', sum.volume ? fmtN(sum.volume) + ' kg' : ''].filter(Boolean).join(' · ');
  let html = `<h2>${esc(ses.giorno || 'Allenamento')} · ${esc(prettyDate(ses.data))}</h2><p class="sheet-sub">${esc(sub)}</p>`;
  if (!serie) {
    html += `<p class="muted">${c && c.error ? 'Non riesco a leggere le serie: ' + esc(c.error)
      : configured() && navigator.onLine ? 'Carico le serie dal foglio…' : 'Serve la rete per leggere le serie dal foglio.'}</p>`;
    box.innerHTML = html;
    return;
  }
  if (live) html += '<p class="muted small">È l\'allenamento in corso: le serie le modifichi dalla schermata Allenamento.</p>';
  const gruppi = [];
  serie.forEach(s => {
    const k = vk(s.esercizio, s.mono);
    let g = gruppi.find(x => x.k === k);
    if (!g) { g = { k, nome: s.esercizio, mono: Boolean(s.mono), serie: [] }; gruppi.push(g); }
    g.serie.push(s);
  });
  html += gruppi.map(g => `<div class="sd-ex"><b>${esc(g.nome)}</b>${g.mono ? '<span class="tag-mono">Monolaterale</span>' : ''}
      <button class="pill" data-hist="${esc(g.nome)}" data-mono="${g.mono ? 1 : 0}">Storico</button></div>
    <div class="sd-list">${g.serie.sort((a, b) => a.n - b.n).map(s => {
      const label = s.tipo === 'drop' ? 'D' : s.tipo === 'riscaldamento' ? 'R' : s.n;
      const tags = [s.tipo !== 'normale' ? tipoLabel(s.tipo).toLowerCase() : '', s.cedimento ? 'cedimento' : '', s.note || ''].filter(Boolean).join(' · ');
      return `<button class="set-li" data-id="${esc(s.id)}"${live ? ' disabled' : ''}><span class="n${s.cedimento ? ' ced' : ''}">${label}</span>
        <span class="v">${esc(caricoTxt(s.carico, s.pc))} × ${s.rip}</span><span class="t">${esc(tags)}</span>${live ? '' : '<span class="chev">›</span>'}</button>`;
    }).join('')}</div>`).join('') || '<p class="muted">Nessuna serie.</p>';
  if (!live) html += '<div class="sp lg"></div><button class="btn danger" id="sdDel">Elimina allenamento</button>';
  box.innerHTML = html;
  $$('[data-hist]', box).forEach(b => { b.onclick = () => openExerciseHistory(b.dataset.hist, b.dataset.mono === '1'); });
  if (live) return;
  $$('.set-li', box).forEach(b => { b.onclick = () => openSetEdit(id, serie.find(s => s.id === b.dataset.id)); });
  $('#sdDel', box).onclick = () => {
    confirmSheet({
      title: 'Eliminare l\'allenamento?',
      text: `${esc(ses.giorno || 'Allenamento')} di ${esc(prettyDate(ses.data).toLowerCase())}: spariscono la sessione e tutte le sue ${serie.length} serie, anche dal foglio. Non si può annullare.`,
      ok: 'Elimina', danger: true,
      onCancel: () => showSessionDetail(id),
      onOk: () => {
        queue({ type: 'deleteSession', id });
        delete sessCache[id];
        state.recent = (state.recent || []).filter(s => s.id !== id);
        if (state.recentTotal) state.recentTotal--;
        store.set('recent', state.recent);
        dopoModificaStorico();
        closeSheet();
        toast('Allenamento eliminato');
        render();
      },
    });
  };
}

/** Dopo una modifica dallo storico: riepilogo aggiornato, cache degli esercizi da rileggere, ultime volte da ricaricare. */
function dopoModificaStorico(sessId) {
  const c = sessId && sessCache[sessId];
  if (c && c.serie) {
    const r = (state.recent || []).find(s => s.id === sessId);
    if (r) { Object.assign(r, sessionSummary(applyPending(c.serie))); store.set('recent', state.recent); }
  }
  Object.keys(histCache).forEach(k => delete histCache[k]);
  state.bootStale = true;
  flush();
}

function openSetEdit(sessId, set) {
  if (!set) return;
  openSheet(`<h2>${esc(set.esercizio)} · serie ${set.n}</h2>
    <p class="sheet-sub">${esc(prettyDate(set.data))}${set.mono ? ' · monolaterale' : ''}${set.pc > 0 ? ` · peso corporeo ${fmtN(set.pc)} kg` : ''}</p>
    <div class="grid2">
      <label class="field">${set.pc > 0 ? 'In più (kg)' : 'Carico (kg)'}<input id="seCar" type="text" inputmode="decimal" autocomplete="off" value="${fmtN(set.carico)}"></label>
      <label class="field">Ripetizioni<input id="seRip" type="text" inputmode="numeric" autocomplete="off" value="${set.rip}"></label>
    </div>
    <div class="field">Tipo
      <div class="seg" id="seTipo">${TIPI.map(([t, l]) => `<button type="button" data-t="${t}" class="${set.tipo === t ? 'on' : ''}">${l}</button>`).join('')}</div>
    </div>
    <div class="opt-row"><button class="toggle${set.cedimento ? ' on' : ''}" id="seCed">Cedimento</button></div>
    <label class="field">Note<input id="seNote" type="text" autocomplete="off" value="${esc(set.note || '')}"></label>
    <button class="btn" id="seSave">Salva</button>
    <div class="sp"></div>
    <div class="row-btns"><button class="btn ghost" id="seBack">Indietro</button><button class="btn danger" id="seDel">Elimina serie</button></div>`, body => {
    ['#seCar', '#seRip'].forEach(s => selectOnFocus($(s, body)));
    let tipo = set.tipo;
    $$('#seTipo button', body).forEach(b => { b.onclick = () => { tipo = b.dataset.t; $$('#seTipo button', body).forEach(x => x.classList.toggle('on', x === b)); }; });
    $('#seCed', body).onclick = e => e.currentTarget.classList.toggle('on');
    $('#seBack', body).onclick = () => showSessionDetail(sessId);
    $('#seSave', body).onclick = () => {
      const carico = rq(numIn($('#seCar', body).value));
      const rip = Math.round(numIn($('#seRip', body).value));
      if (carico < 0 || rip < 0) { toast('Carico e ripetizioni non possono essere negativi'); return; }
      const nuovo = { carico, rip, tipo, cedimento: $('#seCed', body).classList.contains('on'), note: $('#seNote', body).value.trim() };
      const patch = {};
      Object.keys(nuovo).forEach(k => { if (nuovo[k] !== (k === 'note' ? set.note || '' : set[k])) patch[k] = nuovo[k]; });
      if (Object.keys(patch).length) {
        queue({ type: 'update', id: set.id, patch });
        const c = sessCache[sessId];
        const orig = c && c.serie && c.serie.find(s => s.id === set.id);
        if (orig) Object.assign(orig, patch);
        dopoModificaStorico(sessId);
        toast('Serie aggiornata');
      }
      showSessionDetail(sessId);
    };
    $('#seDel', body).onclick = () => {
      const c = sessCache[sessId];
      const meta = (state.recent || []).find(s => s.id === sessId) || {};
      queue({ type: 'delete', id: set.id });
      if (c && c.serie) c.serie = c.serie.filter(s => s.id !== set.id);
      dopoModificaStorico(sessId);
      showSessionDetail(sessId);
      toast(`Serie ${set.n} eliminata`, {
        label: 'Annulla',
        fn: () => {
          const del = state.outbox.find(o => free(o) && o.type === 'delete' && o.id === set.id);
          if (del) { state.outbox = state.outbox.filter(o => o !== del); saveOutbox(); }
          else queue({ type: 'add', set: { ...set, programma: meta.programma || '' } });
          if (c && c.serie && !c.serie.some(s => s.id === set.id)) c.serie.push(set);
          dopoModificaStorico(sessId);
          if ($('#sdBox')) drawSessionDetail(sessId);
        },
      });
    };
  });
}

/* ---------- storico di un esercizio ---------- */

/** Tutte le sessioni di un esercizio dal foglio (le due varianti insieme), in histCache. */
async function loadHist(nome) {
  const k = norm(nome);
  if (!configured() || !navigator.onLine) return;
  try {
    const d = await api('history', { esercizio: nome, limit: 500 });
    histCache[k] = d.sessioni;
  } catch (err) {
    if (!histCache[k]) histCache[k] = { error: err.message };
  }
}

async function openExerciseHistory(nome, mono) {
  const k = norm(nome);
  let variante = mono;
  const show = () => drawExerciseHistory(nome, variante, v => { variante = v; show(); });
  openSheet(`<div id="ehBox" data-k="${esc(k)}"></div>`, () => show());
  await loadHist(nome);
  const box = $('#ehBox');
  if (box && box.dataset.k === k) show();
}

/** Scheda esercizio (Database): ultima volta e record di sempre della variante scelta. */
function drawExStats(nome, mb, variante, setVariante) {
  const box = $('#eeStats');
  if (!box) return;
  const mono = mb && variante;
  const u = boot().ultime[vk(nome, mono)];
  const data = histCache[norm(nome)];
  let rec = null;
  if (Array.isArray(data)) {
    variantSessions(data, mono).forEach(r => { if (r.top && (!rec || r.top.e1rm > rec.e1rm)) rec = { ...r.top, data: r.data }; });
  }
  const recTxt = rec ? `<b>${fmtN(rec.e1rm)} kg</b><span>1RM stimato · ${fmtN(rec.carico)} × ${rec.rip} · ${esc(shortDay(rec.data))}</span>`
    : `<b>–</b><span>${Array.isArray(data) ? 'nessuna serie registrata' : data && data.error ? 'non riesco a leggerlo' : configured() && navigator.onLine ? 'lo leggo dal foglio…' : 'serve la rete'}</span>`;
  const lastTxt = u ? `<b>${esc(setsTxt(u.serie))}</b><span>${u.partenza ? 'valori di partenza' : esc(relDay(u.data))}</span>` : '<b>–</b><span>mai fatto</span>';
  box.innerHTML = `${mb ? monoSeg('eeVar', mono) : ''}
    <div class="stats ee-stats">
      <div class="stat"><small>Ultima volta</small>${lastTxt}</div>
      <div class="stat"><small>Record di sempre</small>${recTxt}</div>
    </div>
    <button class="btn ghost" id="eeHist">Storico e grafico</button>`;
  const seg = $('#eeVar', box);
  if (seg) bindMonoSeg(seg, v => setVariante(v));
  $('#eeHist', box).onclick = () => openExerciseHistory(nome, mono);
}

/** Le sessioni di una variante (mono o bi), dalla più recente, con i numeri che servono. */
function variantSessions(sessioni, mono) {
  const out = [];
  sessioni.forEach(x => {
    const serie = applyPending(x.serie).filter(s => Boolean(s.mono) === mono).sort((a, b) => a.n - b.n);
    if (!serie.length) return;
    const valide = serie.filter(s => s.tipo !== 'riscaldamento');
    let top = null;
    valide.forEach(s => { const e = e1rm(tot(s), s.rip); if (!top || e > top.e1rm) top = { e1rm: e, carico: tot(s), rip: s.rip }; });
    out.push({
      sessione: x.sessione, data: x.data, giorno: x.giorno, serie,
      top, maxCarico: valide.reduce((m, s) => Math.max(m, tot(s)), 0),
      volume: volumeOf(valide),
    });
  });
  return out.sort((a, b) => (a.data < b.data ? 1 : a.data > b.data ? -1 : 0));
}

function drawExerciseHistory(nome, variante, setVariante) {
  const box = $('#ehBox');
  if (!box) return;
  const ex = exOf(nome);
  const data = histCache[norm(nome)];
  let html = `<h2>${esc(ex ? ex.nome : nome)}</h2><p class="sheet-sub">${esc([ex && ex.gruppoMuscolare, ex && ex.attrezzo].filter(Boolean).join(' · ') || 'Storico')}</p>`;
  if (!Array.isArray(data)) {
    html += `<p class="muted">${data && data.error ? 'Non riesco a leggere lo storico: ' + esc(data.error)
      : configured() && navigator.onLine ? 'Carico lo storico dal foglio…' : 'Serve la rete per leggere lo storico dal foglio.'}</p>`;
    box.innerHTML = html;
    return;
  }
  // lateralità vincolata: contano solo i dati del bilaterale
  const per = { bi: variantSessions(data, false), mono: monoBi(nome) ? variantSessions(data, true) : [] };
  const ci = [per.bi.length ? false : null, per.mono.length ? true : null].filter(v => v !== null);
  if (!ci.length) { box.innerHTML = html + '<p class="muted">Ancora nessuna serie registrata.</p>'; return; }
  if (variante === undefined || !ci.includes(variante)) {
    variante = ci.length === 1 ? ci[0] : (per.mono[0].data > per.bi[0].data);
  }
  const rows = variante ? per.mono : per.bi;
  if (ci.length === 2) html += monoSeg('ehMono', variante);
  else if (variante) html += '<span class="tag-mono">Monolaterale</span>';
  let recE = null, recC = null;
  rows.forEach(r => {
    if (r.top && (!recE || r.top.e1rm > recE.e1rm)) recE = { ...r.top, data: r.data };
    r.serie.filter(s => s.tipo !== 'riscaldamento').forEach(s => {
      if (!recC || tot(s) > recC.carico || (tot(s) === recC.carico && s.rip > recC.rip)) recC = { carico: tot(s), rip: s.rip, data: r.data };
    });
  });
  html += `<div class="stats">
      <div class="stat"><small>Record 1RM stimato</small><b>${recE ? fmtN(recE.e1rm) + ' kg' : '–'}</b><span>${recE ? `${fmtN(recE.carico)} × ${recE.rip} · ${esc(shortDay(recE.data))}` : ''}</span></div>
      <div class="stat"><small>Carico massimo</small><b>${recC ? fmtN(recC.carico) + ' kg' : '–'}</b><span>${recC ? `× ${recC.rip} · ${esc(shortDay(recC.data))}` : ''}</span></div>
    </div>
    <div class="chart-title">1RM stimato per allenamento (kg)</div>
    <div class="chart" id="ehChart"></div>
    ${repRecordsHtml(rows)}
    <div class="sec-label">${rows.length} ${rows.length === 1 ? 'allenamento' : 'allenamenti'}</div>
    <div class="card list eh-list">${rows.map(r => `<button class="li sess" data-s="${esc(r.sessione)}">
        <span class="nm"><b>${esc(prettyDate(r.data))} · ${esc(r.giorno || 'libero')}</b><small>${esc(setsTxt(r.serie))}</small></span>
        <span class="r"><b>${r.top ? fmtN(r.top.e1rm) : '–'}</b><small>1RM stim.</small></span><span class="chev">›</span></button>`).join('')}</div>`;
  box.innerHTML = html;
  const seg = $('#ehMono', box);
  if (seg) bindMonoSeg(seg, v => setVariante(v));
  $$('.eh-list .sess', box).forEach(b => { b.onclick = () => openSessionDetail(b.dataset.s); });
  // un punto per giorno: se quel giorno l'hai fatto due volte conta la sessione migliore
  const perGiorno = {};
  rows.forEach(r => { if (r.top && (!perGiorno[r.data] || r.top.e1rm > perGiorno[r.data].top.e1rm)) perGiorno[r.data] = r; });
  const pts = Object.values(perGiorno).sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : 0));
  drawChart($('#ehChart', box), pts, variante ? 'var(--mono)' : 'var(--bi)', recE);
}

/**
 * Record per ripetizioni dello storico: per ogni numero di rip che hai fatto, il carico più alto sollevato
 * per almeno tante rip (se viene da una serie con più rip lo dice).
 */
function repRecordsHtml(rows) {
  const per = {};
  rows.forEach(r => {
    const p = perRipDi(r.serie, r.data);
    Object.keys(p).forEach(k => { if (!per[k] || p[k].carico > per[k].carico) per[k] = p[k]; });
  });
  const rips = Object.keys(per).map(Number).sort((a, b) => a - b);
  if (!rips.length) return '';
  return `<div class="sec-label">Record per ripetizioni</div>
    <div class="sum-list rm-list">${rips.map(R => {
      const b = rmDa(per, R);
      return `<div class="sum-row"><span class="rm-r">${R} rip</span><span class="nm"><b>${fmtN(b.carico)} kg</b>
        <small>${b.rip > R ? `fatto × ${b.rip} · ` : ''}${esc(prettyDate(b.data))}</small></span></div>`;
    }).join('')}</div>`;
}

/** Valori "tondi" per la griglia: passo 1, 2, 2,5 o 5 per una potenza di 10. */
function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

/** Linea dell'1RM stimato nel tempo (una sola serie, un solo asse). Tocco/trascino: valore della sessione più vicina. */
function drawChart(el, pts, color, rec) {
  if (!el) return;
  if (!pts.length) { el.innerHTML = '<p class="muted small">Solo serie di riscaldamento: niente da disegnare.</p>'; return; }
  const W = Math.max(260, Math.round(el.clientWidth || 320)), H = 180, L = 40, R = 14, T = 14, B = 24;
  const ys = pts.map(p => p.top.e1rm);
  let lo = Math.min(...ys), hi = Math.max(...ys);
  const span = Math.max(hi - lo, hi * 0.08, 2);
  const step = niceStep(span / 3);
  lo = Math.max(0, Math.floor((lo - span * 0.2) / step) * step);
  hi = Math.ceil((hi + span * 0.2) / step) * step;
  const t = p => parseDate(p.data).getTime();
  const t0 = t(pts[0]), t1 = t(pts[pts.length - 1]);
  const x = p => (t1 === t0 ? (L + W - R) / 2 : L + (t(p) - t0) / (t1 - t0) * (W - L - R));
  const y = v => T + (hi - v) / (hi - lo || 1) * (H - T - B);
  let g = '';
  for (let v = lo; v <= hi + 1e-9; v += step) {
    g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" class="ax">${fmtN(rq(v))}</text>`;
  }
  const xl = [pts[0]].concat(pts.length > 1 ? [pts[pts.length - 1]] : []);
  g += xl.map((p, i) => `<text x="${x(p)}" y="${H - 6}" text-anchor="${pts.length === 1 ? 'middle' : i === 0 ? 'start' : 'end'}" class="ax">${esc(shortDay(p.data))}</text>`).join('');
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p).toFixed(1)},${y(p.top.e1rm).toFixed(1)}`).join('');
  const last = pts[pts.length - 1];
  const isRec = p => rec && p.top.e1rm === rec.e1rm && p.data === rec.data;
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="1RM stimato per allenamento: da ${fmtN(pts[0].top.e1rm)} a ${fmtN(last.top.e1rm)} kg">
      ${g}
      <line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>
      <path d="${path}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      ${pts.map(p => `<circle cx="${x(p)}" cy="${y(p.top.e1rm)}" r="${isRec(p) ? 5.5 : 4}" fill="${color}" class="dot"/>`).join('')}
      <text x="${Math.min(x(last), W - R)}" y="${y(last.top.e1rm) - 10}" text-anchor="${pts.length === 1 ? 'middle' : 'end'}" class="lbl">${fmtN(last.top.e1rm)}</text>
    </svg><div class="tip" hidden></div>
    ${pts.length === 1 ? '<p class="muted small">Con il prossimo allenamento vedi l\'andamento.</p>' : ''}`;
  const svg = $('svg', el), tip = $('.tip', el), cross = $('.cross', el);
  const pick = ev => {
    const r = svg.getBoundingClientRect();
    const px = (ev.clientX - r.left) * (W / r.width);
    let best = pts[0];
    pts.forEach(p => { if (Math.abs(x(p) - px) < Math.abs(x(best) - px)) best = p; });
    const cx = x(best);
    cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('visibility', 'visible');
    tip.innerHTML = `<b>${fmtN(best.top.e1rm)} kg</b>${isRec(best) ? ' · record' : ''}<br>${esc(prettyDate(best.data))} · ${fmtN(best.top.carico)} × ${best.top.rip}`;
    tip.hidden = false;
    const left = cx * (r.width / W);
    tip.style.left = Math.max(70, Math.min(r.width - 70, left)) + 'px';
  };
  svg.addEventListener('pointerdown', pick);
  svg.addEventListener('pointermove', ev => { if (ev.pointerType === 'mouse' || ev.buttons) pick(ev); });
  svg.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
}

/* ------------------------------------------------------------------ */
/* Riepilogo di fine allenamento                                       */
/* ------------------------------------------------------------------ */

/** Serie migliore per 1RM stimato (riscaldamento escluso; carico = peso sollevato): { e1rm, carico, rip } o null. */
function topOf(serie) {
  let top = null;
  serie.filter(x => x.tipo !== 'riscaldamento').forEach(x => {
    const e = e1rm(tot(x), x.rip);
    if (e > 0 && (!top || e > top.e1rm)) top = { e1rm: e, carico: tot(x), rip: x.rip };
  });
  return top;
}
/** Carico più alto (a parità, più ripetizioni), riscaldamento escluso. */
function maxOf(serie) {
  let m = null;
  serie.filter(x => x.tipo !== 'riscaldamento' && tot(x) > 0 && x.rip > 0).forEach(x => {
    if (!m || tot(x) > m.carico || (tot(x) === m.carico && x.rip > m.rip)) m = { carico: tot(x), rip: x.rip };
  });
  return m;
}
/** Minuti tra due ore "HH:mm" (oltre la mezzanotte conta il giorno dopo); null se manca un'ora. */
function minuti(inizio, fine) {
  const t = s => { const m = /^(\d{1,2}):(\d{2})$/.exec(s || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const a = t(inizio), b = t(fine);
  if (a === null || b === null) return null;
  return b >= a ? b - a : b + 1440 - a;
}
function fmtDur(min) {
  if (min === null || min === undefined) return '–';
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${pad(min % 60)}`;
}
/** Differenza colorata: verde se sale, rosso se scende. pct = in percentuale sul valore di prima. */
function deltaHtml(ora, prima, { unit = '', pct = false, soglia = 0, neutro = false } = {}) {
  if (ora === null || ora === undefined || prima === null || prima === undefined) return '';
  const d = rq(ora - prima);
  if (Math.abs(d) <= soglia) return '<span class="dl same">=</span>';
  const v = pct ? (prima ? Math.round(d / prima * 100) : 0) : d;
  if (pct && !v) return '<span class="dl same">=</span>';
  return `<span class="dl ${neutro ? 'same' : d > 0 ? 'up' : 'down'}">${d > 0 ? '▲ +' : '▼ −'}${fmtN(Math.abs(v))}${pct ? '%' : unit}</span>`;
}

/** I numeri del riepilogo, presi prima che l'allenamento diventi "l'ultima volta". */
function buildSummary(cur, sets, fine) {
  const gruppi = [];
  [...sets].sort((a, b) => (a.ordine || 0) - (b.ordine || 0) || a.n - b.n).forEach(s => {
    const k = vk(s.esercizio, s.mono);
    let g = gruppi.find(x => x.k === k);
    if (!g) { g = { k, nome: s.esercizio, mono: Boolean(s.mono), serie: [] }; gruppi.push(g); }
    g.serie.push(s);
  });
  const esercizi = gruppi.map(g => {
    const top = topOf(g.serie), max = maxOf(g.serie);
    let last = cur.ultime[g.k] || ultimaDi(g.k, cur.programma, cur.id);
    if (last && last.sessione === cur.id) last = null;
    const rec = recordDi(cur, g.k);
    const records = [];
    if (rec && top && top.e1rm > rec.e1rm) records.push({ cosa: '1RM stimato', nuovo: top.e1rm, prima: rec.e1rm, come: `${fmtN(top.carico)} × ${top.rip}` });
    const recMax = rec && max && max.carico > rec.maxCarico;
    if (recMax) records.push({ cosa: 'Carico massimo', nuovo: max.carico, prima: rec.maxCarico, come: `× ${max.rip}` });
    // record a quelle ripetizioni (non ripetuto se è già il carico massimo di sempre)
    let rr = null;
    if (rec && !recMax) {
      g.serie.filter(x => x.tipo !== 'riscaldamento' && x.rip > 0).forEach(x => {
        const prima = rmDa(rec.perRip, x.rip, cur.id);
        if (!prima || tot(x) <= prima.carico) return;
        if (!rr || tot(x) > rr.nuovo || (tot(x) === rr.nuovo && x.rip > rr.rip)) rr = { rip: x.rip, nuovo: tot(x), prima: prima.carico };
      });
    }
    if (rr) records.push({ cosa: `Record a ${rr.rip} rip`, nuovo: rr.nuovo, prima: rr.prima, come: `${fmtN(rr.nuovo)} × ${rr.rip}` });
    return { nome: g.nome, mono: g.mono, top, lastTop: last ? topOf(last.serie) : null, partenza: Boolean(last && last.partenza), records, txt: setsTxt(g.serie) };
  });
  const prev = (state.recent || [])
    .filter(s => s.id !== cur.id && s.giorno === cur.giorno && s.programma === cur.programma && s.data <= cur.data)
    .sort((a, b) => (a.data < b.data ? 1 : a.data > b.data ? -1 : (a.inizio || '') < (b.inizio || '') ? 1 : -1))[0];
  return {
    giorno: cur.giorno, programma: cur.programma, data: cur.data, inizio: cur.inizio, fine,
    durata: minuti(cur.inizio, fine), ...sessionSummary(sets), esercizi,
    prev: prev ? { data: prev.data, serie: prev.serie, volume: prev.volume, durata: minuti(prev.inizio, prev.fine) } : null,
  };
}

function openSummary(r) {
  const p = r.prev;
  const nRec = r.esercizi.reduce((t, e) => t + (e.records.length ? 1 : 0), 0);
  const recs = r.esercizi.filter(e => e.records.length);
  const exRow = e => {
    const right = !e.top ? '<span class="dl same">–</span>'
      : !e.lastTop ? '<span class="dl same">prima volta</span>'
        : deltaHtml(e.top.e1rm, e.lastTop.e1rm, { unit: ' kg', soglia: 0.05 });
    return `<div class="sum-row"><span class="nm"><b>${esc(e.nome)}</b>${e.mono ? ' <span class="tag-mono">Mono</span>' : ''}
      <small>${esc(e.txt)}${e.top ? ` · 1RM ${fmtN(e.top.e1rm)}` : ''}${e.lastTop ? ` (${e.partenza ? 'partenza' : 'prima'} ${fmtN(e.lastTop.e1rm)})` : ''}</small></span>${right}</div>`;
  };
  openSheet(`
    <h2>Allenamento finito</h2>
    <p class="sheet-sub">${esc(r.giorno)} · programma ${esc(r.programma)}${r.inizio ? ` · ${esc(r.inizio)}–${esc(r.fine)}` : ''}</p>
    <div class="stats sum-stats">
      <div class="stat"><small>Durata</small><b>${fmtDur(r.durata)}</b><span>${p ? deltaHtml(r.durata, p.durata, { unit: ' min', neutro: true }) : ''}</span></div>
      <div class="stat"><small>Serie</small><b>${r.serie}</b><span>${p ? deltaHtml(r.serie, p.serie) : ''}</span></div>
      <div class="stat"><small>Volume</small><b>${fmtN(r.volume)} kg</b><span>${p ? deltaHtml(r.volume, p.volume, { pct: true }) : ''}</span></div>
      <div class="stat"><small>Record battuti</small><b>${nRec}</b><span>${r.esercizi.length} ${r.esercizi.length === 1 ? 'esercizio' : 'esercizi'}</span></div>
    </div>
    <p class="muted small">${p ? `Le frecce confrontano con ${esc(r.giorno)} di ${esc(prettyDate(p.data).toLowerCase())}.` : `Prima volta di ${esc(r.giorno)} dal 30/11: dalla prossima vedi il confronto.`}</p>
    ${recs.length ? `<div class="sec-label">Nuovi record</div><div class="sum-list">${recs.map(e => e.records.map(x => `<div class="sum-row rec">
      <span class="nm"><b>${esc(e.nome)}</b>${e.mono ? ' <span class="tag-mono">Mono</span>' : ''}<small>${esc(x.cosa)} · ${esc(x.come)} · prima ${fmtN(x.prima)} kg</small></span>
      <span class="rec-badge">${fmtN(x.nuovo)} kg</span></div>`).join('')).join('')}</div>` : ''}
    <div class="sec-label">Rispetto all'ultima volta · 1RM stimato</div>
    <div class="sum-list">${r.esercizi.map(exRow).join('')}</div>
    <div class="sp lg"></div>
    <button class="btn" id="sumOk">Fatto</button>`, body => {
    $('#sumOk', body).onclick = () => closeSheet();
  });
}

/* ------------------------------------------------------------------ */
/* Dischi per il bilanciere                                            */
/* ------------------------------------------------------------------ */

/** Peso del bilanciere per un esercizio (quello scelto da te, o quello dell'attrezzo); null = non è col bilanciere. */
function barDef(nome) {
  const ex = exOf(nome);
  if (!ex || !ex.attrezzo) return null;
  const a = (boot().attrezzi || []).find(x => norm(x.nome) === norm(ex.attrezzo));
  if (a && 'barra' in a) return a.barra === null || a.barra === undefined ? null : Number(a.barra); // dal foglio (Impostazioni N)
  const d = BARRA_DEF[norm(ex.attrezzo)]; // script di prima: valori predefiniti
  return d === undefined ? null : d;
}
function barOf(nome) {
  const def = barDef(nome);
  if (def === null) return null;
  const own = state.dischi.barre[norm(nome)];
  return own !== undefined ? own : def;
}
function saveDischi() { store.set('dischi', state.dischi); }
/** Dischi per lato, dal più pesante: { lato, dischi, resto, sotto }. */
function platesFor(carico, bar) {
  const lato = rq((carico - bar) / 2);
  if (lato < 0) return { lato, dischi: [], resto: 0, sotto: true };
  let r = lato;
  const out = [];
  [...state.dischi.dischi].sort((a, b) => b - a).forEach(d => { while (r >= d - 1e-9) { out.push(d); r = rq(r - d); } });
  return { lato, dischi: out, resto: rq(r), sotto: false };
}
function platesTxt(p) {
  if (p.sotto) return 'meno del bilanciere';
  if (!p.dischi.length && !p.resto) return 'solo bilanciere';
  return (p.dischi.map(fmtN).join(' + ') || '–') + (p.resto ? ` (manca ${fmtN(p.resto)})` : '');
}
/** La riga che conta per i dischi: la prossima da fare, o l'ultima se le hai fatte tutte. */
function nextRow(rows) { return rows.find(r => !r.done) || rows[rows.length - 1] || null; }
function platesLine(s, rows) {
  const r = nextRow(rows);
  if (!r) return '';
  return `<span>Dischi per lato</span><b>${esc(platesTxt(platesFor(r.set.carico, barOf(s.nome))))}</b>`;
}

/**
 * Riferimento sotto una serie: il record a quelle ripetizioni (carico più alto per almeno tante rip).
 * Da fare: "record a 8 rip: 85 kg", o "nuovo record a 8 rip" se il carico scelto lo supera. Fatta: solo se l'ha battuto.
 */
function recHint(s, r) {
  const st = r.set;
  const R = Math.round(st.rip);
  if (st.tipo === 'riscaldamento' || !(R > 0)) return '';
  const rec = recordDi(state.cur, vk(s.nome, s.mono));
  const rm = rec && rmDa(rec.perRip, R, state.cur && state.cur.id);
  if (!rm) return '';
  const t = r.done ? tot(r.done) : rq((Number(st.carico) || 0) + (pcOf(s, st) || 0));
  if (t > rm.carico) return `<b class="rec-new">${r.done ? '★ ' : ''}nuovo record a ${R} rip</b> (prima ${fmtN(rm.carico)})`;
  return r.done ? '' : `record a ${R} rip: ${fmtN(rm.carico)} kg`;
}

/** Corpo libero: peso sollevato della prossima serie (peso corporeo + carico in più). */
function bwLine(s, rows) {
  const r = nextRow(rows);
  const pc = r ? pcOf(s, r.set) : pesoCorporeo();
  if (!pc) {
    const p = boot().pesoCorporeo;
    return `<span>Peso corporeo</span><b>${esc(p && p.errore ? 'non disponibile' : 'aggiorna lo script')}</b>`;
  }
  const c = r ? Number(r.set.carico) || 0 : 0;
  return `<span>Corpo ${fmtN(pc)}${c ? ` ${c > 0 ? '+' : '−'} ${fmtN(Math.abs(c))}` : ''}</span><b>${fmtN(rq(pc + c))} kg</b>`;
}

function openPlates(s) {
  const k = norm(s.nome);
  const def = barDef(s.nome);
  const ex = exOf(s.nome);
  openSheet(`<h2>Dischi · ${esc(s.nome)}</h2><div id="plBox"></div>
    <label class="field">Peso del bilanciere (kg)
      <input id="plBar" type="text" inputmode="decimal" autocomplete="off" value="${fmtN(barOf(s.nome))}">
    </label>
    <p class="muted small pl-note">Vale solo per questo esercizio. Base per ${esc(ex ? ex.attrezzo : '')}: ${fmtN(def)} kg (si cambia in Impostazioni → Attrezzi).</p>
    <div class="field">Dischi che hai in palestra
      <div class="chips wrap" id="plSet">${DISCHI_TUTTI.map(d => `<button class="chip${state.dischi.dischi.includes(d) ? ' on' : ''}" data-d="${d}">${fmtN(d)}</button>`).join('')}</div>
    </div>`, body => {
    const draw = () => {
      const row = nextRow(rowsOf(s));
      const carico = row ? row.set.carico : 0;
      const bar = barOf(s.nome);
      const p = platesFor(carico, bar);
      const h = d => Math.round(34 + d * 3.4);
      $('#plBox', body).innerHTML = `<p class="sheet-sub">${row ? `Serie ${row.n}${row.done ? ' (fatta)' : ''}: ` : ''}${fmtN(carico)} kg in tutto, bilanciere ${fmtN(bar)} kg</p>
        <div class="pl-vis" aria-hidden="true"><i class="pl-sleeve"></i>${p.dischi.map(d => `<span class="pl" style="height:${h(d)}px"><em>${fmtN(d)}</em></span>`).join('')}<i class="pl-end"></i></div>
        <p class="pl-txt">Per lato: <b>${esc(platesTxt(p))}</b>${!p.sotto && p.lato ? ` <span class="muted">= ${fmtN(p.lato)} kg</span>` : ''}</p>`;
    };
    draw();
    const inp = $('#plBar', body);
    selectOnFocus(inp);
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); });
    inp.addEventListener('change', () => {
      const v = Math.max(0, rq(numIn(inp.value)));
      inp.value = fmtN(v);
      if (v === def) delete state.dischi.barre[k]; else state.dischi.barre[k] = v;
      saveDischi();
      draw();
    });
    $$('#plSet .chip', body).forEach(c => {
      c.onclick = () => {
        const d = Number(c.dataset.d);
        const on = !state.dischi.dischi.includes(d);
        state.dischi.dischi = on ? [...state.dischi.dischi, d] : state.dischi.dischi.filter(x => x !== d);
        c.classList.toggle('on', on);
        saveDischi();
        draw();
      };
    });
    return () => setTimeout(render, 0);
  });
}

/* ------------------------------------------------------------------ */
/* Progressi: serie a settimana e bilancio del bimestre                */
/* ------------------------------------------------------------------ */

let statsLoading = false;
async function loadStats(force = false) {
  if (statsLoading || !configured() || !navigator.onLine) return;
  if (!force && state.stats && Date.now() - (state.stats.at || 0) < STATS_MAX_AGE) return;
  statsLoading = true;
  const d = new Date();
  d.setDate(d.getDate() - STATS_SETTIMANE * 7);
  try {
    const r = await api('stats', { dal: dateStr(d) });
    state.stats = { at: Date.now(), dal: r.dal, serie: r.serie || [], sessioni: r.sessioni || [] };
    state.statsError = '';
    store.set('stats', state.stats);
  } catch (err) {
    state.statsError = /sconosciuta/i.test(err.message)
      ? 'Per i Progressi serve la nuova versione dello script (Gestisci deployment, Nuova versione).' : err.message;
  }
  statsLoading = false;
  if (state.view === 'history' && state.histTab === 'prog') drawProgress();
}

/** Serie dei Progressi: quelle del foglio con le modifiche in coda, più quelle non ancora arrivate. */
function statsSets() {
  const base = (state.stats ? state.stats.serie : []).map(a => ({
    id: a[0], data: a[1], sessione: a[2], esercizio: a[3], carico: Number(a[4]) || 0, rip: Number(a[5]) || 0, tipo: a[6] || 'normale', mono: Boolean(a[7]), pc: Number(a[8]) || 0,
  }));
  const all = applyPending(base);
  const ids = new Set(all.map(x => x.id));
  const aggiungi = x => { if (x && x.id && !ids.has(x.id)) { all.push({ ...x }); ids.add(x.id); } };
  state.outbox.forEach(o => { if (o.type === 'add') aggiungi(o.set); });
  curSets().forEach(aggiungi);
  const via = new Set(state.outbox.filter(o => o.type === 'deleteSession').map(o => o.id));
  return all.filter(x => !via.has(x.sessione));
}
function statsSessions() {
  const out = [...(state.stats ? state.stats.sessioni : [])];
  const ids = new Set(out.map(s => s.id));
  const dal = state.stats ? state.stats.dal : '';
  (state.recent || []).forEach(s => { if (!ids.has(s.id) && s.data >= dal) { out.push(s); ids.add(s.id); } });
  const cur = state.cur;
  if (cur && curSets().length && !ids.has(cur.id)) out.push({ id: cur.id, data: cur.data, programma: cur.programma, giorno: cur.giorno, inizio: cur.inizio, fine: '' });
  const via = new Set(state.outbox.filter(o => o.type === 'deleteSession').map(o => o.id));
  return out.filter(s => !via.has(s.id));
}

function mondayOf(s) { const d = parseDate(s); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return dateStr(d); }
function addDays(s, n) { const d = parseDate(s); d.setDate(d.getDate() + n); return dateStr(d); }

function renderProgress() {
  if (!$('#pgBox')) $('#histBody').innerHTML = '<div id="pgBox"></div>';
  drawProgress();
  loadStats();
}

function drawProgress() {
  const box = $('#pgBox');
  if (!box) return;
  if (!state.boot) { box.innerHTML = '<div class="card"><p class="muted">Carico i dati dal foglio…</p></div>'; return; }
  if (!state.stats) {
    box.innerHTML = `<div class="card"><p class="muted">${state.statsError ? esc(state.statsError)
      : configured() && navigator.onLine ? 'Leggo le serie dal foglio…' : 'Serve la rete per leggere le serie dal foglio.'}</p>
      ${state.statsError ? '<button class="btn ghost" id="pgRetry">Riprova</button>' : ''}</div>`;
    const r = $('#pgRetry', box);
    if (r) r.onclick = () => { state.statsError = ''; drawProgress(); loadStats(true); };
    return;
  }
  const sets = statsSets();
  const sessions = statsSessions();
  box.innerHTML = (state.statsError ? `<p class="muted small pg-err">Dati di ${esc(new Date(state.stats.at).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}: ${esc(state.statsError)}</p>` : '')
    + weeklyHtml(sets) + bilancioHtml(sets, sessions);
  const ve = $('#volEdit', box);
  if (ve) ve.onclick = () => openVolumi();
  const prev = $('#wkPrev', box), next = $('#wkNext', box);
  if (prev) prev.onclick = () => { state.progWeek++; drawProgress(); };
  if (next) next.onclick = () => { state.progWeek = Math.max(0, state.progWeek - 1); drawProgress(); };
  $$('#blChips .chip', box).forEach(c => { c.onclick = () => { state.progBlock = c.dataset.b; drawProgress(); }; });
  $$('.bl-row[data-n]', box).forEach(b => { b.onclick = () => openExerciseHistory(b.dataset.n, b.dataset.m === '1'); });
  if (state.progScroll) {
    state.progScroll = false;
    const bl = $('#blCard', box);
    if (bl) bl.scrollIntoView({ block: 'start' });
  }
}

/** Fascia di serie a settimana di un gruppo: dal foglio, altrimenti quella predefinita. */
function volOf(g) {
  if (g && (g.min !== undefined || g.max !== undefined) && (g.min !== null || g.max !== null)) {
    const d = VOL_DEF[g.codice] || VOL_ALTRO;
    return [g.min ?? d[0], g.max ?? d[1]];
  }
  return (g && VOL_DEF[g.codice]) || VOL_ALTRO;
}

/**
 * Serie a settimana per gruppo muscolare (gruppi di oggi dell'esercizio), riscaldamento escluso:
 * 1 serie al gruppo principale, mezza a ogni secondario.
 */
function weeklyHtml(sets) {
  const oggi = mondayOf(todayStr());
  const primo = sets.reduce((m, s) => (!m || s.data < m ? s.data : m), '');
  const minWeek = primo ? mondayOf(primo) : oggi;
  const maxBack = Math.max(0, Math.round((parseDate(oggi) - parseDate(minWeek)) / (7 * 86400000)));
  state.progWeek = Math.min(state.progWeek, maxBack);
  const lun = addDays(oggi, -7 * state.progWeek);
  const gruppi = (boot().gruppi || []).map(g => ({ ...g }));
  const gOf = code => gruppi.find(g => norm(g.codice) === norm(code)) || null;
  const conta = m => {
    const out = {};
    const add = (nome, campo, v) => { const o = out[nome] = out[nome] || { dir: 0, sec: 0 }; o[campo] += v; };
    const fine = addDays(m, 6);
    sets.forEach(s => {
      if (s.tipo === 'riscaldamento' || s.data < m || s.data > fine) return;
      const ex = exOf(s.esercizio);
      const princ = ex && ex.gruppo ? gOf(ex.gruppo) : null;
      add(princ ? princ.nome : (ex && ex.gruppoMuscolare) || 'Senza gruppo', 'dir', 1);
      ((ex && ex.secondari) || []).forEach(c => {
        const g = gOf(c);
        if (g && g !== princ) add(g.nome, 'sec', 0.5);
      });
    });
    return out;
  };
  const tot = x => (x ? x.dir + x.sec : 0);
  const c = conta(lun);
  // media delle 4 settimane prima di questa, solo da quando ci sono dati
  const prima = [1, 2, 3, 4].map(i => addDays(lun, -7 * i)).filter(m => m >= minWeek);
  const medie = {};
  if (prima.length) {
    prima.map(conta).forEach(x => Object.entries(x).forEach(([g, n]) => { medie[g] = (medie[g] || 0) + tot(n); }));
    Object.keys(medie).forEach(g => { medie[g] = Math.round(medie[g] / prima.length * 10) / 10; });
  }
  const nomi = gruppi.map(g => g.nome);
  Object.keys(c).concat(Object.keys(medie)).forEach(g => { if (!nomi.includes(g)) nomi.push(g); });
  const dirette = Object.values(c).reduce((a, b) => a + b.dir, 0);
  const vols = nomi.map(n => volOf(gruppi.find(g => g.nome === n)));
  const scala = Math.max(...vols.map(v => v[1] + 2), ...Object.values(c).map(tot), ...Object.values(medie));
  const pc = v => (v / scala * 100).toFixed(1) + '%';
  const fineSett = addDays(lun, 6);
  const quando = state.progWeek === 0 ? 'questa settimana' : state.progWeek === 1 ? 'la settimana scorsa' : `${state.progWeek} settimane fa`;
  const rows = nomi.map((g, i) => {
    const x = c[g] || { dir: 0, sec: 0 }, n = tot(x), m = medie[g];
    const [lo, hi] = vols[i];
    const inBand = n >= lo && n <= hi && n > 0;
    return `<div class="mg"><span class="mg-n">${esc(g)}<small>${lo}–${hi}</small></span>
      <span class="mg-bar"><i class="band" style="left:${pc(lo)};width:${pc(hi - lo)}"></i>
        ${x.dir ? `<i class="fill" style="width:${pc(x.dir)}"></i>` : ''}${x.sec ? `<i class="fill sec" style="left:${pc(x.dir)};width:${pc(x.sec)}"></i>` : ''}${m !== undefined ? `<i class="avg" style="left:${pc(m)}" title="media ${fmtN(m)}"></i>` : ''}</span>
      <span class="mg-v${inBand ? ' ok' : n ? '' : ' zero'}">${fmtN(n)}</span></div>`;
  }).join('');
  return `<div class="card pg-card">
    <div class="pg-title"><h2>Serie a settimana per muscolo</h2><button class="pill" id="volEdit">✎ fasce</button></div>
    <div class="wk-nav">
      <button class="qb" id="wkPrev" ${state.progWeek >= maxBack ? 'disabled' : ''} aria-label="Settimana prima">‹</button>
      <div><b>${esc(shortDay(lun))} – ${esc(shortDay(fineSett))}</b><small>${esc(quando)} · ${dirette} serie</small></div>
      <button class="qb" id="wkNext" ${state.progWeek === 0 ? 'disabled' : ''} aria-label="Settimana dopo">›</button>
    </div>
    <div class="mg-list">${rows}</div>
    <div class="mg-legend"><span><i class="lg fill"></i>dirette</span><span><i class="lg sec"></i>da secondario (½)</span><span><i class="lg band"></i>fascia</span>${prima.length ? '<span><i class="lg avg"></i>media prima</span>' : ''}</div>
    <p class="muted small">Ogni serie conta 1 per il muscolo principale e ½ per ogni secondario (Database → Esercizi). Riscaldamento escluso, drop set compresi.${prima.length ? ` La lineetta è la media delle ${prima.length === 1 ? 'settimana' : prima.length + ' settimane'} prima.` : ''}</p>
  </div>`;
}

/** Fasce di serie a settimana per ogni gruppo: si salvano nel foglio (Impostazioni O:R). */
function openVolumi() {
  const gruppi = boot().gruppi || [];
  openSheet(`<h2>Fasce di serie a settimana</h2>
    <p class="sheet-sub">Minimo e massimo per gruppo muscolare. Si salvano nel foglio (Impostazioni).</p>
    <div class="vol-list">${gruppi.map(g => { const [lo, hi] = volOf(g); return `<div class="vol-row" data-c="${esc(g.codice)}">
      <span>${esc(g.nome)}</span>
      <input class="qv" inputmode="numeric" enterkeyhint="next" value="${lo}" aria-label="Minimo ${esc(g.nome)}">
      <span class="muted">–</span>
      <input class="qv" inputmode="numeric" enterkeyhint="done" value="${hi}" aria-label="Massimo ${esc(g.nome)}"></div>`; }).join('')}</div>
    <div class="sp lg"></div>
    <button class="btn" id="volSave">Salva</button>`, body => {
    $$('.vol-row input', body).forEach(selectOnFocus);
    $('#volSave', body).onclick = () => {
      const volumi = {};
      for (const r of $$('.vol-row', body)) {
        const [a, b] = $$('input', r).map(i => Math.round(numIn(i.value)));
        if (a < 0 || b < 0 || a > b) { toast(`Fascia non valida per ${$('span', r).textContent}`); return; }
        const g = gruppi.find(x => x.codice === r.dataset.c);
        const [lo, hi] = volOf(g);
        if (a !== lo || b !== hi || g.min === undefined) volumi[g.codice] = { min: a, max: b };
        g.min = a; g.max = b;
      }
      saveBoot();
      if (Object.keys(volumi).length) { queue({ type: 'settings', patch: { volumi } }); flush(); }
      closeSheet();
      toast('Fasce salvate');
      drawProgress();
    };
  });
}

/** Blocchi di allenamenti consecutivi con lo stesso programma (un bimestre), dal più recente. */
function blocchi(sessions) {
  const ord = sessions.filter(s => s.programma && s.data)
    .sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : (a.inizio || '') < (b.inizio || '') ? -1 : 1));
  const out = [];
  ord.forEach(s => {
    const last = out[out.length - 1];
    if (last && last.programma === s.programma) { last.al = s.data; last.ids.push(s.id); last.giorni[s.id] = s.giorno; }
    else out.push({ id: s.programma + '|' + s.data, programma: s.programma, dal: s.data, al: s.data, ids: [s.id], giorni: { [s.id]: s.giorno } });
  });
  if (out.length) out[out.length - 1].inCorso = out[out.length - 1].programma === activeProgram();
  if (out.length && state.stats) out[0].forseTagliato = (parseDate(out[0].dal) - parseDate(state.stats.dal)) < 14 * 86400000;
  return out.reverse();
}

function openBilancio(programma) {
  state.histTab = 'prog';
  store.set('histTab', 'prog');
  state.progBlockProg = programma;
  state.progScroll = true;
  $('#histBody').innerHTML = '';
  closeSheet();
  switchView('history');
}

/** Bilancio di un bimestre: per ogni esercizio, 1RM stimato del primo e dell'ultimo allenamento. */
function bilancioHtml(sets, sessions) {
  const bl = blocchi(sessions);
  if (!bl.length) return '<div class="card" id="blCard"><h2>Bilancio del bimestre</h2><p class="muted">Ancora nessun allenamento registrato.</p></div>';
  if (state.progBlockProg) {
    const b = bl.find(x => x.programma === state.progBlockProg);
    if (b) state.progBlock = b.id;
    state.progBlockProg = null;
  }
  const b = bl.find(x => x.id === state.progBlock) || bl[0];
  const ids = new Set(b.ids);
  const gruppi = {};
  sets.forEach(s => {
    if (!ids.has(s.sessione)) return;
    const k = vk(s.esercizio, s.mono);
    const g = gruppi[k] = gruppi[k] || { k, nome: s.esercizio, mono: Boolean(s.mono), sess: {} };
    (g.sess[s.sessione] = g.sess[s.sessione] || { data: s.data, giorno: b.giorni[s.sessione] || '', serie: [] }).serie.push(s);
  });
  const righe = Object.values(gruppi).map(g => {
    const ss = Object.values(g.sess).map(x => ({ ...x, top: topOf(x.serie) })).filter(x => x.top)
      .sort((a, c) => (a.data < c.data ? -1 : a.data > c.data ? 1 : 0));
    if (!ss.length) return null;
    const first = ss[0], last = ss[ss.length - 1];
    const plan = planOf(b.programma, first.giorno);
    const i = plan.findIndex(p => norm(p.esercizio) === norm(g.nome));
    return { ...g, n: ss.length, first, last, giorno: first.giorno, ord: i < 0 ? 999 : i, delta: ss.length > 1 ? rq(last.top.e1rm - first.top.e1rm) : null };
  }).filter(Boolean);
  const confrontabili = righe.filter(r => r.delta !== null);
  const migliorati = confrontabili.filter(r => r.delta > 0).length;
  const mediaPct = confrontabili.length
    ? Math.round(confrontabili.reduce((t, r) => t + r.delta / r.first.top.e1rm * 100, 0) / confrontabili.length * 10) / 10 : null;
  const giorniOrd = boot().giorni || [];
  const perGiorno = {};
  righe.forEach(r => { (perGiorno[r.giorno] = perGiorno[r.giorno] || []).push(r); });
  const nomiGiorni = Object.keys(perGiorno).sort((a, c) => {
    const ia = giorniOrd.indexOf(a), ic = giorniOrd.indexOf(c);
    return (ia < 0 ? 99 : ia) - (ic < 0 ? 99 : ic) || a.localeCompare(c);
  });
  const sett = Math.max(1, Math.round((parseDate(b.al) - parseDate(b.dal)) / (7 * 86400000)) + 1);
  const row = r => `<button class="bl-row" data-n="${esc(r.nome)}" data-m="${r.mono ? 1 : 0}">
      <span class="nm"><b>${esc(r.nome)}</b>${r.mono ? ' <span class="tag-mono">Mono</span>' : ''}
        <small>${r.n > 1 ? `${fmtN(r.first.top.e1rm)} → ${fmtN(r.last.top.e1rm)} kg · ${r.n} volte` : `${fmtN(r.first.top.e1rm)} kg · 1 volta`}</small></span>
      <span class="r">${r.delta === null ? '<span class="dl same">–</span>'
        : `${deltaHtml(r.last.top.e1rm, r.first.top.e1rm, { unit: ' kg', soglia: 0.05 })}<small>${r.delta ? (r.delta > 0 ? '+' : '−') + fmtN(Math.abs(Math.round(r.delta / r.first.top.e1rm * 1000) / 10)) + '%' : ''}</small>`}</span></button>`;
  return `<div class="card pg-card" id="blCard">
    <h2>Bilancio del bimestre</h2>
    <div class="chips" id="blChips">${bl.map(x => `<button class="chip${x.id === b.id ? ' on' : ''}" data-b="${esc(x.id)}">${esc(x.programma)} · ${esc(shortDay(x.dal))}–${x.inCorso ? 'oggi' : esc(shortDay(x.al))}</button>`).join('')}</div>
    <div class="stats bl-stats">
      <div class="stat"><small>Programma ${esc(b.programma)}${b.inCorso ? ' · in corso' : ''}</small><b>${b.ids.length}</b><span>allenamenti in ${sett} ${sett === 1 ? 'settimana' : 'settimane'}</span></div>
      <div class="stat"><small>Progresso 1RM stimato</small><b>${mediaPct === null ? '–' : (mediaPct > 0 ? '+' : mediaPct < 0 ? '−' : '') + fmtN(Math.abs(mediaPct)) + '%'}</b><span>${confrontabili.length ? `media · migliorati ${migliorati} su ${confrontabili.length}` : 'serve fare un esercizio almeno 2 volte'}</span></div>
    </div>
    ${b.forseTagliato ? `<p class="muted small">Leggo le ultime ${STATS_SETTIMANE} settimane: l'inizio di questo blocco potrebbe mancare.</p>` : ''}
    ${nomiGiorni.map(g => `<div class="sec-label">${esc(g || 'Senza giorno')}</div><div class="bl-list">${perGiorno[g].sort((a, c) => a.ord - c.ord || a.nome.localeCompare(c.nome, 'it')).map(row).join('')}</div>`).join('')}
    <p class="muted small">Per ogni esercizio: la serie migliore (1RM stimato) del primo e dell'ultimo allenamento del blocco. Tocca un esercizio per il suo storico.</p>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Backup del foglio                                                   */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Attrezzi: passo predefinito e peso del bilanciere                   */
/* ------------------------------------------------------------------ */

/** Peso del bilanciere di un attrezzo: dal foglio, altrimenti quello predefinito (script di prima). */
function barraAttrezzo(a) { return 'barra' in a ? a.barra ?? null : BARRA_DEF[norm(a.nome)] ?? null; }

function drawAttrezzi() {
  const box = $('#attrList');
  if (!box) return;
  const list = state.boot ? boot().attrezzi || [] : [];
  if (!list.length) { box.innerHTML = `<p class="muted small">${state.boot ? 'Nessun attrezzo in Impostazioni.' : 'Prima collega lo script.'}</p>`; return; }
  box.innerHTML = list.map(a => {
    const bar = barraAttrezzo(a);
    return `<div class="attr-row" data-n="${esc(a.nome)}"><span>${esc(a.nome)}</span>
      <input class="qv" data-f="passo" inputmode="decimal" autocomplete="off" value="${a.passo ? fmtN(a.passo) : ''}" placeholder="${fmtN(PASSO_DEF)}" aria-label="Passo ${esc(a.nome)}">
      <input class="qv" data-f="barra" inputmode="decimal" autocomplete="off" value="${bar !== null ? fmtN(bar) : ''}" placeholder="—" aria-label="Bilanciere ${esc(a.nome)}"></div>`;
  }).join('');
  $$('input', box).forEach(i => { selectOnFocus(i); i.addEventListener('keydown', e => { if (e.key === 'Enter') i.blur(); }); });
}

function saveAttrezzi() {
  if (!state.boot) { toast('Prima collega lo script'); return; }
  const cambi = [];
  const nuovi = [];
  for (const r of $$('#attrList .attr-row')) {
    const a = (boot().attrezzi || []).find(x => x.nome === r.dataset.n);
    if (!a) continue;
    const val = f => { const t = $(`input[data-f="${f}"]`, r).value.trim(); return t === '' ? null : rq(numIn(t)); };
    const passo = val('passo'), barra = val('barra');
    if ((passo !== null && passo <= 0) || (barra !== null && barra < 0)) { toast(`Valore non valido per ${a.nome}`); return; }
    if (passo !== (a.passo || null) || barra !== barraAttrezzo(a)) cambi.push({ nome: a.nome, passo, barra });
    nuovi.push([a, passo, barra]);
  }
  if (!cambi.length) { toast('Niente da salvare'); return; }
  nuovi.forEach(([a, passo, barra]) => { a.passo = passo; a.barra = barra; });
  boot().esercizi.forEach(fillExercise); // il passo effettivo degli esercizi senza passo proprio
  saveBoot();
  queue({ type: 'settings', patch: { attrezzi: cambi } });
  flush();
  toast('Attrezzi salvati');
  drawAttrezzi();
}

function drawBackup() {
  const info = $('#backupInfo');
  if (!info) return;
  const b = state.boot && state.boot.impostazioni.backup;
  if (!state.boot) { info.textContent = 'Prima collega lo script.'; return; }
  if (!b) { info.textContent = 'Serve la nuova versione dello script: segui i passi del README (funzione installaBackup).'; return; }
  const q = b.quando ? b.quando.split(' ') : null;
  info.innerHTML = `${b.automatico ? 'Automatico ogni lunedì notte.' : 'Automatico non attivo: esegui <b>installaBackup</b> dall\'editor dello script.'}
    Ultimo backup: <b>${q ? esc(prettyDate(q[0]).toLowerCase()) + (q[1] ? ' alle ' + esc(q[1]) : '') : 'mai'}</b>.
    Le copie (le ultime 8) sono nella cartella «Backup Scheda allenamento», accanto al foglio.`;
}

function drawPeso() {
  const info = $('#pesoInfo');
  if (!info) return;
  const p = state.boot && state.boot.pesoCorporeo;
  if (!state.boot) { info.textContent = 'Prima collega lo script.'; return; }
  if (!p) { info.textContent = 'Serve la nuova versione dello script (Gestisci deployment, Nuova versione).'; return; }
  info.innerHTML = p.kg
    ? `<b>${fmtN(p.kg)} kg</b>, pesata ${esc(relDay(p.data))} (Turboanalisi).`
    : `Non disponibile: ${esc(p.errore || '')}`;
}

async function backupNow() {
  if (!configured()) { toast('Prima collega lo script'); return; }
  if (!navigator.onLine) { toast('Serve la rete per fare il backup'); return; }
  const btn = $('#backupNow');
  btn.disabled = true;
  btn.classList.add('busy');
  btn.textContent = 'Backup in corso…';
  try {
    const r = await api('backup');
    if (state.boot) { state.boot.impostazioni.backup = { quando: r.backup.quando, automatico: r.backup.automatico }; saveBoot(); }
    toast('Backup fatto: ' + r.backup.nome);
  } catch (err) {
    toast(/sconosciuta/i.test(err.message) ? 'Serve la nuova versione dello script (Gestisci deployment, Nuova versione)' : 'Backup non riuscito: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.classList.remove('busy');
    btn.textContent = 'Fai un backup adesso';
    drawBackup();
  }
}

/*
 * Collegamento (URL e token): una volta collegati il riquadro resta nascosto, così non si tocca per errore.
 * Lo apre "Modifica collegamento", in fondo alle Impostazioni; se l'app non è collegata è in cima, già aperto.
 */
let cfgAperto = false;
function drawCfg() {
  const card = $('#cfgCard'), btn = $('#cfgOpen'), ok = configured();
  if (!cfgAperto) {
    if (!ok && card.previousElementSibling) $('#view-settings').prepend(card);
    if (ok && btn.nextElementSibling !== card) btn.after(card);
  }
  card.hidden = ok && !cfgAperto;
  btn.hidden = !ok;
  btn.textContent = cfgAperto ? 'Chiudi senza salvare' : '✎ Modifica collegamento';
}
function toggleCfg() {
  cfgAperto = !cfgAperto;
  $('#cfgUrl').value = state.cfg.url;
  $('#cfgToken').value = state.cfg.token;
  $('#cfgStatus').textContent = '';
  drawCfg();
  if (cfgAperto) $('#cfgCard').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function renderSettings() {
  drawCfg();
  if (!editing()) {
    $('#cfgUrl').value = state.cfg.url;
    $('#cfgToken').value = state.cfg.token;
    const b = boot();
    $('#setProg').innerHTML = b.programmi.map(p => `<option value="${esc(p.codice)}"${p.codice === activeProgram() ? ' selected' : ''}>${esc(p.codice)}${p.descrizione ? ' · ' + esc(p.descrizione) : ''}</option>`).join('');
    $('#setRec').value = String(recuperoDef());
  }
  if (!editing()) drawAttrezzi();
  drawBackup();
  drawPeso();
  $('#appVersion').textContent = APP_VERSION;
}

function switchView(v) {
  state.view = v;
  cfgAperto = false;
  $$('.view').forEach(s => { s.hidden = s.id !== 'view-' + v; });
  $$('.tabbar button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  $('main').scrollTop = 0;
  render();
}

/* ------------------------------------------------------------------ */
/* Eventi                                                              */
/* ------------------------------------------------------------------ */

/**
 * Un allenamento lasciato aperto si chiude da solo (senza ora di fine) quando è di un altro giorno
 * e da 4 ore non registri serie: così uno a cavallo della mezzanotte non si chiude a metà.
 */
function closeStale() {
  const cur = state.cur;
  if (cur && cur.data !== todayStr() && Date.now() - (cur.lastAt || 0) > STALE_AFTER) {
    const n = curSets().length;
    endSession(true);
    if (n) toast('Ho chiuso l\'allenamento lasciato aperto');
  }
}

function bind() {
  setupSheetDrag();
  $('#backdrop').onclick = () => closeSheet();
  window.addEventListener('popstate', () => closeSheet(true));
  $$('.tabbar button').forEach(b => { b.onclick = () => switchView(b.dataset.view); });
  $('#timer').onclick = () => openTimer();
  $$('#dbSeg button').forEach(b => {
    b.onclick = () => { state.dbTab = b.dataset.t; store.set('dbTab', state.dbTab); $('#dbBody').innerHTML = ''; renderDb(); };
  });
  $$('#histSeg button').forEach(b => {
    b.onclick = () => { state.histTab = b.dataset.t; store.set('histTab', state.histTab); $('#histBody').innerHTML = ''; renderHistory(); };
  });

  $('#cfgOpen').onclick = toggleCfg;
  $('#cfgSave').onclick = e => conRotella(e.currentTarget, 'Collego…', async () => {
    cfgAperto = true; // resta in vista finché il collegamento non riesce
    state.cfg = { url: $('#cfgUrl').value.trim(), token: $('#cfgToken').value.trim() };
    store.set('cfg', state.cfg);
    $('#cfgStatus').textContent = 'Provo il collegamento…';
    try {
      const data = await api('ping');
      $('#cfgStatus').textContent = `Collegato a "${data.sheet}".`;
      await loadBoot(true);
      flush();
      cfgAperto = false;
      drawCfg();
    } catch (err) {
      $('#cfgStatus').textContent = 'Errore: ' + err.message;
    }
  });
  $('#setSave').onclick = () => {
    if (!state.boot) { toast('Prima collega lo script'); return; }
    const prog = $('#setProg').value;
    const rec = Math.round(numIn($('#setRec').value));
    if (rec <= 0 || rec > 1800) { toast('Recupero tra 1 e 1800 secondi'); return; }
    const patch = {};
    if (prog && prog !== activeProgram()) {
      if (rec === recuperoDef()) { setActiveProgram(prog); return; } // con il bilancio del bimestre appena chiuso
      patch.programmaAttivo = prog; state.boot.impostazioni.programmaAttivo = prog;
    }
    if (rec !== recuperoDef()) { patch.recupero = rec; state.boot.impostazioni.recupero = rec; }
    if (!Object.keys(patch).length) { toast('Niente da salvare'); return; }
    saveBoot();
    queue({ type: 'settings', patch });
    flush();
    toast('Impostazioni salvate');
  };
  $('#syncNow').onclick = e => conRotella(e.currentTarget, 'Sincronizzo…', rileggi);
  $('#backupNow').onclick = () => backupNow();
  $('#attrSave').onclick = () => saveAttrezzi();

  window.addEventListener('online', () => { updateSyncDot(); flush(); });
  window.addEventListener('offline', updateSyncDot);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    closeStale();
    if (state.timer) runTimer();
    flush();
    if (Date.now() - state.bootAt > BOOT_MAX_AGE) loadBoot();
    else if (!editing()) render();
  });
}

/* Tastiera: su Chrome Android la lascio sovrapporre all'app (API VirtualKeyboard)
   invece di far ridimensionare la finestra, che causava un lampo e uno scatto. */
function setupKeyboard() {
  const vk = navigator.virtualKeyboard;
  if (!vk) return;
  try { vk.overlaysContent = true; } catch { return; }
  document.documentElement.classList.add('vk');
  const sync = () => {
    const h = vk.boundingRect ? vk.boundingRect.height : 0;
    document.documentElement.style.setProperty('--kb', h + 'px');
  };
  vk.addEventListener('geometrychange', sync);
  sync();
  // i campi stanno nel contenuto che scorre: li porto in vista sopra la tastiera
  document.addEventListener('focusin', e => {
    const el = e.target;
    if (!el.matches || !el.matches('input, select, textarea') || el.closest('.sheet')) return;
    setTimeout(() => el.scrollIntoView({ block: 'center', behavior: 'smooth' }), 350);
  });
}

function init() {
  setupKeyboard();
  bind();
  closeStale();
  render();
  if (state.timer) runTimer();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then(reg => reg.update())
      .catch(() => {});
    // quando arriva una versione nuova la carico subito, se non sto scrivendo o guardando un pannello
    // (solo se c'era già una versione: alla prima installazione non serve ricaricare)
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded || !$('#sheet').hidden || editing()) return;
      reloaded = true;
      location.reload();
    });
  }
  if (!configured()) { switchView('settings'); return; }
  loadBoot();
  flush();
}

init();

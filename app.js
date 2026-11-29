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

const APP_VERSION = '2026-11-29.1';
const PASSO_DEF = 2.5;   // passo del carico se l'esercizio e il suo attrezzo non ne hanno uno
const RECUPERO_DEF = 120;
const BOOT_MAX_AGE = 10 * 60 * 1000; // ricarico il programma dal foglio se è più vecchio di 10 minuti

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
  return parseDate(s).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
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
function planOf(programma, giorno) {
  return boot().programma.filter(p => p.programma === programma && p.giorno === giorno).sort((a, b) => a.ordine - b.ordine);
}
function saveBoot() { store.set('boot', state.boot); store.set('bootAt', state.bootAt); }

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

function configured() { return Boolean(state.cfg.url && state.cfg.token); }

/** Chiamata allo script. Sempre in POST, anche per le letture: così il token non finisce mai in un URL. */
async function api(action, body = {}) {
  const res = await fetch(state.cfg.url, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // niente preflight CORS
    body: JSON.stringify({ ...body, action, token: state.cfg.token }),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  let data;
  // pagina non JSON (quota, login Google, URL sbagliato): errore passeggero, la coda non si svuota
  try { data = await res.json(); } catch { throw new Error('Risposta non valida dallo script (URL corretto?)'); }
  if (!data.ok) throw new ServerError(data.error || 'Errore sconosciuto', Boolean(data.retry));
  return data;
}

/** Errore restituito dallo script. retry = errore passeggero: l'operazione resta in coda. */
class ServerError extends Error {
  constructor(msg, retry = false) { super(msg); this.retry = retry; }
}

/** Ricarica programma, esercizi e ultime serie dal foglio. */
async function loadBoot(showToast = false) {
  if (!configured() || state.loading) return;
  state.loading = true;
  try {
    const data = await api('bootstrap');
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
  if (op.type === 'settings') {
    const prev = state.outbox.find(o => free(o) && o.type === 'settings');
    if (prev) { Object.assign(prev.patch, op.patch); saveOutbox(); return; }
  }
  state.outbox.push(op);
  saveOutbox();
}

async function flush() {
  if (state.syncing || !configured() || !state.outbox.length || !navigator.onLine) { updateSyncDot(); return; }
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
        else if (op.type === 'exercise') await api('saveExercise', { esercizio: op.esercizio });
        if (op.type === 'add') batch.forEach(o => { const s = state.sets.find(x => x.id === o.set.id); if (s) s.synced = true; });
        done(batch);
        store.set('sets', state.sets);
      } catch (err) {
        if (err instanceof ServerError && !err.retry) {
          // il foglio ha rifiutato l'operazione: la scarto per non bloccare la coda
          done(batch);
          if (!(op.type === 'update' && /non trovata/i.test(err.message))) toast('Non salvato nel foglio: ' + err.message);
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
    if (!editing()) render();
  }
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

/** Copia delle "ultime volte" presa all'inizio: durante l'allenamento non devono diventare le serie di oggi. */
function snapshotLast(nomi) {
  const out = {};
  nomi.forEach(n => {
    const k = norm(n);
    const u = boot().ultime[k];
    if (u && (!state.cur || u.sessione !== state.cur.id)) out[k] = u;
  });
  return out;
}

function startSession(giorno) {
  const programma = activeProgram();
  state.cur = {
    id: uid(), data: todayStr(), programma, giorno, inizio: '',
    swaps: {}, extra: [], extraRows: {}, drafts: {}, ultime: {},
  };
  state.cur.ultime = snapshotLast(planOf(programma, giorno).map(p => p.esercizio));
  saveCur();
}

/** Chiude l'allenamento: salva l'ora di fine (se c'è almeno una serie) e torna alla scelta del giorno. */
function endSession(quiet = false) {
  const cur = state.cur;
  if (!cur) return;
  const n = curSets().length;
  if (n) {
    queue({ type: 'session', session: { id: cur.id, data: cur.data, programma: cur.programma, giorno: cur.giorno, inizio: cur.inizio, fine: quiet ? '' : nowTime() } });
    // aggiorno subito l'ultima volta del giorno e degli esercizi, senza aspettare il foglio
    const b = boot();
    b.giorniUltimi[cur.programma] = b.giorniUltimi[cur.programma] || {};
    b.giorniUltimi[cur.programma][cur.giorno] = cur.data;
    const byEx = {};
    curSets().forEach(s => { (byEx[norm(s.esercizio)] = byEx[norm(s.esercizio)] || []).push(s); });
    Object.entries(byEx).forEach(([k, serie]) => {
      b.ultime[k] = { esercizio: serie[0].esercizio, data: cur.data, sessione: cur.id, giorno: cur.giorno, serie: serie.sort((a, c) => a.n - c.n) };
    });
    if (state.recent) {
      const vol = curSets().filter(s => s.tipo !== 'riscaldamento').reduce((t, s) => t + s.carico * s.rip, 0);
      state.recent = [{ id: cur.id, data: cur.data, programma: cur.programma, giorno: cur.giorno, inizio: cur.inizio, fine: nowTime(),
        serie: curSets().filter(s => s.tipo !== 'riscaldamento').length, esercizi: Object.keys(byEx), volume: Math.round(vol) },
      ...state.recent.filter(s => s.id !== cur.id)].slice(0, 30);
      store.set('recent', state.recent);
    }
    saveBoot();
  }
  state.sets = state.sets.filter(s => s.sessione !== cur.id);
  state.cur = null;
  saveCur();
  stopTimer();
  if (!quiet) toast(n ? `Allenamento salvato: ${n} serie` : 'Allenamento chiuso');
  render();
  flush();
}

/** Esercizi della sessione: quelli del giorno (eventualmente cambiati per oggi) più gli extra. */
function slots() {
  const cur = state.cur;
  if (!cur) return [];
  const out = planOf(cur.programma, cur.giorno).map((p, i) => {
    const slot = 'p' + i;
    return { slot, plan: p, orig: p.esercizio, nome: cur.swaps[slot] || p.esercizio, ordine: i + 1 };
  });
  cur.extra.forEach((nome, i) => {
    out.push({ slot: 'x' + i, plan: { serie: 3, drop: false, ripMin: null, ripMax: null, recupero: null, note: '' }, orig: null, nome, ordine: out.length + 1, extra: true });
  });
  return out;
}

function lastOf(nome) {
  const k = norm(nome);
  if (state.cur && state.cur.ultime[k]) return state.cur.ultime[k];
  const u = boot().ultime[k];
  return u && (!state.cur || u.sessione !== state.cur.id) ? u : null;
}

/** Le righe di un esercizio: le serie fatte oggi e quelle ancora da fare (rigate), già compilate. */
function rowsOf(s) {
  const cur = state.cur;
  const k = norm(s.nome);
  const logged = curSets().filter(x => norm(x.esercizio) === k).sort((a, b) => a.n - b.n);
  const serie = s.plan.serie || 3;
  const planned = serie + (s.plan.drop ? 1 : 0) + (cur.extraRows[s.slot] || 0);
  const count = Math.max(planned, ...logged.map(x => x.n), 0);
  const last = lastOf(s.nome);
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
  const last = lastOf(s.nome);
  const max = s.plan.ripMax;
  if (!last || !max) return null;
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
    tipo: row.set.tipo, cedimento: row.set.cedimento, note: row.set.note || '', ordine: s.ordine,
  };
  state.sets.push(set);
  if (!cur.inizio) cur.inizio = ora;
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
    <div style="height:10px"></div>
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
  html += `<div class="sess-bar"><span>${done.length ? `Iniziato alle ${esc(cur.inizio)} · ${done.length} ${done.length === 1 ? 'serie' : 'serie'}` : 'Allenamento pronto: registra la prima serie con ✓'}</span></div>`;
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
  const last = lastOf(s.nome);
  const rows = rowsOf(s);
  const p = s.plan;
  const range = p.ripMin && p.ripMax ? (p.ripMin === p.ripMax ? p.ripMin : `${p.ripMin}-${p.ripMax}`) : (p.ripMax || p.ripMin || '');
  const meta = [
    `${p.serie || 3}${p.drop ? ' + drop' : ''}${range ? ' × ' + range : ''}`,
    `rec ${fmtSec(Number(p.recupero) || recuperoDef())}`,
    ex && ex.gruppoMuscolare ? ex.gruppoMuscolare : '',
  ].filter(Boolean).join(' · ');
  const lastTxt = last
    ? `Ultima volta ${last.serie.filter(x => x.tipo !== 'riscaldamento').map((x, i, a) => (i === 0 || x.carico !== a[i - 1].carico ? fmtN(x.carico) + ' × ' : '') + x.rip + (x.cedimento ? '*' : '')).join('/')} · ${esc(relDay(last.data))}`
    : '<span class="none">Prima volta</span>';
  const prog = progressione(s);
  const setRow = r => {
    const st = r.set;
    const label = st.tipo === 'drop' ? 'D' : st.tipo === 'riscaldamento' ? 'R' : r.n;
    const tag = [st.tipo === 'drop' ? 'drop set' : '', st.tipo === 'riscaldamento' ? 'riscaldamento' : '', st.cedimento ? 'cedimento' : '', st.note || ''].filter(Boolean).join(' · ');
    const pending = r.done && state.outbox.some(o => o.type === 'add' && o.set.id === r.done.id);
    return `<div class="set ${r.done ? 'done' : 'ghost'}${pending ? ' pending' : ''}" data-n="${r.n}">
      <button class="set-n${st.cedimento ? ' ced' : ''}" aria-label="Dettagli serie ${r.n}">${label}</button>
      <div class="ctl" data-f="carico"><button class="qb" data-d="-1" aria-label="Meno carico">−</button><input class="qv" inputmode="decimal" enterkeyhint="done" value="${fmtN(st.carico)}" aria-label="Carico"><button class="qb" data-d="1" aria-label="Più carico">+</button></div>
      <div class="ctl" data-f="rip"><button class="qb" data-d="-1" aria-label="Meno ripetizioni">−</button><input class="qv" inputmode="numeric" enterkeyhint="done" value="${Math.round(st.rip)}" aria-label="Ripetizioni"><button class="qb" data-d="1" aria-label="Più ripetizioni">+</button></div>
      <button class="check" aria-label="${r.done ? 'Togli la serie' : 'Registra la serie'}">✓</button>
      ${tag ? `<div class="tag">${esc(tag)}</div>` : ''}
    </div>`;
  };
  return `<div class="card ex" data-slot="${s.slot}">
    <div class="ex-head">
      <div class="ex-title"><h3>${esc(s.nome)}</h3><button class="pill" data-act="swap">✎ cambia</button></div>
      ${s.orig && s.nome !== s.orig ? `<div class="ex-sub">al posto di ${esc(s.orig)}, solo per oggi</div>` : ''}
      ${s.extra ? '<div class="ex-sub">aggiunto per oggi</div>' : ''}
      <div class="ex-meta">${esc(meta)}</div>
      <div class="ex-last">${lastTxt}${prog ? ` <span class="prog-hint">prova ${fmtN(prog)} kg</span>` : ''}</div>
      ${p.note ? `<div class="ex-note">${esc(p.note)}</div>` : ''}
    </div>
    <div class="set-head"><span>Serie</span><span>Carico (kg)</span><span>Rip</span><span></span></div>
    <div class="sets">${rows.map(setRow).join('')}</div>
    <div class="ex-foot"><button class="mini" data-act="addset">+ Serie</button></div>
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
    openSheet(`<h2>Allenamento in corso</h2>
      <p class="confirm-text">Hai già registrato ${curSets().length} serie di <b>${esc(cur.giorno)}</b>. Vuoi terminarlo e iniziare <b>${esc(g)}</b>?</p>
      <div class="row-btns"><button class="btn ghost" id="cNo">Annulla</button><button class="btn" id="cYes">Termina e cambia</button></div>`, body => {
      $('#cNo', body).onclick = () => closeSheet();
      $('#cYes', body).onclick = () => { closeSheet(); endSession(); startSession(g); render(); };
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
        });
      });
    });
  });
  $('#addEx').onclick = () => openExercisePicker(null);
  $('#endSess').onclick = () => {
    if (!curSets().length) { endSession(); return; }
    openSheet(`<h2>Termina allenamento</h2>
      <p class="confirm-text">${curSets().length} serie registrate di <b>${esc(state.cur.giorno)}</b>. Salvo l'ora di fine e torno alla scelta del giorno.</p>
      <div class="row-btns"><button class="btn ghost" id="cNo">Continua</button><button class="btn" id="cYes">Termina</button></div>`, body => {
      $('#cNo', body).onclick = () => closeSheet();
      $('#cYes', body).onclick = () => { closeSheet(); endSession(); };
    });
  };
}

function markPending(el, row) {
  if (state.outbox.some(o => (o.type === 'add' && o.set.id === row.done.id) || (o.type === 'update' && o.id === row.done.id))) el.classList.add('pending');
}

/** Toccando il campo il valore si seleziona tutto, così scrivendo lo sostituisci. */
function selectOnFocus(input) {
  let fresh = false;
  input.addEventListener('focus', () => { fresh = true; input.select(); setTimeout(() => input.select(), 0); });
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

/** Dettagli di una serie: tipo, cedimento, note; elimina o registra. */
function openSetSheet(s, row) {
  const st = row.set;
  const tipi = [['normale', 'Normale'], ['drop', 'Drop set'], ['riscaldamento', 'Riscaldamento']];
  const planned = (s.plan.serie || 3) + (s.plan.drop ? 1 : 0);
  const canRemoveRow = !row.done && row.n > planned && row.n === rowsOf(s).length;
  openSheet(`
    <h2>${esc(s.nome)} · serie ${row.n}</h2>
    <p class="sheet-sub">${fmtN(st.carico)} kg × ${Math.round(st.rip)}${row.done ? ` · registrata alle ${esc(row.done.ora)}` : ' · da fare'}</p>
    <div class="seg" id="ssTipo">${tipi.map(([v, l]) => `<button data-v="${v}" class="${st.tipo === v ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="opt-row"><button class="toggle${st.cedimento ? ' on' : ''}" id="ssCed">Cedimento</button></div>
    <label class="field">Note
      <input id="ssNote" type="text" autocomplete="off" value="${esc(st.note || '')}" placeholder="es. lato sinistro, presa larga">
    </label>
    ${row.done ? '<button class="btn danger" id="ssDel">Elimina la serie</button>'
    : `<button class="btn" id="ssLog">Registra la serie</button>${canRemoveRow ? '<div style="height:10px"></div><button class="btn ghost" id="ssRow">Togli questa riga</button>' : ''}`}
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
  const titolo = s ? `Cambia ${s.nome}` : 'Aggiungi un esercizio';
  openSheet(`
    <h2>${esc(titolo)}</h2>
    <p class="sheet-sub">Vale solo per l'allenamento di oggi: il programma non cambia.</p>
    ${s && s.orig && s.nome !== s.orig ? `<button class="btn ghost" id="exRestore">Torna a ${esc(s.orig)}</button><div style="height:10px"></div>` : ''}
    <input class="search" id="exQ" type="search" placeholder="Cerca esercizio o gruppo muscolare" autocomplete="off">
    <div class="pick-list" id="exList"></div>
  `, body => {
    const q = $('#exQ', body);
    const draw = () => {
      const words = norm(q.value).split(' ').filter(Boolean);
      const list = boot().esercizi
        .filter(e => words.every(w => norm(e.nome + ' ' + e.gruppoMuscolare + ' ' + e.attrezzo).includes(w)))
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
            if (/^[=+@]/.test(nome)) { toast('Il nome non può cominciare con ' + nome[0]); return; }
            boot().esercizi.push({ nome, gruppo: '', gruppoMuscolare: '', attrezzo: '', passo: null, passoProprio: null, monolaterale: false, note: '', ultimaData: '' });
            saveBoot();
            queue({ type: 'exercise', esercizio: { nome, nuovo: true } });
            flush();
          }
          pickExercise(s, nome);
          closeSheet();
        };
      });
    };
    q.oninput = draw;
    draw();
    const r = $('#exRestore', body);
    if (r) r.onclick = () => { pickExercise(s, s.orig); closeSheet(); };
  });
}

function pickExercise(s, nome) {
  const cur = state.cur;
  const k = norm(nome);
  if (!cur.ultime[k]) Object.assign(cur.ultime, snapshotLast([nome]));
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
  if (c === activeProgram()) return;
  state.boot.impostazioni.programmaAttivo = c;
  saveBoot();
  queue({ type: 'settings', patch: { programmaAttivo: c } });
  toast('Programma attivo: ' + c);
  render();
  flush();
}

/* ------------------------------------------------------------------ */
/* Storico e impostazioni                                              */
/* ------------------------------------------------------------------ */

let recentLoading = false;
async function renderHistory() {
  const list = state.recent || [];
  $('#histList').innerHTML = list.length ? list.map(s => `<div class="li sess">
      <span><b>${esc(prettyDate(s.data))} · ${esc(s.giorno)}</b><small>Programma ${esc(s.programma)}${s.inizio ? ' · ' + esc(s.inizio) + (s.fine ? '–' + esc(s.fine) : '') : ''}</small></span>
      <span><b>${s.serie || 0} serie</b><small>${s.volume ? fmtN(s.volume) + ' kg' : ''}</small></span></div>`).join('')
    : '<p class="muted">Ancora nessun allenamento.</p>';
  if (recentLoading || !configured() || !navigator.onLine) return;
  recentLoading = true;
  try {
    const data = await api('sessions', { limit: 30 });
    state.recent = data.sessioni;
    store.set('recent', state.recent);
  } catch { /* resta la copia sul telefono */ }
  recentLoading = false;
  if (state.view === 'history') {
    const l = state.recent;
    $('#histList').innerHTML = l.length ? l.map(s => `<div class="li sess">
      <span><b>${esc(prettyDate(s.data))} · ${esc(s.giorno)}</b><small>Programma ${esc(s.programma)}${s.inizio ? ' · ' + esc(s.inizio) + (s.fine ? '–' + esc(s.fine) : '') : ''}</small></span>
      <span><b>${s.serie || 0} serie</b><small>${s.volume ? fmtN(s.volume) + ' kg' : ''}</small></span></div>`).join('')
      : '<p class="muted">Ancora nessun allenamento.</p>';
  }
}

function renderSettings() {
  if (!editing()) {
    $('#cfgUrl').value = state.cfg.url;
    $('#cfgToken').value = state.cfg.token;
    const b = boot();
    $('#setProg').innerHTML = b.programmi.map(p => `<option value="${esc(p.codice)}"${p.codice === activeProgram() ? ' selected' : ''}>${esc(p.codice)}${p.descrizione ? ' · ' + esc(p.descrizione) : ''}</option>`).join('');
    $('#setRec').value = String(recuperoDef());
  }
  $('#appVersion').textContent = APP_VERSION;
}

function switchView(v) {
  state.view = v;
  $$('.view').forEach(s => { s.hidden = s.id !== 'view-' + v; });
  $$('.tabbar button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  $('main').scrollTop = 0;
  render();
}

/* ------------------------------------------------------------------ */
/* Eventi                                                              */
/* ------------------------------------------------------------------ */

/** Un allenamento lasciato aperto un altro giorno si chiude da solo (senza ora di fine). */
function closeStale() {
  if (state.cur && state.cur.data !== todayStr()) {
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

  $('#cfgSave').onclick = async () => {
    state.cfg = { url: $('#cfgUrl').value.trim(), token: $('#cfgToken').value.trim() };
    store.set('cfg', state.cfg);
    $('#cfgStatus').textContent = 'Provo il collegamento…';
    try {
      const data = await api('ping');
      $('#cfgStatus').textContent = `Collegato a "${data.sheet}".`;
      await loadBoot(true);
      flush();
    } catch (err) {
      $('#cfgStatus').textContent = 'Errore: ' + err.message;
    }
  };
  $('#cfgRefresh').onclick = () => loadBoot(true);
  $('#setSave').onclick = () => {
    if (!state.boot) { toast('Prima collega lo script'); return; }
    const prog = $('#setProg').value;
    const rec = Math.round(numIn($('#setRec').value));
    if (rec <= 0 || rec > 1800) { toast('Recupero tra 1 e 1800 secondi'); return; }
    const patch = {};
    if (prog && prog !== activeProgram()) { patch.programmaAttivo = prog; state.boot.impostazioni.programmaAttivo = prog; }
    if (rec !== recuperoDef()) { patch.recupero = rec; state.boot.impostazioni.recupero = rec; }
    if (!Object.keys(patch).length) { toast('Niente da salvare'); return; }
    saveBoot();
    queue({ type: 'settings', patch });
    flush();
    toast('Impostazioni salvate');
  };
  $('#syncNow').onclick = () => { flush(); loadBoot(true); };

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

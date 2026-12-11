// Test del backend con fogli simulati: node tests/backend.test.js
const assert = require('assert');
const { Sheet, SS, contesto, d, t, righe } = require('./fake-sheets');

const HEAD_LOG = ['Data', 'Ora', 'Sessione', 'Giorno', 'Esercizio', 'Serie n°', 'Carico (kg)', 'Rip', 'Tipo', 'Cedimento', 'Note',
  'ID', 'Ordine', 'Monolaterale', 'Peso corporeo (kg)', 'e1RM (kg)', 'Volume (kg)'];

/** Una Scheda allenamento minima, più il foglio Turboanalisi da cui legge il peso. */
function fogli() {
  const imp = [['Impostazione', 'Valore', '', 'Programma', 'Descrizione', '', 'Giorni', '', 'Codice', 'Gruppo muscolare', '',
    'Attrezzo', 'Passo predefinito (kg)', 'Bilanciere (kg)', '', 'Codice', 'Gruppo muscolare', 'Serie min / sett.', 'Serie max / sett.']];
  imp.push(['Programma attivo', 'A', '', 'A', '', '', 'Push', '', 'P', 'Petto', '', 'Bilanciere', 2.5, 20, '', 'P', 'Petto', 10, 20]);
  imp.push(['Recupero predefinito (s)', 120, '', 'B', '', '', 'Pull', '', 'S', 'Schiena', '', 'Manubri', 2, '', '', 'S', 'Schiena', 10, 20]);
  imp.push(['Foglio Turboanalisi (peso)', 'TURBOANALISI_ID_FINTO_1234567890', '', '', '', '', '', '', '', '', '', 'Corpo libero', 2.5]);
  const gym = new SS('Scheda allenamento 2.0', {
    Programma: new Sheet('Programma', [
      ['Programma', 'Giorno', 'Ordine', 'Esercizio', 'Serie', 'Drop', 'Rip min', 'Rip max', 'Recupero', 'Note', 'Monolaterale'],
      ['A', 'Push', 1, 'Panca', 3, '', 5, 7, 180, '', ''],
      ['A', 'Pull', 1, 'Trazioni', 3, '', 8, 10, '', '', ''],
    ], 40),
    Esercizi: new Sheet('Esercizi', [
      ['Esercizio', 'Gruppo', 'Gruppo muscolare', 'Attrezzo', 'Passo (kg)', 'Mono/bi', 'Note', 'Ultima volta', 'Carico', 'Rip', 'Record', 'Secondari', 'Volume ×2', 'Fattore volume'],
      ['Panca', 'P', '', 'Bilanciere', '', '', '', '', '', '', '', 'Tr', '', ''],
      ['Trazioni', 'S', '', 'Corpo libero', '', '', '', '', '', '', '', '', '', ''],
      ['Curl', 'S', '', 'Manubri', '', '', '', '', '', '', '', '', '', ''],
    ], 40),
    Log: new Sheet('Log', [HEAD_LOG], 200),
    Sessioni: new Sheet('Sessioni', [['ID', 'Data', 'Programma', 'Giorno', 'Inizio', 'Fine', 'Note']], 50),
    Archivio: new Sheet('Archivio', [HEAD_LOG], 2),
    Mesi: new Sheet('Mesi', [['Mese', 'Esercizio', 'Sessioni', 'Serie', 'Miglior serie', 'Record e1RM (kg)', 'Volume (kg)']], 2),
    Impostazioni: new Sheet('Impostazioni', imp, 14),
  }, 'Europe/Rome', 'GYM');
  const turbo = new SS('Turboanalisi', { Misure: new Sheet('Misure', [['Data', 'Peso (kg)'], [d('2026-12-01'), 80]]) });
  return { GYM: gym, TURBOANALISI_ID_FINTO_1234567890: turbo };
}

let n = 0;
const prova = (nome, fn) => { fn(); n++; console.log('ok  ' + nome); };
function nuovo(adesso) {
  const f = fogli();
  const ctx = contesto(f, { attivo: 'GYM', adesso: adesso && (() => new Date(adesso)) });
  const call = req => JSON.parse(ctx.handle_(Object.assign({ token: 'segreto' }, req)).s);
  return { f, ctx, call, sh: name => f.GYM.sheets[name] };
}
const serie = (id, sessione, data, ora, esercizio, nn, carico, rip, extra = {}) =>
  Object.assign({ id, sessione, data, ora, giorno: 'Push', esercizio, n: nn, carico, rip, programma: 'A' }, extra);
const giorni = x => Object.fromEntries(righe(x.sh('Giorni')).map(r => [x.ctx.cellDate_(r[0]), r.slice(1)]));

/* ---------- serie, sessioni e scheda Giorni ---------- */
{
  const x = nuovo('2026-12-11T19:00:00');
  prova('token sbagliato: errore da riprovare, nessuna scrittura', () => {
    const r = JSON.parse(x.ctx.handle_({ token: 'no', action: 'addSets', sets: [serie('a', 's1', '2026-12-10', '18:00', 'Panca', 1, 80, 6)] }).s);
    assert.strictEqual(r.ok, false); assert.strictEqual(r.retry, true);
    assert.strictEqual(righe(x.sh('Log')).length, 0);
  });

  prova('GET rifiutata: il token non deve mai stare in un URL', () => {
    assert.strictEqual(JSON.parse(x.ctx.doGet({ parameter: { token: 'segreto', action: 'ping' } }).s).ok, false);
    assert.ok(JSON.parse(x.ctx.doPost({ postData: { contents: JSON.stringify({ token: 'segreto', action: 'ping' }) } }).s).ok);
  });

  prova('addSets scrive il Log, crea la sessione e la scheda Giorni', () => {
    const r = x.call({ action: 'addSets', sets: [
      serie('a', 's1', '2026-12-10', '18:00', 'Panca', 0, 40, 10, { tipo: 'riscaldamento' }),
      serie('b', 's1', '2026-12-10', '18:05', 'Panca', 1, 80, 6),
      serie('c', 's1', '2026-12-10', '18:10', 'Panca', 2, 80, 6),
    ] });
    assert.ok(r.ok, r.error);
    assert.strictEqual(righe(x.sh('Log')).length, 3);
    assert.strictEqual(righe(x.sh('Sessioni')).length, 1);
    // 2 serie allenanti, volume 2 x 80 x 6, minuti dalla prima all'ultima serie (manca la fine)
    assert.deepStrictEqual(giorni(x)['2026-12-10'], [1, 2, 960, 10]);
  });

  prova('stessa serie rimandata dalla coda offline: nessun doppione', () => {
    x.call({ action: 'addSets', sets: [serie('b', 's1', '2026-12-10', '18:05', 'Panca', 1, 80, 6)] });
    assert.strictEqual(righe(x.sh('Log')).length, 3);
  });

  prova('fine allenamento: i minuti diventano Inizio-Fine', () => {
    assert.ok(x.call({ action: 'saveSession', session: { id: 's1', fine: '19:15' } }).ok);
    assert.strictEqual(giorni(x)['2026-12-10'][3], 75);
  });

  prova('corpo libero: peso corporeo da Turboanalisi nel volume; manubri contano doppio', () => {
    x.call({ action: 'addSets', sets: [
      serie('d', 's2', '2026-12-11', '10:00', 'Trazioni', 1, 0, 10, { giorno: 'Pull' }),
      serie('e', 's2', '2026-12-11', '10:05', 'Curl', 1, 10, 10, { giorno: 'Pull' }),
    ] });
    assert.strictEqual(righe(x.sh('Log')).find(r => r[11] === 'd')[14], 80);
    assert.deepStrictEqual(giorni(x)['2026-12-11'].slice(0, 3), [1, 2, 800 + 200]);
  });

  prova('allenamento iniziato all\'una di notte: conta per il giorno che manda l\'app (quello prima)', () => {
    x.call({ action: 'addSets', sets: [serie('f', 's3', '2026-12-11', '01:00', 'Panca', 1, 60, 5)] });
    const g = giorni(x);
    assert.ok(!g['2026-12-12']);
    assert.deepStrictEqual(g['2026-12-11'].slice(0, 3), [2, 3, 1300]);
  });

  prova('allenamento a cavallo della mezzanotte senza fine: minuti dalla prima all\'ultima serie', () => {
    x.call({ action: 'addSets', sets: [
      serie('m1', 's4', '2026-12-08', '23:30', 'Panca', 1, 60, 5),
      serie('m2', 's4', '2026-12-08', '00:20', 'Panca', 2, 60, 5),
      serie('m0', 's4', '2026-12-08', '23:25', 'Panca', 0, 30, 5, { tipo: 'riscaldamento' }),
    ] });
    assert.deepStrictEqual(giorni(x)['2026-12-08'], [1, 2, 600, 55]);
    x.call({ action: 'deleteSession', id: 's4' });
  });

  prova('serie corretta dallo Storico: giorno aggiornato', () => {
    assert.ok(x.call({ action: 'updateSet', id: 'c', carico: 100 }).ok);
    assert.strictEqual(giorni(x)['2026-12-10'][2], 1080);
  });

  prova('serie eliminata e sessione eliminata: il giorno si aggiorna e poi sparisce', () => {
    assert.ok(x.call({ action: 'deleteSet', id: 'b' }).ok);
    assert.strictEqual(giorni(x)['2026-12-10'][1], 1);
    const r = x.call({ action: 'deleteSession', id: 's1' });
    assert.ok(r.ok, r.error);
    assert.ok(!giorni(x)['2026-12-10']);
  });

  prova('Volume ×2 cambiato su un esercizio: Giorni ricalcolata da capo', () => {
    const r = x.call({ action: 'saveExercise', vecchioNome: 'Curl', esercizio: { nome: 'Curl', gruppo: 'S', attrezzo: 'Manubri', volumeDoppio: false } });
    assert.ok(r.ok, r.error);
    assert.strictEqual(giorni(x)['2026-12-11'][2], 800 + 100 + 300);
  });

  prova('testo che sembra una formula nelle note: scritto come testo', () => {
    x.call({ action: 'addSets', sets: [serie('g', 's2', '2026-12-11', '10:20', 'Curl', 2, 10, 8, { giorno: 'Pull', note: '=1+1' })] });
    assert.strictEqual(righe(x.sh('Log')).find(r => r[11] === 'g')[10], "'=1+1");
  });

  prova('bootstrap risponde con programma, ultime volte e record', () => {
    const r = x.call({ action: 'bootstrap' });
    assert.ok(r.ok, r.error);
    assert.strictEqual(r.impostazioni.programmaAttivo, 'A');
    assert.ok(r.record.trazioni && r.ultime.curl);
  });
}

/* ---------- condensazione ---------- */
{
  const x = nuovo('2026-12-16T09:00:00');
  const L = x.sh('Log').data;
  const riga = (id, data, ora, ses, es, nn, carico, rip, tipo = 'normale') =>
    [d(data), t(ora), ses, 'Push', es, nn, carico, rip, tipo, '', '', id, nn, '', ''];
  L.push(riga('n1', '2026-11-20', '18:00', 'sn', 'Panca', 1, 80, 6));
  L.push(riga('n2', '2026-11-20', '18:05', 'sn', 'Panca', 2, 85, 5));
  L.push(riga('n3', '2026-11-20', '18:10', 'sn', 'Panca', 0, 40, 10, 'riscaldamento'));
  L.push(riga('d1', '2026-12-02', '18:00', 'sd', 'Panca', 1, 82.5, 6));
  x.sh('Sessioni').data.push(['sn', d('2026-11-20'), 'A', 'Push', t('17:55'), t('19:00'), ''], ['sd', d('2026-12-02'), 'A', 'Push', t('18:00'), '', '']);

  prova('anteprima: dice cosa farebbe senza toccare il foglio', () => {
    const r = x.ctx.anteprimaCondensazione();
    assert.deepStrictEqual([r.aperto, r.mesi, r.righe], ['2026-12', ['2026-11'], 3]);
    assert.strictEqual(righe(x.sh('Log')).length, 4);
  });

  let giorniPrima;
  prova('manutenzione dal 15: le serie di novembre vanno in Archivio, Mesi riassume', () => {
    x.ctx.ricostruisciGiorni_();
    giorniPrima = JSON.stringify(giorni(x));
    const r = x.ctx.manutenzione();
    assert.deepStrictEqual(r.mesi, ['2026-11']);
    assert.deepStrictEqual(righe(x.sh('Log')).map(r => r[11]), ['d1']);
    assert.deepStrictEqual(righe(x.sh('Archivio')).map(r => r[11]), ['n1', 'n2', 'n3']);
    const m = righe(x.sh('Mesi'));
    assert.strictEqual(m.length, 1);
    assert.deepStrictEqual(m[0].slice(1), ['Panca', 1, 2, '85 × 5', 99.2, 905]);
  });

  prova('Giorni identica prima e dopo la condensazione', () => {
    assert.strictEqual(JSON.stringify(giorni(x)), giorniPrima);
  });

  prova('storico, record e ultime volte leggono anche l\'Archivio', () => {
    const h = x.call({ action: 'history', esercizio: 'Panca' });
    assert.strictEqual(h.totaleSessioni, 2);
    const b = x.call({ action: 'bootstrap' });
    assert.strictEqual(b.record.panca.maxCarico, 85);
    const s = x.call({ action: 'sessions' });
    assert.strictEqual(s.sessioni.find(z => z.id === 'sn').serie, 2);
  });

  prova('seconda manutenzione: nessun doppione', () => {
    x.ctx.manutenzione();
    assert.strictEqual(righe(x.sh('Archivio')).length, 3);
    assert.strictEqual(righe(x.sh('Mesi')).length, 1);
  });

  prova('serie archiviata corretta: aggiornati Archivio, Mesi e Giorni', () => {
    assert.ok(x.call({ action: 'updateSet', id: 'n2', carico: 90 }).ok);
    assert.strictEqual(righe(x.sh('Mesi'))[0][4], '90 × 5');
    assert.strictEqual(giorni(x)['2026-11-20'][2], 930);
  });

  prova('serie di novembre arrivata tardi dalla coda, già archiviata: nessun doppione', () => {
    x.call({ action: 'addSets', sets: [serie('n1', 'sn', '2026-11-20', '18:00', 'Panca', 1, 80, 6)] });
    assert.strictEqual(righe(x.sh('Log')).length, 1);
  });

  prova('data della sessione cambiata: allineate anche le serie archiviate', () => {
    assert.ok(x.call({ action: 'saveSession', session: { id: 'sn', data: '2026-11-21' } }).ok);
    assert.ok(righe(x.sh('Archivio')).every(r => x.ctx.cellDate_(r[0]) === '2026-11-21'));
    const g = giorni(x);
    assert.ok(!g['2026-11-20'] && g['2026-11-21']);
  });

  prova('installaTrigger: backup del lunedì e manutenzione del mattino, senza doppioni', () => {
    x.ctx.installaTrigger(); x.ctx.installaTrigger();
    assert.deepStrictEqual(x.ctx.__triggers.map(tr => tr.getHandlerFunction()).sort(), ['backupSettimanale', 'manutenzione']);
  });
}

console.log(`\n${n} controlli superati`);

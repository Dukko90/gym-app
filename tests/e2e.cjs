// Prova end-to-end: l'app vera in Chromium, collegata al vero Code.gs che gira su fogli simulati.
// node tests/e2e.cjs [cartella-screenshot]
const path = require('path');
const assert = require('assert');
const { Sheet, SS, contesto, d, t, righe } = require('./fake-sheets');
const { avvia, contatore } = require('./e2e-base.cjs');

const ROOT = path.join(__dirname, '..');
const SHOTS = process.argv[2] || '';

/* ---------- dati simulati: tre settimane di allenamenti ---------- */
const iso = dt => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
// giorno k giorni fa, con il giorno che cambia alle 5 come nell'app
const giorno = k => { const x = new Date(Date.now() - 5 * 3600e3); x.setDate(x.getDate() - k); return iso(x); };
const HEAD = ['Data', 'Ora', 'Sessione', 'Giorno', 'Esercizio', 'Serie n°', 'Carico (kg)', 'Rip', 'Tipo', 'Cedimento', 'Note',
  'ID', 'Ordine', 'Monolaterale', 'Peso corporeo (kg)', 'e1RM (kg)', 'Volume (kg)'];
const log = [HEAD];
const ses = [['ID', 'Data', 'Programma', 'Giorno', 'Inizio', 'Fine', 'Note']];
for (let k = 21; k >= 2; k -= 2) {
  const push = k % 4 === 1 || k % 4 === 3 ? false : true;
  const g = push ? 'Push' : 'Pull';
  const id = 'S' + k;
  ses.push([id, d(giorno(k)), 'A', g, t('18:00'), t('19:10'), '']);
  const es = push ? [['Panca', 80 + (21 - k) / 2], ['Curl', 12]] : [['Trazioni', 0], ['Rematore', 60]];
  es.forEach(([nome, carico], j) => {
    for (let n = 1; n <= 3; n++) log.push([d(giorno(k)), t(`18:${String(10 + j * 20 + n * 5).padStart(2, '0')}`), id, g, nome, n, carico, 8, 'normale', '', '', id + nome + n, j + 1, '', nome === 'Trazioni' ? 80 : '']);
  });
}
const imp = [['Impostazione', 'Valore', '', 'Programma', 'Descrizione', '', 'Giorni', '', 'Codice', 'Gruppo muscolare', '',
  'Attrezzo', 'Passo predefinito (kg)', 'Bilanciere (kg)', '', 'Codice', 'Gruppo muscolare', 'Serie min / sett.', 'Serie max / sett.']];
imp.push(['Programma attivo', 'A', '', 'A', 'Forza', '', 'Push', '', 'P', 'Petto', '', 'Bilanciere', 2.5, 20, '', 'P', 'Petto', 6, 12]);
imp.push(['Recupero predefinito (s)', 120, '', 'B', '', '', 'Pull', '', 'S', 'Schiena', '', 'Manubri', 2, '', '', 'S', 'Schiena', 6, 12]);
imp.push(['Foglio Turboanalisi (peso)', 'TURBO_ID_FINTO_1234567890123456', '', '', '', '', '', '', 'Bi', 'Bicipiti', '', 'Corpo libero', 2.5, '', '', 'Bi', 'Bicipiti', 4, 8]);
const fogli = {
  GYM: new SS('Scheda allenamento 2.0', {
    Programma: new Sheet('Programma', [
      ['Programma', 'Giorno', 'Ordine', 'Esercizio', 'Serie', 'Drop', 'Rip min', 'Rip max', 'Recupero', 'Note', 'Monolaterale'],
      ['A', 'Push', 1, 'Panca', 3, '', 6, 8, 180, '', ''],
      ['A', 'Push', 2, 'Curl', 3, '', 8, 10, 90, '', ''],
      ['A', 'Pull', 1, 'Trazioni', 3, '', 6, 8, 150, '', ''],
      ['A', 'Pull', 2, 'Rematore', 3, '', 8, 10, 120, '', ''],
    ], 40),
    Esercizi: new Sheet('Esercizi', [
      ['Esercizio', 'Gruppo', 'Gruppo muscolare', 'Attrezzo', 'Passo (kg)', 'Mono/bi', 'Note', 'Ultima volta', 'Carico', 'Rip', 'Record', 'Secondari', 'Volume ×2', 'Fattore volume'],
      ['Panca', 'P', 'Petto', 'Bilanciere', '', '', '', '', '', '', '', 'Bi', '', 1],
      ['Curl', 'Bi', 'Bicipiti', 'Manubri', '', '', '', '', '', '', '', '', '', 2],
      ['Trazioni', 'S', 'Schiena', 'Corpo libero', '', '', '', '', '', '', '', 'Bi', '', 1],
      ['Rematore', 'S', 'Schiena', 'Bilanciere', '', '', '', '', '', '', '', '', '', 1],
    ], 40),
    Log: new Sheet('Log', log, 300),
    Sessioni: new Sheet('Sessioni', ses, 50),
    Archivio: new Sheet('Archivio', [HEAD], 2),
    Mesi: new Sheet('Mesi', [['Mese', 'Esercizio', 'Sessioni', 'Serie', 'Miglior serie', 'Record e1RM (kg)', 'Volume (kg)']], 2),
    Impostazioni: new Sheet('Impostazioni', imp, 14),
  }, 'Europe/Rome', 'GYM'),
  TURBO_ID_FINTO_1234567890123456: new SS('Turboanalisi', { Misure: new Sheet('Misure', [['Data', 'Peso (kg)'], [d(giorno(3)), 80.4]]) }),
};
const gs = contesto(fogli, { attivo: 'GYM' });
const sh = n => fogli.GYM.sheets[n];
const giorniFoglio = () => Object.fromEntries(righe(sh('Giorni')).map(r => [gs.cellDate_(r[0]), r.slice(1)]));

(async () => {
  const app = await avvia(ROOT, gs);
  const ok = contatore();
  const errori = [];
  for (const scheme of ['light', 'dark']) {
    const page = await app.pagina(scheme, { shots: Boolean(SHOTS) });
    await page.goto(app.base);
    await page.evaluate(([u]) => localStorage.setItem('gt:cfg', JSON.stringify({ url: u, token: 'segreto' })), [app.SCRIPT_URL]);
    await page.reload();
    await page.waitForSelector('#workout .day[data-g="Push"]');
    const idle = () => page.waitForFunction(() => !document.querySelector('#syncDot').classList.contains('pending'), null, { timeout: 15000 });
    const shot = async nome => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${nome}-${scheme}.png`) }); };
    await page.click('#workout .day[data-g="Push"]');
    await page.waitForSelector('#workout .card.ex .set');
    await shot('allenamento');
    if (scheme === 'light') {
      ok('programma dal foglio, giorno Push con le serie precompilate');
      assert.notStrictEqual(await page.evaluate(() => document.activeElement.tagName), 'INPUT');
      ok('nessun campo prende il fuoco da solo');
      // + sul carico della prima serie, poi ✓
      const prima = await page.inputValue('#workout .card.ex .set[data-n="1"] [data-f="carico"] .qv');
      await page.click('#workout .card.ex .set[data-n="1"] [data-f="carico"] .qb[data-d="1"]');
      assert.strictEqual(Number((await page.inputValue('#workout .card.ex .set[data-n="1"] [data-f="carico"] .qv')).replace(',', '.')), Number(prima.replace(',', '.')) + 2.5);
      await page.click('#workout .card.ex .set[data-n="1"] .check');
      await idle();
      await page.waitForTimeout(300);
      const nuove = righe(sh('Log')).filter(r => gs.cellDate_(r[0]) === giorno(0));
      assert.strictEqual(nuove.length, 1);
      assert.strictEqual(nuove[0][6], Number(prima.replace(',', '.')) + 2.5);
      ok('− / + e ✓: serie nel Log con il carico cambiato');
      const g = giorniFoglio()[giorno(0)];
      assert.deepStrictEqual(g.slice(0, 3), [1, 1, Math.round(nuove[0][6] * nuove[0][7])]);
      ok('scheda Giorni aggiornata subito per Turboanalisi');
      if (await page.isVisible('#timer')) ok('recupero partito dopo la serie');
      await shot('allenamento-serie');
      // offline: la serie resta in coda
      app.rete(false);
      await page.context().setOffline(true);
      await page.click('#workout .card.ex .set[data-n="2"] .check');
      await page.waitForTimeout(400);
      assert.strictEqual(righe(sh('Log')).filter(r => gs.cellDate_(r[0]) === giorno(0)).length, 1);
      app.rete(true);
      await page.context().setOffline(false);
      await idle();
      await page.waitForTimeout(300);
      assert.strictEqual(righe(sh('Log')).filter(r => gs.cellDate_(r[0]) === giorno(0)).length, 2);
      ok('offline: la serie resta in coda e arriva al foglio quando torna la rete');
    }
    await page.click('.tabbar button[data-view="history"]');
    await page.waitForSelector('#histBody > *');
    await page.waitForTimeout(500);
    await shot('storico');
    await page.click('.tabbar button[data-view="db"]');
    await page.waitForSelector('#dbBody > *');
    await shot('database');
    await page.click('.tabbar button[data-view="settings"]');
    await page.waitForSelector('#appVersion');
    await page.waitForTimeout(300);
    await shot('impostazioni');
    if (scheme === 'light') ok('Storico, Database e Impostazioni si aprono');
    errori.push(...page.errori);
  }
  // all'una e mezza di notte l'allenamento nuovo è ancora del giorno prima
  {
    const page = await app.pagina('light');
    const [a, m, g] = giorno(-1).split('-').map(Number);
    await page.clock.setFixedTime(new Date(a, m - 1, g, 1, 30));
    await page.goto(app.base);
    await page.evaluate(([u]) => localStorage.setItem('gt:cfg', JSON.stringify({ url: u, token: 'segreto' })), [app.SCRIPT_URL]);
    await page.reload();
    await page.waitForSelector('#workout .day[data-g="Push"]');
    const prima = righe(sh('Log')).filter(r => gs.cellDate_(r[0]) === giorno(0)).length;
    await page.click('#workout .day[data-g="Push"]');
    await page.waitForSelector('#workout .card.ex .set');
    await page.click('#workout .card.ex .set[data-n="1"] .check');
    await page.waitForFunction(() => !document.querySelector('#syncDot').classList.contains('pending'), null, { timeout: 15000 });
    await page.waitForTimeout(300);
    assert.strictEqual(righe(sh('Log')).filter(r => gs.cellDate_(r[0]) === giorno(0)).length, prima + 1);
    assert.strictEqual(righe(sh('Log')).filter(r => gs.cellDate_(r[0]) === giorno(-1)).length, 0);
    ok('alle 01:30 l\'allenamento nuovo va al giorno prima (il giorno cambia alle 5)');
    errori.push(...page.errori);
    await page.context().close();
  }
  assert.deepStrictEqual(errori, []);
  ok('nessun errore JavaScript');
  await app.chiudi();
  console.log(`\n${ok.totale()} controlli end-to-end superati`);
})().catch(e => { console.error(e); process.exit(1); });

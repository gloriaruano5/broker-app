// Prueba de la app entera en un navegador con datos REALES: abre todas las pantallas y contrasta cada precio.
// LS Exchange, Nasdaq, SEC, noticias y sentimiento se piden de verdad. Yahoo bloquea a los servidores de GitHub, así que su
// respuesta se compone con la cotización real de CNBC y el historial real de Nasdaq o Coinbase (si no lo hay, plano y se dice).
// Las posiciones son inventadas (1 acción de cada): aquí no hay datos de ninguna cartera.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { DEFAULT_ASSETS, nasdaq, history } from './lib.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const W = new URL('../app/src/main/assets/www/', import.meta.url);
const UA = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36' };
const get = async (u, h = {}) => { for (let k = 0; ; k++) try { const r = await fetch(u, { headers: { ...UA, ...h }, signal: AbortSignal.timeout(20000) }); if (r.status >= 500 && k < 2) continue; return { s: r.status, t: await r.text() }; } catch (e) { if (k > 1) return { s: 0, t: String(e) }; } };
const CN = { gold: 'PPFB-DE', water: 'IQQQ-DE', allworld: 'VWCE-DE', sp500: 'SXR8-DE', nucera: 'NCH2-DE', mitsu: '8058.T-JP', japan: 'LCUJ-DE', china: 'ICGA-DE', copx: '4COP-DE', copper: 'OD7C-DE', btc: 'BTC.CB=', eth: 'ETH.CB=', sol: 'SOL.CB=' };
const num = x => +String(x).replace(/[,%]/g, ''), Y = Object.fromEntries(DEFAULT_ASSETS.map(a => [a.yahoo, a]));

// Cotizaciones reales de su bolsa de origen y cambios de moneda.
const q = {}, syms = DEFAULT_ASSETS.map(a => CN[a.id] || a.yahoo).concat(['EUR=', 'EURJPY=']);
const c = await get('https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=' + encodeURIComponent(syms.join('|')) + '&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json');
for (const x of [].concat(JSON.parse(c.t).FormattedQuoteResult.FormattedQuote)) if (num(x.last) > 0) {
  const t = Date.parse(String(x.last_time || '').replace(/([+-]\d\d)(\d\d)$/, '$1:$2')); q[x.symbol] = { px: num(x.last), prev: num(x.previous_day_closing), t: (t || Date.now()) / 1000, ccy: x.currencyCode, exch: x.exchange };
}
console.log('CNBC:', Object.keys(q).length, 'cotizaciones; EUR/USD', q['EUR='] && q['EUR='].px, 'EUR/JPY', q['EURJPY='] && q['EURJPY='].px);
const hist = {}, flat = [];
await Promise.all(DEFAULT_ASSETS.map(async a => { const h = /^[A-Z]{1,5}$/.test(a.yahoo) ? await nasdaq(a.yahoo) : a.yahoo.endsWith('-USD') ? await history(a) : { err: 1 }; if (!h.err) hist[a.yahoo] = h; else flat.push(a.name); }));
const bce = await get('https://data-api.ecb.europa.eu/service/data/EXR/D.USD+JPY.EUR.SP00.A?startPeriod=2003-01-01&format=csvdata&detail=dataonly');
const fxH = { USD: { t: [], c: [] }, JPY: { t: [], c: [] } };
if (bce.s === 200) for (const l of bce.t.split('\n').slice(1)) { const m = /EXR\.D\.(USD|JPY)\.EUR.*?(\d{4}-\d\d-\d\d),([\d.]+)/.exec(l); if (m) { fxH[m[1]].t.push(Date.parse(m[2]) / 1000); fxH[m[1]].c.push(+m[3]); } }
console.log('BCE:', fxH.USD.c.length, 'cambios diarios; último USD', fxH.USD.c.at(-1), 'JPY', fxH.JPY.c.at(-1));

function chart(sym, range, iv) {
  const m = /^EUR(\w{3})=X$/.exec(sym), a = Y[sym]; let x, h;
  if (m) { x = q[m[1] === 'USD' ? 'EUR=' : 'EUR' + m[1] + '=']; h = fxH[m[1]]; if (!x && h && h.c.length) x = { px: h.c.at(-1), t: Date.now() / 1000 }; if (x) x = { ...x, ccy: m[1] }; } else if (a) { x = q[CN[a.id] || sym]; h = hist[sym]; }
  if (!x) return null;
  const now = Date.now() / 1000, from = now - ({ '5d': 5, '1mo': 30, '1y': 366, '2y': 731, '5y': 1827, '10y': 3653 }[range] || 1e5) * 86400;
  const today = Math.floor(x.t / 86400) * 86400; let t = [], cl = [];
  if (h && h.c.length) h.t.forEach((z, i) => { if (z >= from && z < today) { t.push(z); cl.push(h.c[i]); } });
  else for (let z = today - 700 * 86400; z < today; z += 86400) if (z >= from && ![0, 6].includes(new Date(z * 1000).getUTCDay())) { t.push(z); cl.push(x.prev || x.px); }
  if (iv === '1wk' || iv === '1mo') { const k = iv === '1wk' ? 5 : 21; const s = t.length % k; t = t.filter((_, i) => i % k === s % k); cl = cl.filter((_, i) => i % k === s % k); }
  t.push(Math.round(x.t)); cl.push(x.px);
  return { chart: { result: [{ meta: { currency: x.ccy, regularMarketPrice: x.px, regularMarketTime: Math.round(x.t), fullExchangeName: x.exch || 'su bolsa' }, timestamp: t, indicators: { quote: [{ close: cl, open: cl, high: cl, low: cl, volume: cl.map(() => 1) }] } }] } };
}

const errs = [], ls = {}, cache = new Map();
const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), ctx = await b.newContext({ viewport: { width: 393, height: 850 }, timezoneId: 'Europe/Madrid', locale: 'es-ES' }), p = await ctx.newPage();
p.on('pageerror', e => errs.push('Error de la página: ' + e.message));
await ctx.route('**/*', async r => {
  const u = r.request().url(), H = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  if (u.startsWith('http://app.local/')) { const f = new URL(new URL(u).pathname.slice(1) || 'index.html', W); return fs.existsSync(f) ? r.fulfill({ path: f.pathname }) : r.fulfill({ status: 404, body: '' }); }
  if (/yahoo\.com/.test(u)) { const m = /chart\/([^?]+)\?range=(\w+)&interval=(\w+)/.exec(u), x = m && !/m$/.test(m[3]) && chart(decodeURIComponent(m[1]), m[2], m[3]); return r.fulfill({ status: x ? 200 : 404, body: x ? JSON.stringify(x) : '', headers: H }); }
  const own = /raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+\/(.+)$/.exec(u);
  if (own) { const f = new URL('../' + own[1], import.meta.url); return r.fulfill({ status: fs.existsSync(f) ? 200 : 404, body: fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '', headers: H }); }
  const h = /nasdaq/.test(u) ? { Accept: 'application/json', Origin: 'https://www.nasdaq.com', Referer: 'https://www.nasdaq.com/' } : /cnn/.test(u) ? { Referer: 'https://edition.cnn.com/', Origin: 'https://edition.cnn.com' } : {};
  if (!cache.has(u)) cache.set(u, get(u, h)); const x = await cache.get(u);
  if (/dataForInstrument/.test(u)) try { const j = JSON.parse(x.t); if (j.series.intraday.data.length) ls[j.info.isin] = j.series.intraday.data.at(-1)[1]; } catch (e) { errs.push('LS Exchange responde algo raro: ' + x.s + ' ' + x.t.slice(0, 80)); }
  r.fulfill({ status: x.s || 503, body: x.t, headers: { ...H, 'content-type': 'text/plain; charset=utf-8' } });
});
const text = () => p.evaluate(() => document.querySelector('#view').innerText);
const check = async n => { const t = await text(), bad = t.match(/NaN|undefined|Infinity|\[object|Error: .*/g); if (bad) errs.push(`${n}: aparece «${[...new Set(bad)].join(', ')}»`); if (t.length < 60) errs.push(n + ': pantalla vacía'); return t; };
await p.goto('http://app.local/index.html'); await p.waitForTimeout(500);
await p.evaluate(() => { const A = window.DEFAULT_ASSETS.map(a => Object.assign({}, a, { qty: 1, costEur: 100, avgEur: 100, cost: 0, seeded: 'exacta 2026-12-01' })); localStorage.setItem('assets', JSON.stringify(A)); });
await p.reload(); await p.waitForTimeout(15000);
const cart = await check('Cartera'); console.log('\n' + cart.slice(0, 900).replace(/\n+/g, ' | '));
if (!DEFAULT_ASSETS.length) errs.push('sin activos');

// Cada ficha: precio que enseña la app frente a LS Exchange y a su bolsa de origen.
const e = s => +String(s).replace(/\./g, '').replace(',', '.'); let nLs = 0;
console.log('\nActivo · precio en la app · LS Exchange · bolsa de origen en € · diferencia');
for (const a of DEFAULT_ASSETS) {
  await p.evaluate(i => window.openAsset(i), a.id); await p.waitForFunction(() => /€/.test((document.querySelector('#dPx') || {}).innerText || ''), null, { timeout: 8000 }).catch(() => {});
  const px = await p.evaluate(() => [(document.querySelector('#dPx') || {}).innerText || '', (document.querySelector('#dSrc') || {}).innerText || '']);
  const x = q[CN[a.id] || a.yahoo], shown = e((/([\d.]+,\d+) €/.exec(px[0]) || [])[1]), key = await p.evaluate(i => Object.keys(localStorage).filter(k => /^c:ls:/.test(k)).map(k => [k.slice(5), JSON.parse(localStorage.getItem(k)).v]), 0), isin = a.isin || null, L = key.find(k => k[0] === isin) || null;
  const fx = x && (x.ccy === 'EUR' ? 1 : x.ccy === 'USD' ? q['EUR='] && q['EUR='].px : x.ccy === 'JPY' ? (q['EURJPY='] || { px: fxH.JPY.c.at(-1) }).px : null), home = x && fx ? x.px / fx : null, l = L ? L[1].px : null; if (/LS Exchange|Trade Republic/.test(px[1])) nLs++;
  const dif = home ? shown / home - 1 : null;
  console.log(`${a.name} · ${shown} € · ${l ?? '–'} · ${home ? home.toFixed(2) : '–'} · ${dif == null ? '–' : (dif * 100).toFixed(1) + '%'} · ${px[1].replace(/\s+/g, ' ').slice(0, 130)}`);
  if (!x) { console.log('   (sin cotización de contraste)'); continue; }
  if (!(shown > 0)) errs.push(a.name + ': la ficha no enseña precio'); if (dif != null && Math.abs(dif) > 0.06) errs.push(`${a.name}: la app enseña ${shown} € y su bolsa da ${home.toFixed(2)} €`);
}
const conLs = DEFAULT_ASSETS.filter(a => !a.yahoo.endsWith('-USD')).length; if (nLs < conLs - 2) errs.push(`Solo ${nLs} de ${conLs} activos tienen precio de LS Exchange`);
// Todas las pestañas de una acción, un fondo y una cripto; y el resto de pantallas.
for (const id of ['nvda', 'gold', 'btc']) { await p.evaluate(i => window.openAsset(i), id); await p.waitForTimeout(500);
  for (const t of await p.$$eval('.pill[data-t]', l => l.map(x => x.dataset.t))) { await p.evaluate(t => document.querySelector(`.pill[data-t=${t}]`).click(), t); await p.waitForFunction(() => !document.querySelector('#tabBody .loading'), null, { timeout: 15000 }).catch(() => errs.push(id + '/' + t + ': no termina de cargar')); await p.waitForTimeout(700); const tx = await check(id + '/' + t); if (id === 'nvda' && t === 'analisis') console.log('\n' + (/Previsión a 1 año[\s\S]{0,2300}/.exec(tx.slice(tx.indexOf('🔮'))) || [''])[0].replace(/\n+/g, ' | ')); } }
for (const t of ['riesgo', 'agenda', 'mercado', 'ajustes']) { await p.evaluate(t => document.querySelector(`[data-tab=${t}]`).click(), t); await p.waitForTimeout(4000); const tx = await check(t); if (t === 'riesgo') console.log('\n' + (/Riesgo de tu cartera[\s\S]{0,350}/.exec(tx) || [''])[0].replace(/\n+/g, ' | ')); }
for (const s of ['plansBtn', 'taxBtn', 'jBtn', 'oppBtn']) { await p.evaluate(() => document.querySelector('[data-tab=cartera]').click()); await p.waitForTimeout(400); await p.evaluate(s => document.querySelector('#' + s).click(), s); if (s === 'oppBtn') await p.waitForFunction(() => /Oportunidades de hoy|No se han podido/.test(document.querySelector('#view').innerText), null, { timeout: 130000 }).catch(() => errs.push('Oportunidades no termina')); else await p.waitForTimeout(2500); const tx = await check(s); if (s === 'oppBtn') console.log('\n' + tx.slice(tx.indexOf('\n1\n'), tx.indexOf('\n1\n') + 700).replace(/\n+/g, ' | ')); }
await b.close();
if (flat.length) console.log('\nSin historial real aquí (solo se contrasta su precio): ' + flat.join(', '));
console.log(errs.length ? '\nFALLOS:\n- ' + [...new Set(errs)].join('\n- ') : '\nTodo correcto con datos reales.');
if (errs.length) process.exitCode = 1;

/* Mi Cartera: seguimiento de inversiones. Todo el estado se guarda en el móvil (localStorage). */
(function () {
  'use strict';
  const A = window.Analysis;
  const $ = s => document.querySelector(s);
  const view = $('#view');
  const DISCLAIMER = 'Análisis automático y orientativo. No es asesoramiento financiero: nadie puede predecir el precio. La decisión final es tuya.';

  // ---------- Almacenamiento ----------
  function load(k, def) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch (e) { return def; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* lleno: se ignora */ } }
  let assets = load('assets', null) || window.DEFAULT_ASSETS.map(a => Object.assign({ qty: 0, cost: 0 }, a));
  // Si la lista inicial se corrige (símbolos, ISIN), se actualiza en el móvil sin tocar cantidades ni operaciones.
  const DEFAULTS_VERSION = 7; // 6: West Pharmaceutical · 7: FTSE All-World
  if (load('defaultsVersion', 1) < DEFAULTS_VERSION) {
    assets.forEach(a => {
      const def = window.DEFAULT_ASSETS.find(d => d.id === a.id);
      if (def) { ['yahoo', 'alt', 'note', 'isin', 'name', 'resolveIsin'].forEach(k => { if (def[k] !== undefined) a[k] = def[k]; else if (k !== 'name') delete a[k]; }); delete a.resolved; delete a.resolveAt; }
    });
    // Activos nuevos de la lista inicial que aún no estén en el móvil.
    window.DEFAULT_ASSETS.forEach((d, i) => { if (!assets.some(a => a.id === d.id)) assets.splice(Math.min(i, assets.length), 0, Object.assign({ qty: 0, cost: 0 }, d)); });
    save('defaultsVersion', DEFAULTS_VERSION);
    save('assets', assets);
  }
  let settings = Object.assign({ dataRepo: 'gloriaruano5/broker-app', branch: 'main' }, load('settings', {}));
  // Vendidos del todo (confirmado por Gloria): se retiran una sola vez, con sus órdenes, avisos de precio y planes. Si se vuelven a comprar, se añaden como cualquier otro.
  ['dxyz', 'vst', 'spcx'].filter(id => !(settings.retired || []).includes(id)).forEach(id => {
    const old = assets.filter(x => x.id === id), syms = [{ dxyz: 'DXYZ', vst: 'VST', spcx: 'SPCX' }[id]].concat(old.map(x => x.yahoo));
    old.filter(x => x.qty > 0 || (x.ops && x.ops.length)).forEach(x => { const L = settings.soldNoOps || (settings.soldNoOps = []); if (!L.some(y => y.name === x.name)) L.push({ id, name: x.name, date: null }); });
    if (old.length) { assets = assets.filter(x => x.id !== id); save('assets', assets); }
    ['orders', 'priceAlerts'].forEach(k => { if (settings[k]) settings[k] = settings[k].filter(o => !syms.includes(o.sym)); });
    if (settings.plans) settings.plans = settings.plans.filter(o => o.id !== id);
    settings.retired = (settings.retired || []).concat(id); save('settings', settings);
  });
  const THEMES_BG = [['', 'Azul noche', '#0b1220'], ['negro', 'Negro', '#000000'], ['turquesa', 'Turquesa', '#0b3a42'], ['morado', 'Morado', '#251847'], ['verde', 'Verde', '#112c21'], ['claro', 'Claro', '#eef2f7'], ['rosa', 'Rosa', '#fdeef2'], ['menta', 'Menta', '#e8f7f0'], ['celeste', 'Celeste', '#e7f3fc'], ['lavanda', 'Lavanda', '#f1edfb'], ['crema', 'Crema', '#fbf5e9']];
  function applyTheme() { if (settings.theme) document.documentElement.dataset.theme = settings.theme; else delete document.documentElement.dataset.theme; }
  applyTheme();
  const persist = () => { save('assets', assets); syncNotif(); };

  // ---------- Red ----------
  let reqId = 0; const pending = {};
  window.__nativeResolve = (id, status, body) => { const p = pending[id]; if (p) { delete pending[id]; p({ status, text: body }); } };
  function http(url, headers) {
    if (window.NativeHttp) {
      return new Promise(res => {
        const id = 'r' + (++reqId); pending[id] = res; window.NativeHttp.request(id, url, JSON.stringify(headers || {}));
        // Red de seguridad: si el móvil nunca contesta (respuesta perdida), no se queda esperando para siempre.
        setTimeout(() => { if (pending[id]) { delete pending[id]; res({ status: 0, text: 'ERROR: sin respuesta' }); } }, 90000);
      });
    }
    return fetch(url, { headers: headers || {} }).then(async r => ({ status: r.status, text: await r.text() }))
      .catch(e => ({ status: 0, text: 'ERROR: ' + e.message }));
  }
  const mem = {};
  async function cached(key, ttlMin, fn) {
    const now = Date.now();
    if (mem[key] && now - mem[key].at < ttlMin * 60000) return mem[key].v;
    const stored = load('c:' + key, null);
    if (stored && now - stored.at < ttlMin * 60000) { mem[key] = stored; return stored.v; }
    try {
      const v = await fn();
      mem[key] = { at: now, v };
      if (JSON.stringify(v).length < 400000) save('c:' + key, mem[key]);
      return v;
    } catch (e) {
      if (stored) return stored.v; // sin conexión: se usan los últimos datos guardados
      throw e;
    }
  }
  function clearCache() {
    Object.keys(mem).forEach(k => delete mem[k]);
    Object.keys(localStorage).filter(k => k.startsWith('c:')).forEach(k => localStorage.removeItem(k));
  }

  // ---------- Fuentes de datos ----------
  async function yahoo(sym, range, interval) {
    return cached(`y4:${sym}:${range}:${interval}`, range === 'max' ? 720 : /m$/.test(interval) ? 5 : 20, async () => {
      let last;
      for (const host of ['query1', 'query2']) {
        const r = await http(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=${range}&interval=${interval}&includePrePost=false&events=div%2Csplits`);
        last = r;
        if (r.status !== 200) continue;
        const j = JSON.parse(r.text);
        const res = j.chart && j.chart.result && j.chart.result[0];
        if (!res) continue;
        const q = res.indicators.quote[0] || {};
        const t = [], c = [], o = [], h = [], l = [], v = [];
        (res.timestamp || []).forEach((ts, i) => {
          const x = q.close && q.close[i]; if (x == null || !isFinite(x)) return;
          const op = q.open && q.open[i], hi = q.high && q.high[i], lo = q.low && q.low[i], vo = q.volume && q.volume[i];
          t.push(ts); c.push(x);
          o.push(op > 0 && isFinite(op) ? op : x); h.push(hi > 0 && isFinite(hi) ? Math.max(hi, x) : x); // Yahoo a veces da 0 en la vela en curso
          l.push(lo > 0 && isFinite(lo) ? Math.min(lo, x) : x); v.push(vo != null && isFinite(vo) ? vo : 0);
        });
        const meta = res.meta || {};
        // Cierre anterior: el último cierre de un día anterior al de la cotización actual.
        // (chartPreviousClose es el cierre antes del inicio del rango, no el de ayer.)
        let prev = null, prevT = null;
        if (interval === '1d' && t.length >= 2) {
          const day = ts => new Date(ts * 1000).toISOString().slice(0, 10);
          const cur = day(meta.regularMarketTime || t[t.length - 1]);
          for (let i = t.length - 1; i >= 0; i--) if (day(t[i]) < cur) { prev = c[i]; prevT = t[i]; break; }
        }
        const div = Object.values((res.events && res.events.dividends) || {}).map(x => ({ t: x.date, amount: x.amount })).sort((a, b) => a.t - b.t);
        const splits = Object.values((res.events && res.events.splits) || {}).map(x => ({ t: x.date, r: x.numerator / x.denominator })).filter(x => x.r > 0 && isFinite(x.r)).sort((a, b) => a.t - b.t);
        return { t, c, o, h, l, v, div, splits, meta: { price: meta.regularMarketPrice, time: meta.regularMarketTime || t[t.length - 1], prev, prevT, currency: meta.currency, name: meta.longName || meta.shortName, exchange: meta.fullExchangeName } };
      }
      throw new Error('Yahoo no responde (' + (last ? last.status : '?') + ')');
    });
  }
  async function daily(a) {
    if (a.resolveIsin && a.isin && !a.resolved) await resolveListing(a).catch(() => {});
    let d = null, err = null;
    try { d = await yahoo(a.yahoo, '2y', '1d'); } catch (e) { err = e; }
    // Si la cotización elegida falla o casi no tiene historial, se prueba otra bolsa del mismo ISIN (como mucho cada 12 h).
    if ((!d || d.c.length < 100) && (a.isin || a.alt) && !(a.resolveAt > Date.now() - 12 * 3600e3)) {
      const was = a.yahoo; await resolveListing(a).catch(() => {});
      if (a.yahoo !== was) { try { d = await yahoo(a.yahoo, '2y', '1d'); err = null; } catch (e) { err = e; } }
    }
    if (!d) throw err || new Error('sin datos');
    return d;
  }
  /** Busca la cotización del mismo ISIN con historial suficiente: primero en euros (Xetra y otras bolsas alemanas), luego el resto. */
  async function resolveListing(a) {
    a.resolveAt = Date.now();
    let found = [];
    if (a.isin) try {
      const r = await http(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(a.isin)}&quotesCount=15&newsCount=0`);
      found = (JSON.parse(r.text).quotes || []).map(q => q.symbol).filter(Boolean);
    } catch (e) {}
    const rank = s => s.endsWith('.DE') ? 0 : /\.(F|MU|SG|DU|BE|HM)$/.test(s) ? 1 : /\.(MI|AS|PA)$/.test(s) ? 2 : 3;
    const cands = [...new Set([...(a.alt || []), ...found.sort((x, y) => rank(x) - rank(y)), a.yahoo])].slice(0, 8);
    for (const sym of cands) {
      try {
        const d = await yahoo(sym, '2y', '1d');
        if (d.c.length >= 200 && Date.now() / 1000 - d.t[d.t.length - 1] < 7 * 86400) { a.yahoo = sym; a.resolved = true; persist(); return sym; }
      } catch (e) {}
    }
    persist();
    return null;
  }

  async function fxToEur(ccy) {
    if (!ccy || ccy === 'EUR') return 1;
    let div = 1, base = ccy;
    if (ccy === 'GBp' || ccy === 'GBX') { div = 100; base = 'GBP'; }
    if (ccy === 'ZAc' || ccy === 'ILA') { div = 100; base = ccy === 'ZAc' ? 'ZAR' : 'ILS'; }
    const d = await yahoo(`EUR${base}=X`, '5d', '1d');
    return 1 / (d.meta.price || d.c[d.c.length - 1]) / div;
  }

  // ---------- Precio de Trade Republic: LS Exchange (ls-tc.de), en euros ----------
  /** Las horas de LS Exchange vienen en hora de Berlín como si fueran UTC: se pasan a la hora real. */
  function berlinMs(ms) { const l = Date.parse(new Date(ms).toLocaleString('sv-SE', { timeZone: 'Europe/Berlin' }).replace(' ', 'T') + 'Z'); return ms - (l - ms); }
  const isinOf = a => a.isin || KNOWN_ISIN[a.id] || null;
  async function lsData(a, series) {
    const isin = isinOf(a); if (!isin || isCrypto(a)) return null;
    const id = await cached('lsid:' + isin, 43200, async () => {
      const r = await http(`https://www.ls-tc.de/_rpc/json/.lstc/instrument/search/main?q=${isin}&localeId=2`);
      if (r.status !== 200) throw new Error('LS ' + r.status);
      const x = (JSON.parse(r.text) || []).find(y => y.isin === isin); if (!x) throw new Error('LS sin ' + isin);
      return x.instrumentId || x.id;
    });
    const r = await http(`https://www.ls-tc.de/_rpc/json/instrument/chart/dataForInstrument?container=chart1&instrumentId=${id}&marketId=1&quotetype=mid&series=${series}&localeId=2`);
    if (r.status !== 200) throw new Error('LS ' + r.status);
    const j = JSON.parse(r.text); if (j.info && j.info.isin && j.info.isin !== isin) throw new Error('LS: otro valor');
    return { id, j };
  }
  /** Último precio en LS Exchange: { id, px €, t (s), prev (cierre del día anterior) }, o null si no cotiza allí. */
  async function lsQuote(a) {
    if (!isinOf(a) || isCrypto(a)) return null;
    return cached('ls:' + isinOf(a), 3, async () => {
      const { id, j } = await lsData(a, 'intraday');
      const L = (((j.series || {}).intraday || {}).data || []).filter(p => p[1] > 0), last = L[L.length - 1]; if (!last) throw new Error('LS sin precio');
      const pl = ((j.info || {}).plotlines || []).find(x => x.id === 'previousDay');
      return { id, px: last[1], t: Math.round(berlinMs(last[0]) / 1000), prev: pl && pl.value > 0 ? pl.value : null };
    }).catch(() => null);
  }
  /** Número del valor en LS Exchange si ya se conoce (lo usan los avisos del móvil). */
  const lsIdOf = a => { const i = a && !isCrypto(a) && isinOf(a), c = i && load('c:lsid:' + i, null); return c && c.v ? String(c.v) : ''; };
  /** Cierre en LS Exchange de un día concreto (para apuntar las compras de los planes al precio de Trade Republic). */
  async function lsClose(a, iso) {
    const h = await cached('lsh:' + isinOf(a), 360, async () => { const { j } = await lsData(a, 'history'); return (((j.series || {}).history || {}).data || []).slice(-90); }).catch(() => null);
    const p = h && h.filter(x => new Date(x[0]).toISOString().slice(0, 10) === iso).pop(); return p && p[1] > 0 ? p[1] : null;
  }
  /**
   * Precio en euros que usa toda la app. Es el de LS Exchange (el que enseña Trade Republic) salvo que su bolsa de origen
   * tenga uno más reciente, como cuando LS está cerrada y Wall Street abierta. Devuelve también la hora y la bolsa de cada uno.
   */
  const LS_LAG = 20 * 60;
  async function euroQuote(a, d) {
    const price = d.meta.price || d.c[d.c.length - 1], t = d.meta.time || d.t[d.t.length - 1];
    let [fx, ls] = await Promise.all([fxToEur(d.meta.currency).catch(() => null), lsQuote(a)]), noFx = false;
    // Sin cambio de moneda ahora: si hay precio en euros de LS Exchange, vale ese; el cambio se toma del último guardado.
    if (!(fx > 0)) { if (!ls) throw new Error('sin cambio de moneda'); noFx = true; fx = load('lastFx', {})[a.id] || ls.px / price; }
    const home = { px: price * fx, t, name: d.meta.exchange || 'su bolsa' };
    const useLs = !!(ls && (noFx || ls.t >= t - LS_LAG));
    let ch = null;
    if (useLs) ch = ls.prev ? ls.px / ls.prev - 1 : null;
    else if (d.meta.prev) { const f0 = await fxAt(d.meta.currency, d.meta.prevT).catch(() => null); ch = f0 ? home.px / (d.meta.prev * f0) - 1 : price / d.meta.prev - 1; }
    return { px: useLs ? ls.px : home.px, t: useLs ? ls.t : t, src: useLs ? 'LS Exchange' : home.name, useLs, ls, home, fx, ch };
  }
  /** Cambio a euros en una fecha pasada (cierre diario; semanal si es de hace más de 2 años). */
  async function fxSeries(ccy, range, interval) {
    if (!ccy || ccy === 'EUR') return { at: () => 1 };
    let div = 1, base = ccy;
    if (ccy === 'GBp' || ccy === 'GBX') { div = 100; base = 'GBP'; }
    if (ccy === 'ZAc' || ccy === 'ILA') { div = 100; base = ccy === 'ZAc' ? 'ZAR' : 'ILS'; }
    const s = await yahoo(`EUR${base}=X`, range, interval);
    if (!s.t.length) throw new Error('sin cambio');
    return { from: s.t[0], at: ts => { let lo = 0, hi = s.t.length - 1, r = 0; while (lo <= hi) { const m = (lo + hi) >> 1; if (s.t[m] <= ts) { r = m; lo = m + 1; } else hi = m - 1; } return 1 / s.c[r] / div; } };
  }
  async function fxAt(ccy, ts) { const old = ts < Date.now() / 1000 - 700 * 86400; return (await fxSeries(ccy, old ? 'max' : '2y', old ? '1wk' : '1d')).at(ts); }
  /** Serie de precios pasada a euros con el cambio de cada fecha (como la enseña Trade Republic). */
  async function eurSeries(d, range = '2y', interval = '1d') {
    if (!d.meta || !d.meta.currency || d.meta.currency === 'EUR') return d;
    const f = await fxSeries(d.meta.currency, range, interval), k = d.t.map(f.at), mul = x => x && x.map((v, i) => v == null ? v : v * k[i]);
    return Object.assign({}, d, { c: mul(d.c), o: mul(d.o), h: mul(d.h), l: mul(d.l), fxFrom: f.from, meta: Object.assign({}, d.meta, { currency: 'EUR', orig: d.meta.currency }) });
  }
  /** Variación en euros desde hace `days` días hasta el precio actual en euros. */
  function chgFrom(s, days, pxEur) {
    const target = Date.now() / 1000 - days * 86400;
    for (let i = s.t.length - 1; i >= 0; i--) if (s.t[i] <= target) return pxEur / s.c[i] - 1;
    return null;
  }
  const hhmm = ts => { const d = new Date(ts * 1000), now = new Date(), h = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === now.toDateString() ? h : d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }) + ', ' + h; };
  const isToday = ts => new Date(ts * 1000).toDateString() === new Date().toDateString();
  const dayWord = ts => isToday(ts) ? 'hoy' : 'el ' + new Date(ts * 1000).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });

  function parseRss(xml) {
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    return [...doc.querySelectorAll('item')].map(it => ({
      title: (it.querySelector('title') || {}).textContent || '',
      link: (it.querySelector('link') || {}).textContent || '',
      date: new Date((it.querySelector('pubDate') || {}).textContent || 0).getTime(),
      source: (it.querySelector('source') || {}).textContent || ''
    })).map(n => { if (n.source && n.title.endsWith(' - ' + n.source)) n.title = n.title.slice(0, -(n.source.length + 3)); return n; });
  }
  async function news(query, opts = {}) {
    const days = opts.days || 14;
    return cached(`n:${query}:${days}`, 30, async () => {
      const q = encodeURIComponent(query + ` when:${days}d`);
      const urls = [`https://news.google.com/rss/search?q=${q}&hl=es&gl=ES&ceid=ES:es`];
      if (!opts.esOnly) urls.push(`https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`);
      const all = [];
      for (const u of urls) { const r = await http(u); if (r.status === 200) all.push(...parseRss(r.text)); }
      const seen = new Set();
      return all.filter(n => { const k = n.title.toLowerCase().slice(0, 60); if (seen.has(k)) return false; seen.add(k); return true; })
        .sort((a, b) => b.date - a.date).slice(0, 40);
    });
  }
  async function fearGreedStocks() {
    return cached('fg:stocks', 60, async () => {
      const r = await http('https://production.dataviz.cnn.io/index/fearandgreed/graphdata', { Referer: 'https://edition.cnn.com/', Origin: 'https://edition.cnn.com' });
      if (r.status !== 200) throw new Error('CNN ' + r.status);
      const j = JSON.parse(r.text).fear_and_greed;
      return { score: j.score, rating: j.rating, prevWeek: j.previous_1_week, prevMonth: j.previous_1_month };
    });
  }
  async function fearGreedCrypto() {
    return cached('fg:crypto', 60, async () => {
      const r = await http('https://api.alternative.me/fng/?limit=31');
      const d = JSON.parse(r.text).data;
      return { score: +d[0].value, rating: d[0].value_classification, prevWeek: +d[7].value, prevMonth: +d[30].value };
    });
  }
  async function secData() {
    return cached('sec:' + settings.dataRepo, 180, async () => {
      const r = await http(`https://raw.githubusercontent.com/${settings.dataRepo}/${settings.branch}/data/sec.json`);
      if (r.status !== 200) throw new Error('Datos oficiales no disponibles (' + r.status + ')');
      return JSON.parse(r.text);
    });
  }
  async function analysisNotes() {
    return cached('notes:' + settings.dataRepo, 180, async () => {
      const r = await http(`https://raw.githubusercontent.com/${settings.dataRepo}/${settings.branch}/data/analisis.json`);
      if (r.status !== 200) return null;
      return JSON.parse(r.text);
    }).catch(() => null);
  }
  // Prueba histórica: resultados calculados cada semana en GitHub con datos reales; si falta el activo, se calcula aquí.
  async function backtestData() {
    return cached('bt:' + settings.dataRepo, 360, async () => {
      const r = await http(`https://raw.githubusercontent.com/${settings.dataRepo}/${settings.branch}/data/backtest.json`);
      if (r.status !== 200) return null;
      return JSON.parse(r.text);
    }).catch(() => null);
  }
  async function assetBacktest(a) {
    const all = await backtestData();
    if (all && all.assets && all.assets[a.id]) return { ...all.assets[a.id], updated: all.updated };
    const key = 'btl:' + a.id + ':' + a.yahoo, old = load(key, null);
    if (old && Date.now() - old.at < 7 * 86400e3) return old.v;
    const h = await yahoo(a.yahoo, 'max', '1d').catch(() => null);
    const bt = h && h.c.length >= 400 ? A.backtest(h) : null;
    if (bt) { bt.src = 'calculado en el móvil'; save(key, { at: Date.now(), v: bt }); }
    return bt;
  }

  // Datos de Yahoo que necesitan "crumb" (PER, fechas de resultados, dividendos). Si fallan, se usa lo de la SEC.
  let crumbP = null;
  function yahooCrumb() {
    if (!crumbP) crumbP = (async () => {
      await http('https://fc.yahoo.com/');
      const r = await http('https://query2.finance.yahoo.com/v1/test/getcrumb');
      if (r.status !== 200 || !r.text || r.text.length > 40 || r.text.includes('<')) throw new Error('sin crumb');
      return r.text.trim();
    })().catch(e => { crumbP = null; throw e; });
    return crumbP;
  }
  async function yahooSummary(sym) {
    return cached('ys:' + sym, 360, async () => {
      const crumb = await yahooCrumb();
      const r = await http(`https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(sym)}?modules=summaryDetail,defaultKeyStatistics,financialData,calendarEvents,assetProfile&crumb=${encodeURIComponent(crumb)}`);
      if (r.status !== 200) throw new Error('Yahoo resumen ' + r.status);
      const q = JSON.parse(r.text).quoteSummary.result[0];
      const raw = x => x && typeof x === 'object' ? x.raw : x;
      const sd = q.summaryDetail || {}, ks = q.defaultKeyStatistics || {}, fd = q.financialData || {}, ce = q.calendarEvents || {}, ap = q.assetProfile || {};
      const ed = ce.earnings && ce.earnings.earningsDate ? ce.earnings.earningsDate.map(raw).filter(Boolean) : [];
      return { pe: raw(sd.trailingPE), fpe: raw(sd.forwardPE) || raw(ks.forwardPE), revenueGrowth: raw(fd.revenueGrowth), earningsGrowth: raw(fd.earningsGrowth),
        divYield: raw(sd.dividendYield) || raw(sd.yield), exDiv: raw(ce.exDividendDate) || raw(sd.exDividendDate), divDate: raw(ce.dividendDate),
        earnings: ed, sector: ap.sector, country: ap.country, targetPrice: raw(fd.targetMeanPrice), targetLow: raw(fd.targetLowPrice), targetHigh: raw(fd.targetHighPrice), analysts: raw(fd.numberOfAnalystOpinions), recommendation: fd.recommendationKey };
    });
  }
  // Eventos que pueden mover mucho el precio (se actualizan desde el repositorio sin instalar otra versión).
  async function keyEvents() {
    const remote = await cached('events:' + settings.dataRepo, 360, async () => {
      const r = await http(`https://raw.githubusercontent.com/${settings.dataRepo}/${settings.branch}/data/eventos.json`);
      if (r.status !== 200) throw new Error('sin eventos');
      return JSON.parse(r.text).events;
    }).catch(() => null);
    return remote || (window.MACRO_EVENTS || []).map(([date, title]) => ({ date, title, type: 'banco', impact: title.startsWith('Fed') ? 'alto' : 'medio', themes: ['todos'] }));
  }
  const EVENT_TIPS = {
    banco: 'Suele mover bolsa, oro, dólar y cripto ese día y el siguiente. A largo plazo no hace falta vender antes; si pensabas comprar, esperar a conocer la decisión evita comprar justo antes de un salto.',
    resultados: 'El precio puede moverse un 5-15% en un día tras los resultados. Si esta posición pesa mucho o acumula mucha ganancia, puedes reducir algo antes; si quieres comprar, suele ser más prudente esperar a ver los resultados.',
    elecciones: 'Las semanas previas suele haber más volatilidad. Históricamente el mercado se calma cuando se conoce el resultado; evita decisiones bruscas justo antes.',
    politica: 'Puede traer anuncios de estímulos o restricciones que muevan mucho a los activos afectados. Vigila las noticias de esos días.',
    vencimientos: 'Día de mucho volumen y movimientos raros que suelen corregirse en días siguientes. No conviene operar ese día por impulso.'
  };
  const eventAffects = (e, a) => (e.themes || []).includes('todos') || (e.themes || []).some(t => (a.themes || []).includes(t));
  const isCrypto = a => a.type === 'Cripto';
  const perYear = sym => /-(USD|EUR)$/.test(sym || '') ? 365 : 252; // las criptos cotizan todos los días
  const metaOf = a => Object.assign({ sector: a.type, country: 'Otro', fx: '' }, (window.ASSET_META || {})[a.id], a.meta || {});

  /** ¿Se sabe de verdad el precio de compra en la moneda del activo? Si solo se conoce en euros (Trade Republic), no: separar el efecto de la moneda sería inventarlo. */
  const costIsReal = a => (a.ops && a.ops.length) ? a.ops.every(o => !o.tr && !o.plan && !(o.initial && a.avgEur)) : !a.avgEur && !a.seeded && a.cost > 0;
  /** Precio, valor en euros y resultado de cada activo (se reutiliza en Cartera, Riesgo y Renta). */
  async function snapshot(a) {
    const d = await daily(a);
    const price = d.meta.price || d.c[d.c.length - 1];
    const q = await euroQuote(a, d), fx = q.fx, pxEur = q.px;
    // Posición precargada desde el valor en euros y el % desde la compra que muestra el bróker.
    if (a.seed && !(a.ops && a.ops.length) && !(a.qty > 0) && price > 0 && fx > 0) {
      a.qty = a.seed.valueEur / pxEur;
      a.cost = pxEur / fx / (1 + a.seed.pct);
      a.costEur = a.seed.valueEur / (1 + a.seed.pct);
      a.seeded = a.seed.date || true;
      delete a.seed;
      persist();
    }
    if (a.avgEur && !(a.cost > 0) && !(a.ops && a.ops.length) && fx > 0) { a.cost = a.avgEur / fx; persist(); }
    const pos = window.Portfolio.position(a);
    const value = pos.qty * pxEur;
    const r = { a, d, q, pxEur, price, ccy: d.meta.currency, fx, pos, value };
    if (pos.qty > 0 && (pos.avg > 0 || pos.costEur)) {
      r.localRet = pos.avg > 0 ? price / pos.avg - 1 : null;
      if (pos.costEur) {
        r.plEur = value - pos.costEur;
        r.eurRet = value / pos.costEur - 1;
        if (costIsReal(a)) r.fxEffect = r.eurRet - r.localRet; // parte de la ganancia o pérdida que viene del cambio de moneda
      } else {
        r.plEur = value - pos.qty * pos.avg * fx;
        r.eurRet = r.localRet;
      }
    }
    return r;
  }

  // ---------- Utilidades de formato ----------
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function num(v, d) {
    if (v == null || !isFinite(v)) return '–';
    if (d == null) d = Math.abs(v) >= 1000 ? 0 : Math.abs(v) >= 1 ? 2 : 4;
    return v.toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  const eur = v => num(v, 0) + ' €';
  const pctS = v => v == null || !isFinite(v) ? '–' : (v >= 0 ? '+' : '') + num(v * 100, 1) + '%';
  const cls = v => v == null ? '' : v >= 0 ? 'up' : 'down';
  function ago(ms) {
    const m = Math.round((Date.now() - ms) / 60000);
    if (m < 60) return `hace ${m} min`;
    if (m < 1440) return `hace ${Math.round(m / 60)} h`;
    return `hace ${Math.round(m / 1440)} d`;
  }
  function big(v) {
    if (v == null) return '–';
    const a = Math.abs(v);
    if (a >= 1e9) return num(v / 1e9, 2) + ' mil M';
    if (a >= 1e6) return num(v / 1e6, 1) + ' M';
    return num(v, 0);
  }
  const dateS = ts => new Date(ts * 1000).toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' });

  // ---------- Navegación ----------
  const stack = [];
  let current = { name: 'cartera' };
  function go(name, arg, push = true) {
    if (push) stack.push(current);
    current = { name, arg };
    render();
  }
  window.appBack = () => { if (!stack.length) return false; current = stack.pop(); render(); return true; };
  $('#backBtn').onclick = () => window.appBack();
  $('#refreshBtn').onclick = () => { clearCache(); render(); };
  document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => { stack.length = 0; current = { name: b.dataset.tab }; render(); });
  function render() {
    $('#backBtn').classList.toggle('hidden', !stack.length);
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === (['detalle', 'editar', 'renta', 'diario', 'oportunidades', 'planes'].includes(current.name) ? 'x' : current.name)));
    window.scrollTo(0, 0);
    ({ cartera: renderPortfolio, detalle: renderDetail, mercado: renderMarket, ajustes: renderSettings, editar: renderEdit, riesgo: renderRisk, agenda: renderAgenda, renta: renderTax, diario: renderJournal, oportunidades: renderOpps, planes: renderPlansView })[current.name](current.arg);
  }

  // ---------- Importar compras desde Trade Republic (CSV de «Exportar transacciones») ----------
  // ISIN conocidos de activos que no lo llevan en la lista (para reconocerlos en el archivo).
  const KNOWN_ISIN = { nvda: 'US67066G1040', vst: 'US92840M1027', mp: 'US5533681012', rddt: 'US75734B1008', tsm: 'US8740391003', poet: 'CA73044W3021',
    pdd: 'US7223041028', q: 'US74743L1008', googl: 'US02079K3059', mitsu: 'JP3898400001', nucera: 'DE000NCA0001' };
  function csvRows(text) {
    const first = text.split(/\r?\n/)[0] || '';
    const delim = [',', ';', '\t'].map(d => [d, first.split(d).length]).sort((x, y) => y[1] - x[1])[0][0];
    const rows = []; let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
      else if (ch === '"') q = true;
      else if (ch === delim) { row.push(cur); cur = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); if (row.some(x => x.trim())) rows.push(row); row = []; cur = ''; }
      else cur += ch;
    }
    row.push(cur); if (row.some(x => x.trim())) rows.push(row);
    return rows;
  }
  function numAny(s) {
    s = String(s || '').replace(/[^\d,.\-]/g, ''); if (!s) return null;
    const c = s.lastIndexOf(','), d = s.lastIndexOf('.');
    if (c > -1 && d > -1) s = c > d ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else if (c > -1) s = s.replace(',', '.');
    const v = parseFloat(s); return isFinite(v) ? v : null;
  }
  function dateAny(s) {
    s = String(s || '').trim(); let m;
    if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
    if ((m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/))) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return null;
  }
  /** Lee el archivo y devuelve las compras y ventas por activo, y lo que no se ha podido reconocer. */
  function parseTR(text) {
    const rows = csvRows(text.replace(/^﻿/, '')); if (rows.length < 2) return { error: 'El archivo está vacío o no tiene el formato esperado.' };
    const H = rows[0].map(h => h.trim().toLowerCase());
    const col = (re, not) => H.findIndex(h => re.test(h) && !(not && not.test(h)));
    const cDate = (i => i >= 0 ? i : col(/date|datum|fecha|time/))(H.findIndex(h => /^(date|datum|fecha)$/.test(h)));
    const cTypes = H.map((h, i) => /type|typ|tipo|categ|kind|art$|event|subtype/.test(h) ? i : -1).filter(i => i >= 0);
    const cIsin = col(/isin/), cName = (i => i >= 0 ? i : col(/name|asset|instrument|wertpapier|title|titel|descri|beschreib/, /class|type|account|categ/))(col(/^(name|nombre|wertpapier|instrument|titel|title|asset)$/)), cSh = col(/shares|quantity|qty|anzahl|stück|stueck|cantidad|acciones|units|títulos/);
    const cAmt = col(/^(amount|betrag|importe|total|value|wert)$/) >= 0 ? col(/^(amount|betrag|importe|total|value|wert)$/) : col(/amount|betrag|importe|total/, /original|fee|tax|gebühr|steuer/);
    const cPx = col(/price|kurs|precio/), cFee = col(/fee|gebühr|gebuehr|comisi/), cTax = col(/tax|steuer|impuesto/);
    if (cDate < 0 || (cSh < 0 && cAmt < 0)) return { error: 'No encuentro las columnas de fecha, cantidad o importe. Mándame el archivo y lo adapto.', headers: H };
    const ISIN_RE = /\b[A-Z]{2}[A-Z0-9]{9}\d\b/;
    const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ');
    const byName = nm => { const n = ' ' + norm(nm) + ' '; let best = null, bs = 0;
      assets.forEach(a => { const w = norm(a.name.replace(/\(.*?\)/g, '')).split(' ').filter(x => x.length > 2 && !['usd', 'acc', 'dist', 'core', 'msci'].includes(x));
        const sc = w.filter(x => n.includes(' ' + x)).length / (w.length || 1); if (sc > bs) { bs = sc; best = a; } });
      return bs >= 0.99 ? best : null; };
    const by = {}, unknown = {}; let skipped = 0, lastDate = '';
    rows.slice(1).forEach(r => {
      const t = cTypes.map(i => r[i] || '').join(' ').toLowerCase();
      let sell = /sell|verkauf|venta/.test(t), buy = !sell && /buy|kauf|compra|savings|sparplan|plan|purchase|round.?up|saveback|order/.test(t);
      // Si el tipo solo dice «operación», se mira el signo: dinero que sale = compra, dinero que entra = venta.
      if (!buy && !sell && /trade|execut|ausf|ejecu|operaci/.test(t)) { const sa = cAmt >= 0 ? numAny(r[cAmt]) : null, ss = cSh >= 0 ? numAny(r[cSh]) : null; sell = (sa != null && sa > 0) || (ss != null && ss < 0); buy = !sell; }
      if (!buy && !sell) { skipped++; return; }
      const date = dateAny(r[cDate]); if (!date) { skipped++; return; }
      const isin = (cIsin >= 0 && (r[cIsin] || '').trim()) || (r.join(' ').match(ISIN_RE) || [])[0] || null;
      const nm = cName >= 0 ? r[cName] : '';
      let a = isin ? assets.find(x => isinOf(x) === isin) : null; if (!a) a = byName(nm);
      let qty = cSh >= 0 ? Math.abs(numAny(r[cSh]) || 0) : 0, amt = cAmt >= 0 ? Math.abs(numAny(r[cAmt]) || 0) : 0;
      const px = cPx >= 0 ? Math.abs(numAny(r[cPx]) || 0) : 0, fee = cFee >= 0 ? Math.abs(numAny(r[cFee]) || 0) : 0, tax = cTax >= 0 ? Math.abs(numAny(r[cTax]) || 0) : 0;
      if (!qty && amt && px) qty = amt / px; if (!amt && qty && px) amt = qty * px;
      if (!(qty > 0) || !(amt > 0)) { skipped++; return; }
      if (!a) { const k = isin || nm || '?'; unknown[k] = (unknown[k] || 0) + 1; return; }
      // En una compra lo pagado incluye la comisión; en una venta se resta (y los impuestos retenidos).
      const eurV = sell ? Math.max(0, amt - fee - tax) : amt + fee;
      (by[a.id] = by[a.id] || []).push({ type: sell ? 'venta' : 'compra', date, qty, eur: Math.round(eurV * 100) / 100 });
      if (date > lastDate) lastDate = date;
    });
    return { by, unknown, skipped, lastDate, headers: H };
  }
  function trPreviewHtml(res) {
    if (res.error) return `<div class="small warn">${esc(res.error)}${res.headers ? `<div class="muted">Columnas: ${esc(res.headers.join(', '))}</div>` : ''}</div>`;
    const ids = Object.keys(res.by);
    if (!ids.length) return `<div class="small warn">No he encontrado compras ni ventas de tus activos en el archivo.${Object.keys(res.unknown).length ? ` Hay operaciones de: ${esc(Object.keys(res.unknown).slice(0, 8).join(', '))}.` : ''}</div>`;
    const P = window.Portfolio;
    return `<div class="small"><b>Esto es lo que he encontrado:</b></div>
      ${ids.map(id => { const a = assets.find(x => x.id === id), L = res.by[id], q = L.reduce((x, o) => x + (o.type === 'compra' ? o.qty : -o.qty), 0), now = (() => { try { return P.position(a).qty; } catch (e) { return 0; } })();
        const ok = Math.abs(q - now) <= Math.max(1e-6, now * 0.005);
        return `<div class="reason small"><b>${esc(a.name)}</b>: ${L.filter(o => o.type === 'compra').length} compras${L.some(o => o.type === 'venta') ? ` y ${L.filter(o => o.type === 'venta').length} ventas` : ''}, desde el ${new Date(L.map(o => o.date).sort()[0] + 'T12:00').toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' })}. Acciones según el archivo: <b>${num(q, 6)}</b> · en la app: ${num(now, 6)} ${ok ? '<span class="up">✓</span>' : '<span class="warn">(no coinciden: puede que el archivo no tenga todo el historial)</span>'}</div>`; }).join('')}
      ${Object.keys(res.unknown).length ? `<div class="small muted">No reconocidos (no están en tu lista): ${esc(Object.keys(res.unknown).slice(0, 10).join(', '))}.</div>` : ''}
      <div class="small muted">${res.skipped} movimientos que no son compras ni ventas (ingresos, intereses, dividendos, tarjeta…) se han ignorado.</div>
      <div class="btns"><button class="btn" id="trApply">Usar estas compras</button></div>
      <div class="small muted">Sustituye las compras de esos activos por las del archivo, con su fecha y lo que pagaste en euros (comisión incluida). Los demás activos no se tocan. Si el archivo no tiene todo el historial de un activo, mejor no lo uses para ese.</div>`;
  }
  async function applyTR(res) {
    let n = 0;
    for (const [id, L] of Object.entries(res.by)) {
      const a = assets.find(x => x.id === id); if (!a) continue;
      const d = await daily(a).catch(() => null), fx = d ? await fxToEur(d.meta.currency).catch(() => 1) : 1;
      // Precio en la moneda del activo, aproximado con el cambio de hoy (lo exacto es lo pagado en euros).
      a.ops = L.map(o => ({ type: o.type, date: o.date, qty: o.qty, price: o.eur / o.qty / (fx || 1), eur: o.eur, tr: true }));
      delete a.seed; a.qty = 0; a.cost = 0; delete a.avgEur; delete a.costEur; a.seeded = 'Trade Republic ' + res.lastDate; n++;
    }
    // Las ejecuciones de los planes que ya vienen en el archivo no se vuelven a sumar.
    plans().forEach(p => { if (res.by[p.id] && p.since) { p.done = [...new Set([...(p.done || []), ...execDates(p, p.since, res.lastDate)])]; } });
    save('settings', settings); persist(); clearCache();
    toast(`Cargadas las compras de ${n} activo(s) desde Trade Republic`);
    stack.length = 0; current = { name: 'cartera' }; render();
  }
  function trCardHtml() {
    return `<div class="card" id="trCard"><h2>📥 Importar compras de Trade Republic</h2>
      <div class="small muted" style="margin-bottom:6px">En Trade Republic: Perfil › Extractos de cuenta › Exportar transacciones. Guarda el archivo CSV en el móvil y elígelo aquí. La app lee las compras y ventas (también las de los planes) con su fecha y lo que pagaste. Los PDF de cada orden no se pueden leer: usa el CSV.</div>
      <input type="file" id="trFile" accept=".csv,text/csv,text/plain">
      <div id="trOut" style="margin-top:6px"></div></div>`;
  }
  function bindTR() {
    const f = $('#trFile'); if (!f) return;
    f.onchange = () => { const file = f.files && f.files[0]; if (!file) return;
      const rd = new FileReader();
      rd.onload = () => { const res = parseTR(String(rd.result || '')); $('#trOut').innerHTML = trPreviewHtml(res); if ($('#trApply')) $('#trApply').onclick = () => applyTR(res); };
      rd.onerror = () => { $('#trOut').innerHTML = '<div class="small warn">No se ha podido leer el archivo.</div>'; };
      rd.readAsText(file, 'UTF-8'); };
  }

  // ---------- Comparación con el índice mundial ----------
  /** Valor de la cartera y dinero metido, un registro por día (en el móvil), para compararla con el FTSE All-World. */
  function logValue(v, inv, snaps) {
    if (!(v > 0) || !(inv > 0)) return;
    const d = isoDay(new Date()), L = load('valLog', []).filter(x => x.d !== d), r2 = x => Math.round(x * 100) / 100;
    const e = { d, v: r2(v), i: r2(inv), q: {} };
    (snaps || []).forEach(s => { if (s.value > 0) e.q[s.a.id] = [s.pos.qty, +s.pxEur.toPrecision(7)]; });
    // Rentabilidad del día con lo que ya tenías ayer, y dinero que ha entrado (+) o salido (-) por compras y ventas a precio de mercado.
    const p = L[L.length - 1];
    if (p && p.q) {
      const now = {}; (snaps || []).forEach(s => { now[s.a.id] = [s.pos.qty, s.pxEur]; });
      let a0 = 0, a1 = 0, f = 0;
      Object.entries(p.q).forEach(([id, [q, px]]) => { const n = now[id]; if (n) { a0 += q * px; a1 += q * n[1]; f += (n[0] - q) * n[1]; } else f -= q * px; });
      Object.entries(now).forEach(([id, [q, px]]) => { if (!p.q[id] && q > 0) f += q * px; });
      e.r = a0 > 0 ? a1 / a0 : 1; e.f = r2(f);
    }
    L.push(e); L.slice(0, -2).forEach(x => delete x.q); // solo hacen falta las cantidades del último día
    save('valLog', L.slice(-1500));
  }
  /** Rentabilidad de la cartera (sin contar el dinero nuevo) y del FTSE All-World en el mismo periodo, y cuánto tendrías si cada euro hubiera ido al índice el mismo día. */
  async function benchmark() {
    const all = load('valLog', []); let from = 0;
    // Los registros antiguos no guardaban a qué precio se vendió: si hubo una venta, la comparación empieza después de ella.
    for (let k = 1; k < all.length; k++) if (all[k].r == null && all[k].i - all[k - 1].i < -1) from = k;
    const L = all.slice(from); if (L.length < 2) return { first: L[0] && L[0].d };
    const d = await yahoo('VWCE.DE', '2y', '1d').catch(() => null); if (!d || !d.c.length) return null;
    const at = iso => { const t = Date.parse(iso + 'T23:59:59') / 1000; let px = null; for (let i = 0; i < d.t.length; i++) { if (d.t[i] <= t) px = d.c[i]; else break; } return px; };
    let tw = 1, units = L[0].v / (at(L[0].d) || d.c[0]);
    for (let k = 1; k < L.length; k++) { const a = L[k - 1], b = L[k], flow = b.r != null ? b.f : b.i - a.i; tw *= b.r != null ? b.r : (b.v - flow) / a.v; const p = at(b.d); if (p > 0) units += flow / p; }
    const idx0 = at(L[0].d), idx1 = d.meta.price || d.c[d.c.length - 1];
    return { first: L[0].d, mine: tw - 1, idx: idx0 ? idx1 / idx0 - 1 : null, idxVal: units * idx1, val: L[L.length - 1].v };
  }
  function benchHtml(b) {
    if (!b) return '';
    const since = b.first ? new Date(b.first + 'T12:00').toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }) : '';
    if (b.mine == null) return `<div class="small muted" style="margin-top:6px">📊 Comparación con el FTSE All-World: empieza ${since ? 'el ' + since : 'hoy'}. Desde mañana verás si tu cartera lo hace mejor o peor que el índice mundial.</div>`;
    const diff = b.val - b.idxVal;
    return `<div class="small" style="margin-top:6px">📊 <b>Frente al FTSE All-World</b> (desde el ${since}): tu cartera <b class="${cls(b.mine)}">${pctS(b.mine)}</b> · el índice <b class="${cls(b.idx)}">${pctS(b.idx)}</b>.
      <div class="muted">Con el mismo dinero en las mismas fechas, en el índice tendrías ${eur(b.idxVal)}; tienes ${eur(b.val)} (<span class="${cls(diff)}">${diff >= 0 ? '+' : ''}${eur(diff)}</span>). No cuenta el dinero que metes, solo cómo rinde.</div></div>`;
  }

  // ---------- Órdenes limitadas abiertas en Trade Republic ----------
  // Se guardan solo en el móvil. Precios en euros, como los muestra Trade Republic.
  const orders = () => settings.orders || (settings.orders = []);
  const ORD_NEAR = 0.03; // aviso cuando falta menos de un 3% para el límite
  async function orderPrice(o) {
    const d = await yahoo(o.sym, '2y', '1d'); const fx = await fxToEur(d.meta.currency);
    const px = d.meta.price || d.c[d.c.length - 1], a = assets.find(x => x.yahoo === o.sym), q = a ? await euroQuote(a, d).catch(() => null) : null;
    return { eur: q ? q.px : px * fx, fx };
  }
  /** Lo que falta para llegar al límite: en una compra, cuánto tiene que bajar; en una venta, cuánto tiene que subir. */
  const ordGap = (o, pxEur) => o.side === 'venta' ? o.lim / pxEur - 1 : 1 - o.lim / pxEur;
  function ordersCardHtml(px) {
    const L = orders(), opts = assets.map(a => `<option value="${esc(a.yahoo)}" data-nm="${esc(a.name)}">${esc(a.name)}</option>`).join('');
    const rows = L.map((o, i) => {
      const p = px[o.id], g = p ? ordGap(o, p.eur) : null, hit = g != null && g <= 0, near = g != null && g > 0 && g <= ORD_NEAR;
      const bar = g == null ? '' : `<div class="ord-bar"><div style="width:${Math.max(3, Math.min(100, (1 - Math.min(g, 0.3) / 0.3) * 100)).toFixed(0)}%" class="${hit ? 'hit' : near ? 'near' : ''}"></div></div>`;
      return `<div class="reason small" style="margin-bottom:6px"><div class="row"><b class="grow">${o.side === 'venta' ? '🔴 Venta' : '🟢 Compra'} · ${esc(o.name)}</b>${near ? '<span class="badge warn">cerca</span>' : hit ? '<span class="badge up">llegó</span>' : ''}<button class="icon" data-oed="${i}">✎</button><button class="icon" data-odel="${i}">✕</button></div>
        <div>Límite <b>${num(o.lim, 2)} €</b>${o.eur ? ` · ${eur(o.eur)}` : ''}${p ? ` · ahora ${num(p.eur, 2)} €` : ''}${o.check ? ' · <span class="warn">revisa el límite exacto</span>' : ''}</div>
        ${g == null ? '<div class="muted">Sin precio ahora.</div>' : hit ? `<div class="up">Ya ha llegado al límite: probablemente se ha ejecutado. Míralo en Trade Republic y, si es así, bórrala aquí${o.side === 'compra' ? ' y apunta la compra' : ''}.</div>` : `<div class="muted">Le falta ${o.side === 'venta' ? 'subir' : 'bajar'} un <b>${pctS(g).replace(/^[+-]/, '')}</b> para ejecutarse.</div>`}
        ${bar}</div>`;
    }).join('');
    return `<h2>📋 Tus órdenes en Trade Republic</h2>
      <div class="small muted" style="margin-bottom:6px">Te aviso en el móvil cuando a una le falte menos de un 3% para ejecutarse y cuando llegue al límite. La app no toca nada en Trade Republic: si cambias o cancelas una orden allí, cámbiala también aquí.</div>
      ${rows || '<div class="small muted">Aún no tienes ninguna apuntada.</div>'}
      <details id="ordForm" style="margin-top:6px"><summary style="color:var(--accent)">Añadir una orden</summary>
        <div class="row" style="gap:8px"><select id="oSide" style="width:auto"><option value="compra">Compra</option><option value="venta">Venta</option></select><select id="oA">${opts}<option value="">Otro (símbolo de Yahoo)…</option></select></div>
        <input id="oSym" placeholder="Símbolo de Yahoo, p. ej. GOOG o XDWH.DE" style="display:none">
        <input id="oNm" placeholder="Nombre (opcional)" style="display:none">
        <div class="row" style="gap:8px"><input id="oLim" type="number" inputmode="decimal" step="0.01" placeholder="Límite (€)"><input id="oEur" type="number" inputmode="decimal" step="1" placeholder="Importe (€)"></div>
        <div class="btns"><button class="btn" id="oSave">Guardar</button></div><input type="hidden" id="oIdx" value=""></details>`;
  }
  async function loadOrders() {
    const box = $('#ordCard'); if (!box) return;
    if (!orders().length) { box.innerHTML = ordersCardHtml({}); bindOrders(); return; }
    box.innerHTML = ordersCardHtml({}); bindOrders();
    const px = {}; await Promise.all(orders().map(async o => { px[o.id] = await orderPrice(o).catch(() => null); if (px[o.id]) o.fx = px[o.id].fx; }));
    save('settings', settings); syncNotif();
    if (!$('#ordCard')) return;
    const open = $('#ordForm') && $('#ordForm').open;
    box.innerHTML = ordersCardHtml(px); bindOrders(); if (open) $('#ordForm').open = true;
    // También debajo de cada activo de la lista: la orden, su límite y cuánto le falta.
    assets.forEach(a => { const el = $('#ol-' + a.id); if (!el) return; const L = orders().filter(o => o.sym === a.yahoo);
      el.hidden = !L.length; el.innerHTML = L.map(o => { const p = px[o.id], g = p ? ordGap(o, p.eur) : null;
        return `<span class="${g != null && g <= ORD_NEAR ? 'warn' : ''}">${o.side === 'venta' ? '🔴 Venta' : '🟢 Compra'} a ${num(o.lim, 2)} €${g == null ? '' : g <= 0 ? ' · llegó' : ` · falta ${pctS(g).replace(/^[+-]/, '')}`}</span>`; }).join('<br>'); });
  }
  function bindOrders() {
    const sel = $('#oA'); if (!sel) return;
    const other = () => { const o = !sel.value; $('#oSym').style.display = o ? '' : 'none'; $('#oNm').style.display = o ? '' : 'none'; };
    sel.onchange = other;
    $('#ordCard').querySelectorAll('[data-odel]').forEach(b => b.onclick = () => { orders().splice(+b.dataset.odel, 1); save('settings', settings); syncNotif(); loadOrders(); });
    $('#ordCard').querySelectorAll('[data-oed]').forEach(b => b.onclick = () => {
      const o = orders()[+b.dataset.oed]; $('#ordForm').open = true; $('#oIdx').value = b.dataset.oed; $('#oSide').value = o.side;
      if (assets.some(a => a.yahoo === o.sym)) sel.value = o.sym; else { sel.value = ''; $('#oSym').value = o.sym; $('#oNm').value = o.name; }
      other(); $('#oLim').value = o.lim; $('#oEur').value = o.eur || ''; $('#oLim').focus(); });
    $('#oSave').onclick = () => {
      const sym = (sel.value || $('#oSym').value).trim(), lim = +String($('#oLim').value).replace(',', '.'), e = +String($('#oEur').value).replace(',', '.') || null;
      if (!sym || !(lim > 0)) { toast('Pon el activo y el precio límite'); return; }
      const a = assets.find(x => x.yahoo === sym), name = a ? a.name : ($('#oNm').value.trim() || sym);
      const o = { id: Math.random().toString(36).slice(2, 9), sym, name, side: $('#oSide').value, lim, eur: e };
      const i = $('#oIdx').value; if (i !== '') { o.id = orders()[+i].id; orders()[+i] = o; } else orders().push(o);
      save('settings', settings); syncNotif(); toast('Orden guardada'); loadOrders();
    };
  }
  /** Avisos para el móvil: cerca del límite (3%) y al llegar. Se pasan como avisos de precio en la moneda del activo. */
  function orderAlerts() {
    const out = [];
    orders().forEach(o => { if (!(o.fx > 0) || !(o.lim > 0)) return; const buy = o.side !== 'venta', a = assets.find(x => x.yahoo === o.sym);
      const near = buy ? o.lim * (1 + ORD_NEAR) : o.lim * (1 - ORD_NEAR);
      out.push({ k: 'ordc:' + o.id + ':' + o.lim, sym: o.sym, name: o.name + (buy ? ' (compra)' : ' (venta)'), id: a ? a.id : null, v: near / o.fx, ve: near, ls: lsIdOf(a), eur: o.lim, below: buy, what: 'ordcerca' });
      out.push({ k: 'ord:' + o.id + ':' + o.lim, sym: o.sym, name: o.name + (buy ? ' (compra)' : ' (venta)'), id: a ? a.id : null, v: o.lim / o.fx, ve: o.lim, ls: lsIdOf(a), eur: o.lim, below: buy, what: 'orden' }); });
    return out;
  }

  // ---------- Vista: Cartera ----------
  function byValue(list) { const v = load('lastValues', {}); return list.map((a, i) => [a, i]).sort((x, y) => (v[y[0].id] || 0) - (v[x[0].id] || 0) || x[1] - y[1]).map(x => x[0]); }
  async function renderPortfolio() {
    $('#title').textContent = 'Mi Cartera';
    view.innerHTML = `
      <div class="card"><div class="muted small">Valor de la cartera</div>
        <div class="big" id="total">…</div><div id="totalPl" class="small"></div>
        <div class="btns" style="margin-top:10px"><button class="btn sec" id="plansBtn">📅 Mis planes</button><button class="btn sec" id="taxBtn">Renta y plusvalías</button><button class="btn sec" id="jBtn">Diario de decisiones</button></div>
        <button class="btn" id="oppBtn" style="width:100%;margin-top:8px">🎯 Oportunidades de compra de hoy</button></div>
      <div class="card" id="alertsCard"><h2>Avisos</h2><div id="alerts" class="muted small">Analizando tus activos…</div><div id="alerts2"></div></div>
      <div class="card"><h2>Tus activos</h2><div id="list"></div><div class="small muted" style="margin-top:6px">🟢/🔴 debajo de un activo: tienes una orden de compra o de venta abierta. <span class="sigb buy">💰</span> señal fuerte de compra · <span class="sigb sell">⚠️</span> señal fuerte de venta (en lugar del punto de color). El punto es el mismo resultado que ves en la ficha; mientras parpadea, aún se está analizando. Salen del análisis completo: gráfica, noticias, cuentas, analistas, directivos, grandes fondos y mercado. Orientativo.</div></div>
      <div class="card" id="ordCard"></div>
      <div class="disclaimer">${DISCLAIMER}</div>`;
    $('#taxBtn').onclick = () => go('renta');
    $('#plansBtn').onclick = () => go('planes');
    $('#jBtn').onclick = () => go('diario');
    $('#oppBtn').onclick = () => go('oportunidades');
    loadOrders().catch(() => {});
    const list = $('#list');
    list.innerHTML = `<div class="phead"><span>Activo</span><span>Valor</span><span>Desde la compra</span></div>` + byValue(assets).map(a => `
      <div class="asset prow" data-id="${esc(a.id)}">
        <div class="pname"><div class="name"><span class="dot" id="dot-${esc(a.id)}"></span><span class="sigb" id="sg-${esc(a.id)}" hidden></span><span class="nm">${esc(a.name)}</span></div><div class="sub" id="sub-${esc(a.id)}">${esc(a.type)} · ${esc(a.yahoo)}</div><div class="sub ordl" id="ol-${esc(a.id)}" hidden></div></div>
        <div class="val" id="px-${esc(a.id)}">…</div>
        <div class="chg" id="ch-${esc(a.id)}"></div>
      </div>`).join('');
    list.querySelectorAll('.asset').forEach(el => el.onclick = () => go('detalle', el.dataset.id));

    let total = 0, invested = 0, plSum = 0, fxSum = 0, missing = 0;
    const grp = { c: { inv: 0, val: 0, pl: 0 }, r: { inv: 0, val: 0, pl: 0 } }; // cripto y el resto
    const vals = {}, quick = {}, quickKind = {}, quickAl = {}, fxs = {};
    const alerts = [];
    const fg = { stocks: await fearGreedStocks().catch(() => null), crypto: await fearGreedCrypto().catch(() => null) };
    await Promise.all(assets.map(async a => {
      try {
        const sn = await snapshot(a);
        const d = sn.d;
        const ch = sn.q.ch;
        const ev = A.evaluate(d, { fearGreed: isCrypto(a) ? fg.crypto : fg.stocks, rules: a.rules });
        // El color del punto solo se pone con el análisis completo (más abajo), para que coincida con la ficha.
        quick[a.id] = sn; quickKind[a.id] = ev.kind;
        const chEl = $('#ch-' + a.id);
        $('#sub-' + a.id).textContent = `${num(sn.pxEur, 2)} € · ${hhmm(sn.q.t)}`;
        if (sn.pos.qty > 0) {
          $('#px-' + a.id).textContent = eur(sn.value);
          chEl.innerHTML = sn.eurRet != null ? `<b>${esc(pctS(sn.eurRet))}</b>${sn.plEur != null ? `<span>${sn.plEur >= 0 ? '+' : ''}${esc(eur(sn.plEur))}</span>` : ''}` : '';
          chEl.className = 'chg ' + cls(sn.eurRet);
        } else {
          $('#px-' + a.id).textContent = num(sn.pxEur, 2) + ' €';
          chEl.innerHTML = `<b>${esc(pctS(ch))}</b><span>${esc(dayWord(sn.q.t))}</span>`; chEl.className = 'chg ' + cls(ch);
        }
        vals[a.id] = sn.pos.qty > 0 ? sn.value : 0; fxs[a.id] = sn.fx;
        if (sn.pos.qty > 0) {
          total += sn.value;
          if (sn.plEur != null) { plSum += sn.plEur; invested += sn.value - sn.plEur; const g = grp[isCrypto(a) ? 'c' : 'r']; g.val += sn.value; g.pl += sn.plEur; g.inv += sn.value - sn.plEur; }
          if (sn.fxEffect != null) fxSum += sn.fxEffect * (sn.value - sn.plEur);
        }
        ev.alerts.forEach(x => alerts.push({ a, ...x })); quickAl[a.id] = new Set(ev.alerts.map(x => x.text));
      } catch (e) {
        missing++;
        const px = $('#px-' + a.id); if (px) px.innerHTML = '<span class="warn small">sin datos</span>'; // null si ya se ha cambiado de pantalla
      }
    }));
    if (current.name !== 'cartera') return;
    // Señales fuertes en cada fila, con el análisis completo (lo mismo que usa Oportunidades). Va en segundo plano.
    Promise.all(Object.values(quick).map(async sn => {
      const a = sn.a, extra = await gatherExtra(a, sn.d).catch(() => null);
      if (!extra) { const dt = $('#dot-' + a.id); if (dt) dt.className = 'dot ' + quickKind[a.id]; return; } // sin análisis completo: el de precio
      const ev = A.evaluate(sn.d, extra), b = A.bucketOf(ev.score), el = $('#sg-' + a.id);
      // Avisos que solo salen con el análisis completo (publicaciones oficiales, geopolítica, OPA…): se añaden aquí, como en la ficha.
      const more = ev.alerts.filter(x => !(quickAl[a.id] || new Set()).has(x.text)), box = $('#alerts2');
      if (more.length && box && current.name === 'cartera') box.insertAdjacentHTML('beforeend', more.map(x => `<div class="reason small"><span class="dot ${x.kind}" style="display:inline-block"></span> <b>${esc(a.name)}</b>: ${esc(x.text)}</div>`).join(''));
      if (b === 'buy' || b === 'acc' || aheadV[a.yahoo]) datesAhead(a.yahoo, a).then(l => noteAhead(a.yahoo, a.name, a.id, b, l)).catch(() => {});
      if (!el || current.name !== 'cartera') return;
      const dot = $('#dot-' + a.id); if (dot) dot.className = 'dot ' + ev.kind;
      // Solo las señales fuertes (Comprar / Reducir): la flecha ocupa el sitio del punto de color.
      const M = { buy: ['buy', '💰', 'Señal fuerte de compra'], sell: ['sell', '⚠️', 'Señal fuerte de venta'] }[b];
      if (M) { el.className = 'sigb ' + M[0]; el.textContent = M[1]; el.title = M[2] + ': ' + ev.label; el.hidden = false; if (dot) dot.hidden = true; }
      else { el.hidden = true; if (dot) dot.hidden = false; }
    })).catch(() => {});
    // Ordenar por valor actual (lo que sacarías vendiendo hoy), de mayor a menor; se recuerda para la próxima vez.
    save('lastValues', Object.assign(load('lastValues', {}), vals));
    save('lastFx', Object.assign(load('lastFx', {}), fxs)); syncNotif();
    byValue(assets).forEach(a => { const el = list.querySelector(`[data-id="${CSS.escape(a.id)}"]`); if (el) list.appendChild(el); });
    $('#total').textContent = total > 0 ? eur(total) : 'Añade tus cantidades';
    if (invested > 0) {
      $('#totalPl').innerHTML = `<span class="${cls(plSum)}">${plSum >= 0 ? '+' : ''}${eur(plSum)} (${pctS(plSum / invested)})</span> <span class="muted">sobre lo invertido</span>` +
        (Math.abs(fxSum) >= 1 ? `<div class="muted">De eso, el efecto de la moneda es <span class="${cls(fxSum)}">${fxSum >= 0 ? '+' : ''}${eur(fxSum)}</span> (solo en los activos con el importe pagado en euros).</div>` : '');
      // Lo invertido en cripto y en el resto, con su resultado, y el total.
      const line = (t, g) => `<div class="split-row"><span>${t}</span><span>${eur(g.inv)}</span><span>${eur(g.val)}</span><span class="${cls(g.pl)}">${g.pl >= 0 ? '+' : ''}${eur(g.pl)}<small>${pctS(g.inv > 0 ? g.pl / g.inv : 0)}</small></span></div>`;
      if (!missing) logValue(total, invested, Object.values(quick));
      benchmark().then(b => { const el = $('#benchBox'); if (el) el.innerHTML = benchHtml(b); }).catch(() => {});
      $('#totalPl').insertAdjacentHTML('beforeend', `<div class="split"><div class="split-row head"><span></span><span>Invertido</span><span>Vale hoy</span><span>Resultado</span></div>${grp.c.inv > 0 ? line('🪙 Cripto', grp.c) : ''}${line('📈 Resto', grp.r)}${line('<b>Total</b>', { inv: grp.c.inv + grp.r.inv, val: grp.c.val + grp.r.val, pl: grp.c.pl + grp.r.pl })}</div><div id="benchBox"></div>`);
    } else $('#totalPl').innerHTML = '<span class="muted">Toca un activo, entra en «Mi posición» y apunta tus compras.</span>';
    $('#totalPl').insertAdjacentHTML('beforeend', priceNoteHtml(Object.values(quick), total));
    if (missing) $('#totalPl').innerHTML += `<div class="warn">${missing} activo(s) sin datos. Revisa su símbolo en Ajustes.</div>`;
    const soon = (await keyEvents()).filter(e => { const dd = (Date.parse(e.date + 'T12:00:00') - Date.now()) / 86400000; return dd > -1 && dd <= 10; });
    soon.forEach(e => {
      const aff = assets.filter(a => window.Portfolio.position(a).qty > 0 && eventAffects(e, a));
      if (!aff.length) return;
      const dd = Math.round((Date.parse(e.date + 'T12:00:00') - Date.now()) / 86400000);
      alerts.push({ a: { name: dd <= 0 ? 'Hoy' : `En ${dd} días` }, kind: e.impact === 'alto' ? 'r' : 'y', text: `${e.title}${e.themes.includes('todos') ? ' (afecta a toda la cartera)' : ' (afecta a ' + aff.map(x => x.name).join(', ') + ')'}. Mira la Agenda.` });
    });
    const order = { r: 0, g: 1, y: 2 };
    alerts.sort((x, y) => order[x.kind] - order[y.kind]);
    $('#alerts').innerHTML = alerts.length
      ? alerts.map(x => `<div class="reason"><span class="dot ${x.kind}" style="display:inline-block"></span> <b>${esc(x.a.name)}</b>: ${esc(x.text)}</div>`).join('')
      : 'Sin cambios destacados en precios, tendencias ni en tus precios objetivo.';
    try {
      const snaps = (await Promise.all(assets.map(a => snapshot(a).catch(() => null)))).filter(Boolean);
      const pl = riskPlan(snaps), outN = pl ? pl.rows.filter(r => r.out).length : 0;
      if (outN && current.name === 'cartera' && $('#alerts')) { if (!alerts.length) $('#alerts').innerHTML = ''; $('#alerts').insertAdjacentHTML('beforeend', `<div class="reason"><span class="dot y" style="display:inline-block"></span> <b>Reparto</b>: ${outN} activo(s) se han separado bastante del reparto propuesto. Mira «Reparto propuesto» en la pestaña Riesgo.</div>`); }
    } catch (e) {}
    if (new Date().getMonth() >= 10) try {
      const t = await yearEndTax();
      if (current.name === 'cartera' && $('#alerts') && (t.saving > 20 || t.realized < -50)) { if (!$('#alerts').querySelector('.reason')) $('#alerts').innerHTML = ''; $('#alerts').insertAdjacentHTML('afterbegin', `<div class="reason"><span class="dot g" style="display:inline-block"></span> <b>Fin de año</b>: ${t.saving > 20 ? `podrías ahorrar unos ${eur(t.saving)} de impuestos compensando pérdidas` : `tienes ${eur(-t.realized)} de pérdidas que puedes usar`} antes del 31 de diciembre. Mira «Renta y plusvalías».</div>`); }
    } catch (e) {}
    const chk = await dataCheck(false).catch(() => null);
    const bad = chk ? chk.items.filter(x => x.issues.length) : [];
    if (bad.length && current.name === 'cartera' && $('#alerts')) { if (!alerts.length) $('#alerts').innerHTML = ''; } if (bad.length && current.name === 'cartera' && $('#alerts')) $('#alerts').insertAdjacentHTML('afterbegin', bad.map(x => `<div class="reason"><span class="dot y" style="display:inline-block"></span> <b>${esc(x.name)}</b>: revisión de datos: ${esc(x.issues.join('; '))}. Puede que su gráfica o su análisis no sean fiables ahora.</div>`).join(''));
  }

  /** De dónde salen los precios y, si Trade Republic enseña otros (su bolsa está cerrada), cuánto marcaría la cartera allí. */
  function priceNoteHtml(L, total) {
    const held = L.filter(s => s.value > 0 && !isCrypto(s.a)); if (!held.length) return '';
    const ls = held.filter(s => s.q.useLs), diff = held.filter(s => !s.q.useLs && s.q.ls), none = held.filter(s => !s.q.ls);
    let h = '';
    if (ls.length) h += `Precios de LS Exchange, la bolsa de Trade Republic (${esc(hhmm(Math.max(...ls.map(s => s.q.ls.t))))}).`;
    if (diff.length) { const tr = diff.reduce((x, s) => x + s.pos.qty * s.q.ls.px - s.value, 0), last = Math.max(...diff.map(s => s.q.ls.t));
      h += ` ${diff.length === held.length ? 'Precios' : `En ${diff.length} activo(s), precio`} de su bolsa de origen, que es más reciente: <b>LS Exchange no da precios nuevos desde ${esc(isToday(last) ? 'las ' + hhmm(last) : 'el ' + hhmm(last))}</b>. Por eso Trade Republic puede enseñarte ahora otro valor: unos ${eur(total + tr)} (${tr >= 0 ? '+' : ''}${eur(tr)}).`; }
    if (none.length) h += ` LS Exchange (la bolsa de Trade Republic) no responde ahora${none.length > 4 ? ` para ${none.length} activos` : ` para ${esc(none.map(s => s.a.name).join(', '))}`}: se usa el precio de su bolsa de origen.`;
    return `<div class="muted" id="pxNote" style="margin-top:6px">🕒 ${h.trim()}</div>`;
  }

  // ---------- Reparto según riesgo ----------
  const PLAN_CAPS = { asset: 0.15, groups: { Cripto: 0.15 } };
  let btCache = null;
  const CORE_IDS = ['allworld', 'sp500'];
  function riskPlan(snaps) {
    const held = snaps.filter(s => s.value > 0);
    if (held.length < 3) return null;
    const total = held.reduce((x, s) => x + s.value, 0);
    const vols = {}, groups = {}, cur = {};
    const mode = settings.planMode || 'igual';
    // Los fondos indexados amplios (FTSE All-World, S&P 500) son el núcleo: se dejan con el peso que tú les das y el reparto se hace con el resto.
    const core = new Set(held.filter(s => CORE_IDS.includes(s.a.id)).map(s => s.a.id));
    held.forEach(s => { cur[s.a.id] = s.value / total; if (core.has(s.a.id)) return; vols[s.a.id] = mode === 'igual' ? 1 : A.volatility(s.d.c, 250, perYear(s.a.yahoo)) || 0.5; groups[s.a.id] = isCrypto(s.a) ? 'Cripto' : 'Otro'; });
    const coreW = [...core].reduce((x, id) => x + cur[id], 0);
    const tw = window.Portfolio.riskWeights(vols, groups, PLAN_CAPS);
    Object.keys(tw).forEach(id => tw[id] *= 1 - coreW); core.forEach(id => tw[id] = cur[id]);
    const rows = window.Portfolio.rebalancePlan(cur, tw, total).map(r => ({ ...r, name: held.find(s => s.a.id === r.id).a.name }));
    let test = '';
    const pf = btCache && btCache.portfolio;
    if (pf && pf.full) { const q = pf.full.res, b = q[mode === 'igual' ? 'igualBanda' : 'banda'], z = q.quieta;
      if (b) test = `En la prueba con ${pf.full.ids.length} de tus activos desde ${pf.full.from.slice(0, 4)}, este método dio ${pctS(b.cagr)} al año con una caída máxima de ${pctS(b.dd)}, frente a ${pctS(z.cagr)} y ${pctS(z.dd)} dejando la cartera quieta (antes de impuestos).`; }
    return { rows, total, test, mode };
  }

  // ---------- Planes de inversión (Trade Republic) ----------
  const plans = () => settings.plans || (settings.plans = []);
  const planTotal = () => plans().reduce((x, p) => x + (+p.eur || 0), 0);
  const isoDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  /** Fechas en que se ejecuta un plan mensual entre dos días (sin incluir el primero). */
  function execDates(p, fromISO, toISO) {
    const out = []; const f = new Date(fromISO + 'T12:00:00');
    for (let k = 0; k < 36; k++) {
      const y = f.getFullYear(), m = f.getMonth() + k, last = new Date(y, m + 1, 0).getDate();
      const iso = isoDay(new Date(y, m, Math.min(+p.day || 1, last), 12));
      if (iso > toISO) break; if (iso > fromISO) out.push(iso);
    }
    return out;
  }
  function nextExec(p) { const t = isoDay(new Date()); return execDates(p, isoDay(new Date(Date.now() - 86400000)), isoDay(new Date(Date.now() + 40 * 86400000)))[0] || t; }
  /** Suma a cada posición las compras de los planes que ya se han ejecutado, con el precio de cierre de ese día (aproximado). */
  async function applyPlans() {
    const today = isoDay(new Date()); let n = 0;
    for (const p of plans()) {
      const a = assets.find(x => x.id === p.id); if (!a || !(p.eur > 0) || !p.since) continue;
      p.done = p.done || [];
      for (const dt of execDates(p, p.since, today)) {
        if (p.done.includes(dt)) continue;
        const d = await daily(a).catch(() => null); if (!d) break;
        const i = d.t.findIndex(t => isoDay(new Date(t * 1000)) >= dt); if (i < 0) break; // aún no hay precio de ese día
        const fx = await fxToEur(d.meta.currency).catch(() => null); if (!fx) break;
        // Precio de ese día en LS Exchange, donde compra Trade Republic; si no lo hay, el cierre de su bolsa con el cambio de ese día.
        const bd = isoDay(new Date(d.t[i] * 1000)), f0 = await fxAt(d.meta.currency, d.t[i]).catch(() => fx), lsp = await lsClose(a, bd).catch(() => null);
        const px = lsp ? lsp / f0 : d.c[i], q = p.eur / (px * f0);
        if (a.ops && a.ops.length) a.ops.push({ type: 'compra', date: dt, qty: q, price: px, eur: p.eur, plan: true });
        else {
          const q0 = a.qty || 0, c0 = a.cost || 0; a.qty = q0 + q;
          if (!(q0 > 0)) { a.costEur = p.eur; a.cost = px; a.avgEur = p.eur / q; } // empieza de cero (por ejemplo, tras haberlo vendido todo)
          else { if (c0 > 0) a.cost = (q0 * c0 + q * px) / a.qty; if (a.costEur > 0) { a.costEur += p.eur; if (a.avgEur) a.avgEur = a.costEur / a.qty; } }
        }
        a.planBuys = (a.planBuys || 0) + 1;
        p.done.push(dt); n++;
      }
    }
    if (n) { persist(); save('settings', settings); clearCache(); toast(`Añadidas ${n} compra(s) de tus planes de inversión (precio aproximado de ese día)`); if (current.name === 'cartera') render(); }
    return n;
  }
  /** Propuesta de importes para los planes: completar el reparto en unos 12 meses, sin meter dinero nuevo en lo que tiene señal de precaución. */
  async function planProposal(snaps) {
    const M = planTotal(); const plan = riskPlan(snaps); if (!plan || !(M > 0)) return null;
    const sig = {};
    await Promise.all(snaps.filter(s => s.value > 0 || plans().some(p => p.id === s.a.id)).map(async s => {
      const extra = await gatherExtra(s.a, s.d).catch(() => ({}));
      const ev = A.evaluate(s.d, extra); sig[s.a.id] = { b: A.bucketOf(ev.score), label: ev.label, kind: ev.kind };
    }));
    // Se respetan los activos que elegiste: el mismo dinero se reparte entre tus planes, más a los que están más lejos de su peso.
    // Cada uno recibe en proporción a objetivo / peso actual (tope 3 veces). «Precaución»: la mitad. «Reducir»: nada.
    const mineIds = new Set(plans().map(p => p.id));
    const wt = {};
    plan.rows.forEach(r => { if (!mineIds.has(r.id)) return; const b = sig[r.id] && sig[r.id].b; if (b === 'sell') return;
      wt[r.id] = Math.min(3, r.tw / Math.max(r.cw, 0.005)) * (b === 'caut' ? 0.5 : 1); });
    plans().forEach(p => { if (!(p.id in wt) && !plan.rows.some(r => r.id === p.id)) wt[p.id] = 1; }); // sin cantidad aún: peso normal
    // El núcleo (fondo indexado mundial) mantiene su importe: solo se reparte el resto.
    const coreP = plans().filter(p => CORE_IDS.includes(p.id)); coreP.forEach(p => delete wt[p.id]);
    const Mr = M - coreP.reduce((x, p) => x + (+p.eur || 0), 0);
    const ws = Object.values(wt).reduce((x, y) => x + y, 0) || 1;
    const prop = {}; Object.entries(wt).forEach(([id, w]) => prop[id] = Math.max(15, Math.round(w / ws * Mr / 5) * 5));
    const topId = Object.keys(wt).sort((x, y) => wt[y] - wt[x])[0];
    if (topId) prop[topId] += Mr - Object.values(prop).reduce((x, y) => x + y, 0);
    coreP.forEach(p => prop[p.id] = (prop[p.id] || 0) + (+p.eur || 0));
    // Fuera de tus planes: los que más lejos están de su peso y no tienen señal de precaución.
    const extra = plan.rows.filter(r => !mineIds.has(r.id) && sig[r.id] && sig[r.id].b !== 'caut' && sig[r.id].b !== 'sell' && r.tw - r.cw > 0.015)
      .sort((x, y) => (y.tw - y.cw) - (x.tw - x.cw)).slice(0, 3).map(r => ({ name: (assets.find(a => a.id === r.id) || {}).name || r.id, cw: r.cw, tw: r.tw, label: sig[r.id].label }));
    const ids = [...new Set([...plans().map(p => p.id), ...Object.keys(prop).filter(k => prop[k] > 0)])];
    const rows = ids.map(id => { const p = plans().find(x => x.id === id), r = plan.rows.find(x => x.id === id);
      return { id, name: (assets.find(a => a.id === id) || {}).name || id, now: p ? +p.eur : 0, prop: prop[id] || 0, sig: sig[id], cw: r ? r.cw : 0, tw: r ? r.tw : 0 }; })
      .sort((x, y) => y.prop - x.prop || y.now - x.now);
    return { M, rows, extra };
  }
  /** Cómo cambiaría el peso de cada activo con las aportaciones de los planes, si los precios no se movieran. */
  function planProjection(snaps, pp) {
    const L = plans(); if (!L.length) return null;
    const val = {}; snaps.forEach(s => { if (s.value > 0) val[s.a.id] = s.value; });
    const tot0 = Object.values(val).reduce((x, y) => x + y, 0), M = planTotal(); if (!(tot0 > 0)) return null;
    const ids = [...new Set(L.map(p => p.id))];
    const w = (id, m) => ((val[id] || 0) + m * L.filter(p => p.id === id).reduce((x, p) => x + (+p.eur || 0), 0)) / (tot0 + m * M);
    const tw = id => { const r = pp && pp.rows.find(x => x.id === id); return r && !CORE_IDS.includes(id) && (r.tw > 0 || r.cw > 0) ? r.tw : null; };
    return { M, tot0, rows: ids.map(id => ({ id, name: (assets.find(a => a.id === id) || {}).name || id, w0: w(id, 0), w6: w(id, 6), w12: w(id, 12), tw: tw(id) })).sort((x, y) => y.w12 - x.w12) };
  }
  function projHtml(pr) {
    if (!pr) return '';
    const P = v => num(v * 100, 1) + '%';
    const arrow = r => r.tw == null ? '' : Math.abs(r.w12 - r.tw) < Math.abs(r.w0 - r.tw) ? ' <span class="up">✓</span>' : ' <span class="warn">↗</span>';
    return `<h3 style="margin-top:12px">Cómo se va equilibrando tu cartera</h3>
      <div class="small muted" style="margin-bottom:4px">Peso de cada activo de tus planes hoy, dentro de 6 meses y dentro de 1 año metiendo ${eur(pr.M)} al mes (como si los precios no se movieran). ✓ = se acerca a su peso propuesto; ↗ = se aleja. El FTSE All-World es el núcleo: su peso lo decides tú.</div>
      <div class="split" style="border-top:0;padding-top:0"><div class="split-row head"><span></span><span>Hoy</span><span>6 meses</span><span>1 año</span></div>
      ${pr.rows.map(r => `<div class="split-row"><span style="white-space:normal">${esc(r.name)}</span><span>${P(r.w0)}</span><span>${P(r.w6)}</span><span>${P(r.w12)}${arrow(r)}</span></div>`).join('')}
      <div class="split-row"><span>Cartera</span><span>${eur(pr.tot0)}</span><span>${eur(pr.tot0 + 6 * pr.M)}</span><span>${eur(pr.tot0 + 12 * pr.M)}</span></div></div>
      ${pr.rows.some(r => r.tw != null) ? `<div class="small muted">Peso propuesto: ${pr.rows.filter(r => r.tw != null).map(r => `${esc(r.name)} ${P(r.tw)}`).join(' · ')}.</div>` : ''}`;
  }
  function plansCardHtml(pp, proj) {
    const L = plans(), held = assets.filter(a => { try { return window.Portfolio.position(a).qty > 0; } catch (e) { return false; } });
    const why = r => CORE_IDS.includes(r.id) ? 'núcleo de la cartera (fondo mundial): se mantiene tu importe' : r.sig && r.sig.b === 'sell' ? `pausar: la app dice «${r.sig.label}»` : r.sig && r.sig.b === 'caut' && r.prop < r.now ? `menos: la app dice «${r.sig.label}»` : r.prop > r.now ? (r.cw > r.tw ? `recibe lo que dejan los que bajan (pesa ${num(r.cw * 100, 1)}%, objetivo ${num(r.tw * 100, 1)}%)` : `pesa ${num(r.cw * 100, 1)}%, objetivo ${num(r.tw * 100, 1)}%`) : r.prop < r.now ? (`ya pesa ${num(r.cw * 100, 1)}% (objetivo ${num(r.tw * 100, 1)}%)`) : 'igual';
    return `<h2>📅 Tus planes de inversión</h2>
      <div class="small muted" style="margin-bottom:6px">Lo que tienes programado en Trade Republic. Si cambias un plan allí, cámbialo aquí: toca el importe o el día, y pulsa «Guardar cambios».</div>
      ${L.length ? L.map((p, i) => `<div class="plan-row"><div class="row"><b class="grow">${esc((assets.find(a => a.id === p.id) || {}).name || p.id)}</b><button class="icon" data-pldel="${i}" title="Quitar">✕</button></div>
        <div class="row" style="gap:8px;align-items:center"><input type="number" inputmode="decimal" min="1" step="5" data-pe="${i}" value="${+p.eur}" style="width:90px"><span>€ al mes, el</span>
        <select data-pd="${i}" style="width:auto">${[...new Set([1, 2, 15, 16, +p.day])].sort((x, y) => x - y).map(d => `<option value="${d}" ${d === +p.day ? 'selected' : ''}>día ${d}</option>`).join('')}</select></div>
        <div class="small muted">Próxima: ${new Date(nextExec(p) + "T12:00:00").toLocaleDateString("es-ES", { day: "numeric", month: "long" })}${p.done && p.done.length ? ` · ${p.done.length} ya sumada(s) a tu posición` : ''}</div></div>`).join('')
        + `<div class="row" style="margin-top:6px"><b class="grow">Total al mes</b><b>${eur(planTotal())}</b></div><div class="btns"><button class="btn" id="plSave">Guardar cambios</button></div>` : '<div class="small muted">Aún no has apuntado ninguno.</div>'}
      <details style="margin-top:6px"><summary style="color:var(--accent)">Añadir un plan</summary>
        <select id="plA">${held.concat(assets.filter(a => !held.includes(a))).map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select>
        <div class="row" style="gap:8px"><input id="plE" type="number" inputmode="decimal" min="1" step="5" placeholder="€ al mes"><select id="plD">${[1, 2, 15, 16].map(d => `<option value="${d}">Día ${d}</option>`).join('')}</select><button class="btn sec" id="plAdd" style="width:auto">Añadir</button></div></details>
      ${pp ? `<h3 style="margin-top:12px">Importes propuestos (${eur(pp.M)} al mes en total)</h3>
        <div class="small muted" style="margin-bottom:6px">Los mismos activos y el mismo dinero al mes, repartido para acercarte al reparto propuesto en un año más o menos: más a lo que pesa poco y menos a lo que ya pesa de más o la app ve con precaución (mirando gráfica, noticias, cuentas, analistas y mercado).</div>
        ${pp.rows.map(r => `<div class="reason"><div class="row"><b class="grow">${esc(r.name)}</b><span>${r.now ? eur(r.now) : 'nuevo'} → <b class="${r.prop > r.now ? 'up' : r.prop < r.now ? 'down' : ''}">${r.prop ? eur(r.prop) : 'pausar'}</b></span></div><div class="small muted">${esc(why(r))}</div></div>`).join('')}
        ${pp.extra.length ? `<div class="small" style="margin-top:8px"><b>Fuera de tus planes</b>, los que más lejos están de su peso: ${pp.extra.map(x => `${esc(x.name)} (pesa ${num(x.cw * 100, 1)}%, objetivo ${num(x.tw * 100, 1)}%, «${esc(x.label)}»)`).join('; ')}. Si quieres, podrías abrir un plan en alguno y bajar los que ya pesan de más.</div>` : ''}
        <div class="btns"><button class="btn sec" id="plApply">Ya los he cambiado en Trade Republic</button></div>
        <div class="small muted">La app no cambia nada en Trade Republic: los cambios los haces tú allí. Pulsa el botón cuando lo hayas hecho y la app usará los nuevos importes.</div>` : L.length ? '<div class="small muted" style="margin-top:6px">Para proponer importes hacen falta al menos 3 activos con cantidad.</div>' : ''}
      ${projHtml(proj)}
      <div class="small muted" style="margin-top:6px">Cada vez que se ejecuta un plan, la app suma la compra a tu posición con el precio de cierre de ese día (puede variar un poco del real). Si vuelves a cargar tus posiciones exactas, no se duplica. Orientativo, no es asesoramiento financiero.</div>`;
  }
  async function loadPlans(snaps) {
    const box = $('#plansCard'); if (!box) return;
    box.innerHTML = plansCardHtml(null) + '<div class="small muted">Calculando importes propuestos…</div>';
    const pp = await planProposal(snaps).catch(() => null);
    if (!['riesgo', 'planes'].includes(current.name) || !$('#plansCard')) return;
    box.innerHTML = plansCardHtml(pp, planProjection(snaps, pp));
    if ($('#plSave')) $('#plSave').onclick = () => {
      box.querySelectorAll('[data-pe]').forEach(inp => { const p = plans()[+inp.dataset.pe], v = +String(inp.value).replace(',', '.'); if (p && v > 0) p.eur = v; });
      box.querySelectorAll('[data-pd]').forEach(sel => { const p = plans()[+sel.dataset.pd]; if (p) p.day = +sel.value; });
      save('settings', settings); toast('Planes guardados'); loadPlans(snaps); };
    box.querySelectorAll('[data-pldel]').forEach(b => b.onclick = () => { plans().splice(+b.dataset.pldel, 1); save('settings', settings); loadPlans(snaps); });
    $('#plAdd').onclick = () => { const e = +$('#plE').value; if (!(e > 0)) { toast('Pon el importe al mes'); return; }
      plans().push({ id: $('#plA').value, eur: e, day: +$('#plD').value, since: isoDay(new Date()) }); save('settings', settings); loadPlans(snaps); };
    if ($('#plApply')) $('#plApply').onclick = () => {
      const today = isoDay(new Date()), day0 = (plans()[0] || {}).day || 2;
      settings.plans = pp.rows.filter(r => r.prop > 0).map(r => { const old = plans().find(p => p.id === r.id); return old ? Object.assign(old, { eur: r.prop }) : { id: r.id, eur: r.prop, day: day0, since: today }; });
      save('settings', settings); toast('Planes actualizados en la app'); loadPlans(snaps);
    };
  }

  // ---------- Comprobación automática de datos (en el móvil, que sí accede a los precios) ----------
  let checking = null;
  const CHECK_V = 3;
  async function dataCheck(force) {
    const last = load('dataCheck', null);
    // CHECK_V cambia cuando cambia la forma de comprobar: así, al actualizar la app, se descarta el resultado viejo y se recalcula.
    if (!force && last && last.v === CHECK_V && Date.now() - last.at < 4 * 3600e3) return last;
    if (checking) return checking;
    checking = (async () => {
      const items = [];
      for (const a of assets) {
        const it = { id: a.id, name: a.name, issues: [] };
        try {
          const d = await daily(a);
          const price = d.meta.price || d.c[d.c.length - 1];
          if (!(price > 0)) it.issues.push('sin precio');
          const ageDays = (Date.now() / 1000 - d.t[d.t.length - 1]) / 86400;
          if (ageDays > (isCrypto(a) ? 2 : 5)) it.issues.push(`último precio de hace ${Math.round(ageDays)} días`);
          if (d.c.length < 100) it.issues.push(`solo ${d.c.length} días de historial`);
          if (d.meta.prev && Math.abs(price / d.meta.prev - 1) > 0.25) it.issues.push(`variación de hoy extraña (${pctS(price / d.meta.prev - 1)})`);
          const q = await euroQuote(a, d).catch(() => null);
          if (!q) it.issues.push('no se ha podido pasar a euros');
          else if (q.ls) { const dif = q.ls.px / q.home.px - 1, same = Math.abs(q.ls.t - q.home.t) < 1800;
            if (Math.abs(dif) > (same ? 0.05 : 0.25)) it.issues.push(`LS Exchange da ${num(q.ls.px, 2)} € y ${q.home.name} ${num(q.home.px, 2)} €: no cuadran`); }
          const pd = (a.ops && a.ops.length ? a.ops.map(o => o.date).sort().pop() : (/\d{4}-\d\d-\d\d/.exec(String(a.seeded || '')) || [])[0]) || null;
          const sp = pd && window.Portfolio.position(a).qty > 0 ? (d.splits || []).filter(x => x.t * 1000 > Date.parse(pd) + 86400000).pop() : null;
          if (sp) it.issues.push(`dividió sus acciones (${num(sp.r, sp.r % 1 ? 2 : 0)} por 1) el ${dateS(sp.t)}: revisa tu cantidad en Trade Republic`);
          const w = await yahoo(a.yahoo, 'max', '1wk').catch(() => null);
          const btA = await assetBacktest(a).catch(() => null);
          const rg = w ? A.priceRanges(w, price, btA && btA.calib) : null;
          if (!rg) { if (d.c.length >= 250) it.issues.push('no se pudo calcular hasta dónde podría llegar'); } // recién salidos a bolsa: es normal
          else {
            it.range = [rg[2].lowPct, rg[2].highPct];
            // Los activos muy volátiles tienen rangos amplios de verdad: solo se avisa si el rango no cuadra con lo que se mueve el precio cada día (señal de datos rotos).
            const lr = []; for (let i = Math.max(1, d.c.length - 252); i < d.c.length; i++) if (d.c[i] > 0 && d.c[i - 1] > 0) lr.push(Math.log(d.c[i] / d.c[i - 1]));
            const mu = lr.reduce((x, y) => x + y, 0) / (lr.length || 1);
            const volD = lr.length > 60 ? Math.sqrt(lr.reduce((x, y) => x + (y - mu) ** 2, 0) / (lr.length - 1) * (isCrypto(a) ? 365 : 252)) : null;
            const volR = rg[2].volYear;
            if (volR > 2.5 || (volD && (volR > volD * 1.7 + 0.1 || volR < volD / 1.7 - 0.1))) it.issues.push(`rango a 12 meses que no cuadra con su volatilidad (${pctS(rg[2].lowPct)} / ${pctS(rg[2].highPct)})`);
          }
          if (w && w.t.length) it.since = w.t[0];
          it.price = price; it.ccy = d.meta.currency;
        } catch (e) { it.issues.push('sin datos (' + e.message + ')'); }
        items.push(it);
      }
      const res = { at: Date.now(), v: CHECK_V, items };
      save('dataCheck', res);
      return res;
    })();
    try { return await checking; } finally { checking = null; }
  }

  // ---------- Vista: Detalle ----------
  const DETAIL_TABS = [['analisis', 'Análisis'], ['posicion', 'Mi posición'], ['grafica', 'Gráfica'], ['noticias', 'Noticias'], ['geo', 'Geopolítica'], ['oficial', 'Oficial'], ['fondos', 'Grandes fondos']];
  // Activos que no están en tu cartera (desde Oportunidades): se abren con las pestañas que no necesitan posición.
  const tempAssets = {};
  function openExternal(w, tab = 'grafica') {
    const id = 'x:' + w.yahoo;
    tempAssets[id] = { id, name: w.name, yahoo: w.yahoo, type: w.type || (/-USD$/.test(w.yahoo) ? 'Cripto' : 'Acción'), news: w.name, themes: [], external: true };
    go('detalle', id); current.tab = tab; render();
  }
  async function renderDetail(id) {
    const a = assets.find(x => x.id === id) || tempAssets[id]; if (!a) return go('cartera', null, false);
    if (a.external && !['analisis', 'grafica', 'noticias'].includes(current.tab)) current.tab = 'grafica';
    const tab = current.tab || 'analisis';
    $('#title').textContent = a.name;
    view.innerHTML = `
      <div class="card"><div class="row"><div class="grow"><div class="muted small">${esc(a.type)} · ${esc(a.yahoo)}${a.sec ? ' · SEC ' + esc(a.sec) : ''}</div>
        <div class="big" id="dPx">…</div><div id="dCh" style="font-size:16px;font-weight:600"></div><div class="small muted" id="dSrc"></div></div></div>
        <div class="pills" id="perPills" style="margin-top:8px"></div>
        ${a.note ? `<div class="small warn" style="margin-top:6px">${esc(a.note)}</div>` : ''}</div>
      <div class="pills">${DETAIL_TABS.filter(([k]) => !a.external || ['analisis', 'grafica', 'noticias'].includes(k)).map(([k, l]) => `<button class="pill ${k === tab ? 'on' : ''}" data-t="${k}">${l}</button>`).join('')}</div>
      <div id="tabBody"><div class="loading">Cargando…</div></div>`;
    view.querySelectorAll('.pill[data-t]').forEach(b => b.onclick = () => { current.tab = b.dataset.t; renderDetail(id); });
    let d;
    try { d = await daily(a); } catch (e) { $('#tabBody').innerHTML = `<div class="card warn">No hay datos de precio para «${esc(a.yahoo)}». Cambia el símbolo en Mi posición.</div>`; if (tab === 'posicion') renderPosition(a, null); return; }
    const price = d.meta.price || d.c[d.c.length - 1];
    const q = await euroQuote(a, d).catch(() => null);
    if (!$('#dPx')) return;
    $('#dPx').innerHTML = q ? `${num(q.px, 2)} €${d.meta.currency && d.meta.currency !== 'EUR' ? ` <span class="small muted" style="font-weight:400">${num(price)} ${esc(d.meta.currency)}</span>` : ''}` : num(price) + ' ' + esc(d.meta.currency || '');
    $('#dSrc').innerHTML = quoteNoteHtml(a, d, q);
    showPeriod(a, d, price, current.period || 'hoy', q);
    const body = $('#tabBody');
    try {
      if (tab === 'analisis') await tabAnalysis(a, d, body);
      if (tab === 'grafica') await tabChart(a, d, body);
      if (tab === 'noticias') await tabNews(a, body);
      if (tab === 'geo') await tabGeo(a, body);
      if (tab === 'oficial') await tabOfficial(a, body);
      if (tab === 'fondos') await tabFunds(a, body);
      if (tab === 'posicion') renderPosition(a, d);
    } catch (e) { body.innerHTML = `<div class="card warn">Error: ${esc(e.message)}</div>`; }
  }

  // Variación del precio en el intervalo elegido (hoy, 1 semana… o todo el historial).
  const PERIODS = [['hoy', 'Hoy', 1], ['1s', '1S', 7], ['1m', '1M', 30], ['3m', '3M', 91], ['6m', '6M', 182], ['1a', '1A', 365], ['5a', '5A', 1826], ['max', 'Todo', 0], ['compra', 'Desde compra', -1]];
  /** Hora y bolsa del precio y, si Trade Republic enseña otro porque su bolsa está cerrada, cuál es y qué % daría. */
  function quoteNoteHtml(a, d, q) {
    if (!q) return `No se ha podido pasar a euros: precio en ${esc(d.meta.currency || '')}, ${esc(hhmm(d.meta.time))}.`;
    let h = `Precio de ${esc(q.src)}${q.useLs ? ' (la bolsa de Trade Republic)' : ''}, ${esc(hhmm(q.t))}.`;
    if (q.ls && !q.useLs) { let r = null; try { const p = window.Portfolio.position(a); if (p.qty > 0 && p.costEur > 0) r = p.qty * q.ls.px / p.costEur - 1; } catch (e) {}
      h += `<div style="margin-top:2px">En Trade Republic: <b>${num(q.ls.px, 2)} €</b>${r != null ? ` (<span class="${cls(r)}">${pctS(r)}</span> desde tu compra)` : ''}, su último precio, de ${esc(isToday(q.ls.t) ? 'las ' + hhmm(q.ls.t) : hhmm(q.ls.t))}. Su bolsa (LS Exchange) no da precios nuevos desde entonces.</div>`; }
    return h;
  }
  /** Variación en euros en un periodo (0 = todo el historial). Si no hay cambio de moneda de esa época, en la moneda del activo, y se dice. */
  async function periodChange(a, d, q, days) {
    let s = d, range = '2y', iv = '1d';
    if (days === 0 || days > 700) { const w = await yahoo(a.yahoo, 'max', '1wk').catch(() => null); if (w && w.c.length) { s = w; range = 'max'; iv = '1wk'; } }
    const price = d.meta.price || d.c[d.c.length - 1], ccy = d.meta.currency || '';
    let es = q ? await eurSeries(s, range, iv).catch(() => null) : null;
    const t0 = days === 0 ? s.t[0] : Math.max(s.t[0], Date.now() / 1000 - days * 86400);
    if (es && es.fxFrom && es.fxFrom > t0 + 10 * 86400) es = null;
    const src = es || s, px = es ? q.px : price;
    const ch = days ? chgFrom(src, days, px) : null;
    return { ch: ch == null ? px / src.c[0] - 1 : ch, short: days > 0 && ch == null, from: src.t[0], ccy: es ? null : ccy };
  }
  async function showPeriod(a, d, price, key, q) {
    const pos = window.Portfolio.position(a);
    const list = PERIODS.filter(p => p[0] !== 'compra' || pos.avg > 0 || pos.costEur > 0);
    const pills = $('#perPills'); if (!pills) return;
    if (!list.some(p => p[0] === key)) key = 'hoy';
    pills.innerHTML = list.map(([k, l]) => `<button class="pill ${k === key ? 'on' : ''}" data-p="${k}">${l}</button>`).join('');
    pills.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { current.period = b.dataset.p; showPeriod(a, d, price, b.dataset.p, q); });
    const [, , days] = PERIODS.find(p => p[0] === key);
    let ch = null, since = '';
    if (key === 'hoy') { ch = q ? q.ch : d.meta.prev ? price / d.meta.prev - 1 : null; since = dayWord(q ? q.t : d.meta.time); }
    else if (key === 'compra') {
      const sn = await snapshot(a).catch(() => null);
      ch = sn ? sn.eurRet : null;
      since = sn && sn.plEur != null ? `desde la compra (${sn.plEur >= 0 ? '+' : ''}${eur(sn.plEur)})` : 'desde la compra';
    } else {
      const r = await periodChange(a, d, q, days); ch = r.ch;
      since = (days === 0 ? 'desde ' + dateS(r.from) : r.short ? 'desde ' + dateS(r.from) + ' (no hay más datos)' : 'en ' + ({ '1s': '1 semana', '1m': '1 mes', '3m': '3 meses', '6m': '6 meses', '1a': '1 año', '5a': '5 años' })[key]) + (r.ccy ? ` (en ${r.ccy})` : '');
    }
    const el = $('#dCh'); if (!el || (current.period && list.some(p => p[0] === current.period) && current.period !== key)) return;
    el.innerHTML = `<span class="${cls(ch)}">${pctS(ch)}</span> <span class="muted small" style="font-weight:400">${esc(since)}</span>`;
  }

  // ---------- Datos anticipadores ----------
  const NASDAQ_H = { Accept: 'application/json', Origin: 'https://www.nasdaq.com', Referer: 'https://www.nasdaq.com/' };
  const usTicker = a => a.type === 'Acción' && /^[A-Z]{1,5}$/.test(a.yahoo) ? a.yahoo : null;
  const nint = v => v == null ? null : +String(v).replace(/[^0-9.\-]/g, '') || 0;
  async function leadingData(a) {
    const out = {};
    const t = usTicker(a);
    if (t) {
      await cached('lead2:' + t, 720, async () => {
        const [f, r, sh, tp] = await Promise.all([
          http(`https://api.nasdaq.com/api/analyst/${t}/earnings-forecast`, NASDAQ_H).catch(() => null),
          http(`https://api.nasdaq.com/api/analyst/${t}/ratings`, NASDAQ_H).catch(() => null),
          http(`https://api.nasdaq.com/api/quote/${t}/short-interest?assetClass=stocks`, NASDAQ_H).catch(() => null),
          http(`https://api.nasdaq.com/api/analyst/${t}/targetprice`, NASDAQ_H).catch(() => null)
        ]);
        const o = {};
        try { const j = JSON.parse(f.text).data; const rows = [...((j.quarterlyForecast || {}).rows || []).slice(0, 1), ...((j.yearlyForecast || {}).rows || []).slice(0, 1)];
          if (rows.length) { o.revUp = rows.reduce((x, r) => x + (nint(r.up) || 0), 0); o.revDown = rows.reduce((x, r) => x + (nint(r.down) || 0), 0); o.eps = rows.map(r => ({ period: r.fiscalEnd, eps: r.consensusEPSForecast, n: nint(r.noOfEstimates) })); } } catch (e) {}
        try { const j = JSON.parse(r.text).data; o.rating = j.meanRatingType; o.ratingNote = j.ratingsSummary; } catch (e) {}
        try { const rows = JSON.parse(sh.text).data.shortInterestTable.rows; if (rows && rows.length) o.short = { date: rows[0].settlementDate, interest: nint(rows[0].interest), prev: rows[1] ? nint(rows[1].interest) : null, dtc: nint(rows[0].daysToCover) }; } catch (e) {}
        try { const c = JSON.parse(tp.text).data.consensusOverview; if (nint(c.priceTarget) > 0) o.target = { mean: nint(c.priceTarget), low: nint(c.lowPriceTarget), high: nint(c.highPriceTarget), n: (nint(c.buy) || 0) + (nint(c.hold) || 0) + (nint(c.sell) || 0) }; } catch (e) {}
        return o;
      }).then(o => Object.assign(out, o)).catch(() => {});
    }
    if (a.id === 'btc' || a.id === 'eth') {
      const m = await cached('mvrv:' + a.id, 720, async () => {
        const r = await http(`https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=${a.id}&metrics=CapMVRVCur&frequency=1d&page_size=7&paging_from=end`);
        const rows = JSON.parse(r.text).data || []; const last = rows.filter(x => x.CapMVRVCur).pop();
        return last ? { v: +last.CapMVRVCur, date: last.time.slice(0, 10) } : null;
      }).catch(() => null);
      if (m) { out.mvrv = m.v; out.mvrvDate = m.date; out.mvrvAsset = a.id; }
    }
    return Object.keys(out).length ? out : null;
  }
  async function marketRegime(a) {
    const ref = isCrypto(a) ? assets.find(x => x.id === 'btc') || { yahoo: 'BTC-USD' } : assets.find(x => x.id === 'sp500') || { yahoo: 'SXR8.DE' };
    const d = await yahoo(ref.yahoo, '2y', '1d').catch(() => null);
    const r = d ? A.regimeOf(d) : null;
    return r ? { r, ref: isCrypto(a) ? 'Bitcoin' : 'S&P 500' } : null;
  }

  /** Precio objetivo contrastado: Yahoo y Nasdaq. Si no coinciden (más de un 15%), se usa el más bajo y se dice. */
  function crossTarget(ys, ld, price) {
    const n = ld && ld.target, y = ys && ys.targetPrice > 0 ? ys.targetPrice : null, sane = x => x > 0 && price > 0 && x / price < 4 && x / price > 0.2;
    if (!n && !y) return ys;
    const out = Object.assign({}, ys || {}), yOk = sane(y), nOk = n && sane(n.mean);
    out.targetPrice = null; out.targetNote = null;
    if (yOk && nOk) { const dif = Math.abs(n.mean / y - 1) > 0.15; out.targetPrice = dif ? Math.min(y, n.mean) : y;
      out.targetNote = dif ? `Yahoo da ${num(y, 0)} y Nasdaq ${num(n.mean, 0)}: no coinciden y se usa el más bajo` : 'coinciden Yahoo y Nasdaq'; out.targetClash = dif; }
    else if (yOk) out.targetPrice = y;
    else if (nOk) { out.targetPrice = n.mean; out.analysts = n.n || null; out.targetLow = n.low; out.targetHigh = n.high; out.targetNote = 'según Nasdaq'; }
    return out;
  }
  /** Próxima fecha de resultados (ms). Yahoo a veces deja la última ya pasada: esa no vale. */
  const nextEarn = ys => { const t = ys && (ys.earnings || []).filter(x => x * 1000 > Date.now() - 12 * 3600e3).sort((x, y) => x - y)[0]; return t ? t * 1000 : null; };
  /** Fecha estimada con la SEC. En las extranjeras solo presentan el informe anual, que no es el día de resultados. */
  const secEarn = s => s && !s.foreign && s.nextReport && s.nextReport.estimate >= isoDay(new Date()) ? s.nextReport.estimate : null;

  async function gatherExtra(a, d) {
    const [nw, fg, sec, geo] = await Promise.all([
      news(a.news).catch(() => null),
      (isCrypto(a) ? fearGreedCrypto() : fearGreedStocks()).catch(() => null),
      a.sec ? secData().catch(() => null) : null,
      geoNews(a).catch(() => null)
    ]);
    const s = sec && sec.assets && sec.assets[a.sec];
    const funds = sec && sec.funds && sec.funds.positions && sec.funds.positions[a.sec];
    const [leading, regime] = await Promise.all([leadingData(a).catch(() => null), marketRegime(a).catch(() => null)]);
    const extra = { news: nw, fearGreed: fg, insiders: s && s.insiders, filings: s && s.filings, funds, geoNews: geo, sec, rules: a.rules, leading, regime,
      name: a.name, dealFiling: s ? A.dealFiling(s.filings) : (a.dealFiling || null) };
    // Cambio a euros para que los precios de los motivos («media de 200 días (…)») salgan en € como el resto de la app.
    if (d.meta && d.meta.currency && d.meta.currency !== 'EUR') extra.fxEur = await fxToEur(d.meta.currency).catch(() => null);
    // Si el precio está casi quieto, se buscan noticias de OPA o fusión de los últimos 4 meses para confirmarlo.
    const pin = A.pinnedPrice(d);
    if (pin && pin.pinned && !isCrypto(a)) extra.dealNews = await news(`"${a.name.replace(/\s*\(.*\)$/, '')}" acquisition OR merger OR takeover OR "tender offer" OR OPA`, { days: 120 }).catch(() => null);
    if (a.type === 'Acción') {
      const price = d.meta.price || d.c[d.c.length - 1];
      extra.valuation = null;
      if (s && s.ttm && s.ttm.eps) {
        const w = await yahoo(a.yahoo, 'max', '1wk').catch(() => null);
        extra.valuation = window.Portfolio.valuation(price, s, w);
        if (extra.valuation) extra.valuation.source = 'SEC';
      }
      const ys = crossTarget(await yahooSummary(a.yahoo).catch(() => null), leading, price);
      extra.summary = ys;
      if (!extra.valuation && ys && (ys.pe || ys.revenueGrowth != null)) {
        extra.valuation = { eps: ys.pe ? 1 : null, pe: ys.pe || null, growth: ys.revenueGrowth, source: 'Yahoo' };
        if (ys.pe && ys.revenueGrowth > 0) extra.valuation.peg = ys.pe / (ys.revenueGrowth * 100);
      }
      if (extra.valuation && ys) extra.valuation.fpe = ys.fpe;
    }
    return extra;
  }

  /** Bloque «Hasta dónde podría llegar» (1 mes, 3 meses, 1 año), en la pestaña Análisis justo debajo de la previsión a 1 año.
   *  A 1 y 3 meses: lo que se mueve el activo. A 1 año: la misma previsión de arriba (y de Oportunidades), para que no haya dos cifras distintas. */
  function rangesCardHtml(a, ranges, fxR, curR, last, target, fc, earn) {
    if (!ranges) return '';
    // Resultados dentro del plazo: el precio suele dar un salto ese día. Se suma ese salto (lo típico en este activo) al rango de 1 y 3 meses.
    let earnTxt = '';
    if (earn && earn.ms > Date.now() && earn.jump > 0) {
      const days = (earn.ms - Date.now()) / 86400000, z = 1.2816;
      ranges = ranges.map(r => { if (r.weeks === 52 || days > r.weeks * 7) return r;
        const sd = Math.log(r.high / r.mid) / z, sd2 = Math.sqrt(sd * sd + earn.jump * earn.jump);
        const low = last * Math.exp(-z * sd2), high = last * Math.exp(z * sd2);
        return Object.assign({}, r, { low, high, lowPct: low / last - 1, highPct: high / last - 1, earn: true }); });
      if (ranges.some(r => r.earn)) earnTxt = ` <b>Incluye los resultados del ${new Date(earn.ms).toLocaleDateString('es-ES', { day: 'numeric', month: 'long' })}${earn.est ? ' (fecha estimada)' : ''}</b>: en los días de más movimiento de ${esc(a.name)} el precio suele saltar un ${num(earn.jump * 100, 1)}%, y por eso el rango ${ranges.filter(r => r.earn).length > 1 ? 'de 1 y 3 meses es' : 'de 3 meses es'} más ancho.`;
    }
    if (fc) ranges = ranges.map(r => r.weeks !== 52 ? r : Object.assign({}, r, { label: '1 año', low: last * (1 + fc.lo), high: last * (1 + fc.hi), lowPct: fc.lo, highPct: fc.hi }));
    return `<div class="card"><h2>📆 Hasta dónde podría llegar</h2>
        <div class="small muted" style="margin-bottom:8px">Hay unas 8 posibilidades de 10 de que el precio esté dentro de cada rango. ${fc ? `A 1 y 3 meses sale de lo que se mueve ${esc(a.name)} (volatilidad de los últimos ${ranges[0].years} años: ${num(ranges[0].volYear * 100, 0)}% al año); a 1 año es la previsión de arriba, que junta todo lo analizado.` : `Sale de lo que se mueve ${esc(a.name)} (volatilidad de los últimos ${ranges[0].years} años: ${num(ranges[0].volYear * 100, 0)}% al año) y no supone que vaya a subir ni a bajar.`}${earnTxt}</div>
        ${ranges.map(r => { const lo = r.low * fxR, hi = r.high * fxR, mid = r.mid * fxR, now = last * fxR;
          const span = hi - lo || 1, pNow = Math.max(0, Math.min(100, (now - lo) / span * 100));
          return `<div style="margin:12px 0"><div class="row small"><b class="grow">En ${r.label}</b><span class="muted">hoy ${num(now, 2)} ${curR}</span></div>
            <div style="position:relative;height:10px;border-radius:6px;margin:8px 0 4px;background:linear-gradient(90deg,var(--down),var(--card2) ${pNow.toFixed(0)}%,var(--up))">
              <div style="position:absolute;top:-4px;left:calc(${pNow.toFixed(1)}% - 2px);width:4px;height:18px;background:#fff;border-radius:2px"></div></div>
            <div class="row small" style="justify-content:space-between"><span class="down">▼ ${num(lo, 2)} ${curR} (${pctS(r.lowPct)})</span><span class="up">${num(hi, 2)} ${curR} (${pctS(r.highPct)}) ▲</span></div></div>`; }).join('')}
        ${target ? `<div class="small" style="margin-top:6px">Precio objetivo medio de los analistas a 12 meses: <b>${num(target * fxR, 2)} ${curR}</b> (${pctS(target / last - 1)}).</div>` : ''}
        <div class="small muted" style="margin-top:8px">Un suceso nuevo (resultados, aranceles, una crisis) puede sacarlo del rango. La marca blanca es el precio de hoy.</div></div>`;
  }
  /**
   * «En la práctica»: lo que la orientación significa para ti, en 2-3 líneas, para entenderlo de un vistazo.
   * Usa solo lo que ya calcula la app: el tramo de la barra, la confianza, tu plan mensual, la media de 200 días
   * (la señal de cambio de tendencia que usa la orientación) y el historial de situaciones parecidas.
   * Si el historial y la barra apuntan a lados distintos, lo dice y explica por qué no es una contradicción.
   */
  function practiceHtml(a, ev, odds, sc, last, fx, cur, fc) {
    const b = A.bucketOf(ev.score), low = ev.confidence.level === 'Baja';
    const plan = assets.includes(a) ? plans().find(p => p.id === a.id) : null;
    let held = false; try { held = window.Portfolio.position(a).qty > 0; } catch (e) {}
    const core = plan && CORE_IDS.includes(plan.id);
    const lines = [];
    const extra = { buy: 'buen momento según las señales; mejor en 2-3 compras que de golpe.', acc: 'se puede, poco a poco.',
      hold: 'sin prisa: no hay ventaja clara ni para comprar más ni para vender.', caut: 'esperar. No hay prisa por comprar más mientras la tendencia no acompañe.',
      sell: 'no. Si lo tienes, valora reducir o proteger ganancias.' }[b];
    if (plan) {
      const pl = b === 'sell' ? 'valora pausarlo mientras dure la señal.'
        : b === 'caut' && !core ? 'seguir. Comprar cada mes reparte el riesgo; la propuesta de «Riesgo» lo bajaría a la mitad mientras dure la precaución.'
        : 'seguir como está.';
      lines.push(`<b>Tu plan de ${num(+plan.eur, 0)} € al mes:</b> ${pl}`);
    } else if (held && (b === 'caut' || b === 'hold')) lines.push('<b>Lo que ya tienes:</b> mantener; no hace falta vender.');
    if (held && (b === 'caut' || b === 'sell')) lines.push(`<b>Si te preocupa una caída:</b> pon un precio de salida (stop) en «Mi posición» o un aviso aquí, en vez de vender todo de golpe.`);
    lines.push(`<b>Comprar de más ahora:</b> ${extra}`);
    const s2 = sc.levels && sc.levels.sma200 ? sc.levels.sma200 * fx : null; last = last * fx; cur = esc(cur);
    if (s2 && last && (b === 'caut' || b === 'sell' || b === 'hold') && last < s2)
      lines.push(`<b>Qué lo cambiaría:</b> que vuelva por encima de ${num(s2)} ${cur} (media de 200 días, ${pctS(s2 / last - 1)} desde hoy). Entonces la tendencia pasaría a alcista.`);
    else if (s2 && last && (b === 'buy' || b === 'acc' || b === 'hold') && last > s2)
      lines.push(`<b>Qué lo cambiaría:</b> que caiga por debajo de ${num(s2)} ${cur} (media de 200 días, ${pctS(s2 / last - 1)} desde hoy). Entonces la tendencia pasaría a bajista.`);
    // Visión a 1 año: la previsión que junta analistas, cuentas, lo que suele dar este tipo de activo y la señal de hoy.
    if (fc) lines.push(`<b>A 1 año, con todo junto:</b> se espera <b class="${fc.exp >= 0 ? 'up' : 'down'}">${pctS(fc.exp)}</b> (seguridad ${esc(fc.safety.level)}; 8 de cada 10 veces entre ${pctS(fc.lo)} y ${pctS(fc.hi)}). Detalle en «Previsión a 1 año».`);
    // Barra e historial en lados distintos: se explica en vez de dejar la duda.
    let clash = '';
    if (odds && odds.upPct != null && odds.n >= 6) {
      const up = Math.round(odds.upPct * 100);
      if ((b === 'caut' || b === 'sell') && odds.upPct >= 0.6)
        clash = `No es una contradicción con el «subió ${up}%» de «Lo más probable». La barra mira las señales de hoy${s2 && last < s2 ? ' (la tendencia sigue bajista)' : ''}; el historial dice que en ${odds.n} situaciones parecidas, a 3 meses solía estar algo más arriba (lo típico ${pctS(odds.median)}). Por eso la confianza es ${low ? 'baja' : ev.confidence.level.toLowerCase()}: «Precaución» aquí quiere decir «no hay prisa por comprar», no «va a bajar».`;
      else if ((b === 'buy' || b === 'acc') && odds.upPct <= 0.4)
        clash = `Ojo: en ${odds.n} situaciones parecidas, a 3 meses solo subió el ${up}% de las veces (lo típico ${pctS(odds.median)}). La barra mira las señales de hoy y el historial pide prudencia: mejor comprar poco a poco.`;
    }
    // Corto plazo en contra pero 1 año a favor (o al revés): se explica que miden plazos distintos.
    if (!clash && fc && (b === 'caut' || b === 'sell') && fc.exp >= 0.05)
      clash = `La barra mira los próximos meses (tendencia, noticias, sentimiento) y no acompaña; a 1 año, sumando analistas, cuentas y lo que suele dar este tipo de activo, la previsión es ${pctS(fc.exp)}. Por eso no hace falta vender ni parar el plan, pero tampoco correr a comprar más.`;
    else if (!clash && fc && (b === 'buy' || b === 'acc') && fc.exp < 0)
      clash = `Las señales de hoy son buenas, pero a 1 año, sumando analistas, cuentas y valoración, la previsión es ${pctS(fc.exp)}. Si compras, mejor poco y para poco tiempo.`;
    const tone = b === 'buy' || b === 'acc' ? 'g' : b === 'hold' ? 'y' : 'r';
    return `<div class="signal ${tone}" style="margin:10px 0 0"><div class="small muted" style="margin-bottom:4px">👉 En la práctica${low ? ' (con confianza baja, tómalo con calma)' : ''}</div>
      ${lines.map(x => `<div class="small" style="margin-top:3px">${x}</div>`).join('')}
      ${clash ? `<div class="small" style="margin-top:8px;padding-top:6px;border-top:1px dashed var(--line)">🤔 ${clash}</div>` : ''}
      ${held && (b === 'caut' || b === 'sell') && fx > 0 && cur === '€' ? paHtml({ sym: a.yahoo, name: a.name, id: a.id, pxEur: last, fx, limit: 0 }) : ''}
      <div class="small muted" style="margin-top:6px">Orientativo, no es asesoramiento.</div></div>`;
  }
  async function tabAnalysis(a, d, body) {
    const extra = await gatherExtra(a, d);
    const ev = A.evaluate(d, extra);
    const m = ev.metrics;
    const notes = await analysisNotes();
    const note = notes && notes.assets && notes.assets[a.id];
    const v = extra.valuation;
    const w = await yahoo(a.yahoo, 'max', '1wk').catch(() => null);
    const odds = w ? A.historicalOdds(w) : null;
    const fxR = await fxToEur(d.meta.currency).catch(() => null) || 1;
    // Para los rangos se parte del mismo precio en euros que la cabecera (LS Exchange o su bolsa, el más reciente).
    const q0 = await euroQuote(a, d).catch(() => null), fxP = q0 ? q0.px / (d.meta.price || d.c[d.c.length - 1]) : fxR;
    const curR = fxR !== 1 || d.meta.currency === 'EUR' ? '€' : (d.meta.currency || '');
    const bt = await assetBacktest(a).catch(() => null);
    const techScore = A.evaluate(d).score; // la parte que se puede comprobar con el pasado
    const verdict = bt ? A.backtestVerdict(bt, techScore) : null;
    if (verdict && verdict.weak && ev.confidence.level !== 'Baja') { ev.confidence.level = ev.confidence.level === 'Alta' ? 'Media' : 'Baja'; ev.confidence.text += ' Se baja un nivel porque en la prueba histórica esta señal no funcionó bien en este activo.'; }
    const sc = ev.scenario;
    const ahead = await datesAhead(a.yahoo, assets.includes(a) ? a : null).catch(() => []);
    // Previsión a 1 año, la misma que en Oportunidades, y cuánto ha acertado antes en este activo.
    let fcObj = null;
    const fcHtml = await (async () => {
      const c = d.c.slice(-61), lr = []; for (let i = 1; i < c.length; i++) if (c[i] > 0 && c[i - 1] > 0) lr.push(Math.log(c[i] / c[i - 1]));
      if (lr.length < 20) return '';
      const mu = lr.reduce((x, y) => x + y, 0) / lr.length, sdD = Math.sqrt(lr.reduce((x, y) => x + (y - mu) ** 2, 0) / (lr.length - 1));
      const pxN = d.meta.price || d.c[d.c.length - 1];
      const f = forecast({ sym: a.yahoo, tag: a.type, vol: await yearVol(a.yahoo, sdD), pxN, ev, extra, pr: await upProbs(a.yahoo).catch(() => null) });
      fcRecord(a.yahoo, a.name, pxN, f); fcObj = f;
      return forecastCardHtml(f, await fcCheck(a.yahoo).catch(() => null));
    })().catch(() => '');
    noteAhead(a.yahoo, a.name, assets.includes(a) ? a.id : null, A.bucketOf(ev.score), ahead);
    const ccy = d.meta.currency || '';
    const today = new Date().toISOString().slice(0, 10);
    const watch = [];
    const ys = extra.summary, pxNow = d.meta.price || d.c[d.c.length - 1];
    const sa0 = extra.sec && a.sec && extra.sec.assets[a.sec], eMs = nextEarn(ys), eSec = secEarn(sa0);
    if (eMs) watch.push(`Resultados el ${new Date(eMs).toLocaleDateString('es-ES', { day: 'numeric', month: 'long' })}`);
    else if (eSec) watch.push(`Resultados hacia el ${new Date(eSec + 'T12:00').toLocaleDateString('es-ES', { day: 'numeric', month: 'long' })} (estimado)`);
    const lim = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
    (await keyEvents()).filter(e => e.date >= today && e.date <= lim && eventAffects(e, a) && !(ahead || []).some(x => x.date === e.date)).slice(0, 4)
      .forEach(e => watch.push(`${e.title} el ${new Date(e.date + 'T12:00').toLocaleDateString('es-ES', { day: 'numeric', month: 'long' })}${e.approx ? ' (aprox.)' : ''}`));
    // La barra tiene 5 tramos iguales, los mismos que usa la app en todas partes (punto de color, Oportunidades, avisos):
    // Reducir (≤ -2), Precaución (-2 a -0,75), Mantener, Acumular (0,75 a 2) y Comprar (≥ 2).
    const pos = (sc0 => { const z = (lo, hi, a0) => a0 + 20 * Math.max(0, Math.min(1, (sc0 - lo) / (hi - lo)));
      return sc0 <= -2 ? z(-4, -2, 0) : sc0 <= -0.75 ? z(-2, -0.75, 20) : sc0 < 0.75 ? z(-0.75, 0.75, 40) : sc0 < 2 ? z(0.75, 2, 60) : z(2, 4, 80); })(ev.score);
    const dots = { Alta: 3, Media: 2, Baja: 1 }[ev.confidence.level];
    body.innerHTML = `
      <div class="card"><div class="small muted">Orientación según todo lo analizado</div>
        <div style="font-size:18px;font-weight:700;margin:4px 0" class="${ev.kind === 'g' ? 'up' : ev.kind === 'r' ? 'down' : 'warn'}">${esc(ev.label)}</div>
        <div style="position:relative;height:16px;border-radius:999px;margin:14px 0 4px;background:linear-gradient(90deg,#ef4444 0%,#ef4444 12%,#f97316 30%,#f59e0b 50%,#84cc16 70%,#22c55e 88%,#22c55e 100%)">
          <div style="position:absolute;top:-6px;left:calc(${pos.toFixed(1)}% - 4px);width:8px;height:28px;border-radius:4px;background:#fff;box-shadow:0 0 0 2px #0b1220"></div></div>
        <div class="small muted" style="display:grid;grid-template-columns:repeat(5,1fr);text-align:center">${[['sell', 'Reducir'], ['caut', 'Precaución'], ['hold', 'Mantener'], ['acc', 'Acumular'], ['buy', 'Comprar']].map(([k, l]) => `<span style="${A.bucketOf(ev.score) === k ? 'font-weight:700;color:var(--text)' : ''}">${l}</span>`).join('')}</div>
        ${practiceHtml(a, ev, odds, sc, m.last, fxR, curR, fcObj)}
        <div class="small" style="margin-top:10px">Confianza: <b>${'●'.repeat(dots)}${'○'.repeat(3 - dots)} ${ev.confidence.level.toLowerCase()}</b> · ${esc(ev.confidence.text)}</div>
        ${ev.whyList && ev.whyList.length ? `<div class="small" style="margin-top:6px"><b>Lo que más pesa:</b>${ev.whyList.map(x => `<div class="${x.pro ? 'up' : 'down'}" style="margin-top:3px">${x.pro ? '✓ A favor' : '✗ En contra'}: <span style="color:var(--text)">${esc(x.text)}</span></div>`).join('')}</div>` : ''}
        ${beforeHtml(ahead, A.bucketOf(ev.score))}</div>
      ${fcHtml}
      ${(() => { try { // si falla el historial semanal, se usa el diario de 2 años tomando un cierre por semana
        const wd = { t: d.t.filter((_, i) => (d.t.length - 1 - i) % 5 === 0), c: d.c.filter((_, i) => (d.c.length - 1 - i) % 5 === 0) };
        const rg = (w && A.priceRanges(w, pxNow, bt && bt.calib)) || A.priceRanges(wd, pxNow);
        // Fecha de resultados (Yahoo o estimada con la SEC) y salto típico de este activo: mediana de sus 8 mayores movimientos de un día en 2 años (unos 8 resultados).
        const ms = eMs || (eSec ? new Date(eSec + 'T12:00').getTime() : null);
        let jump = 0; if (ms) { const mv = []; for (let i = 1; i < d.c.length; i++) if (d.c[i] > 0 && d.c[i - 1] > 0) mv.push(Math.abs(Math.log(d.c[i] / d.c[i - 1])));
          if (mv.length > 200) { mv.sort((x, y) => y - x); jump = Math.min(0.25, Math.max(0.02, (mv[3] + mv[4]) / 2)); } }
        return rangesCardHtml(a, rg, fxP, curR, pxNow, ys && ys.targetPrice, fcObj, ms ? { ms, jump, est: !eMs } : null); } catch (e) { return ''; } })()}
      ${bt ? (() => { const st = bt.strategy, yr = new Date(st.from * 1000).getFullYear();
        const cov = bt.calib && bt.calib[13] ? bt.calib[13].coverage : null;
        return `<div class="card"><h2>¿Ha funcionado antes?</h2>
        ${verdict ? `<div class="small ${verdict.weak ? 'warn' : ''}">${esc(verdict.text)}</div>` : ''}
        <h3>Si hubieras seguido la señal desde ${yr}</h3>
        <div class="kv"><div><span>Saliendo en «Precaución» y volviendo después</span><b class="${cls(st.cagr)}">${pctS(st.cagr)} al año</b></div><div><span>Comprar y no tocar</span><b class="${cls(st.bhCagr)}">${pctS(st.bhCagr)} al año</b></div>
        <div><span>Peor caída siguiendo la señal</span><b class="down">${pctS(st.dd)}</b></div><div><span>Peor caída sin tocar</span><b class="down">${pctS(st.bhDd)}</b></div></div>
        <div class="small muted" style="margin-top:6px">${st.cagr > st.bhCagr ? 'Aquí la señal ganó a no hacer nada' : 'Aquí la señal ganó menos que no hacer nada'}${st.dd > st.bhDd ? ', pero con caídas más pequeñas' : ''}. Antes de impuestos y comisiones (se cuenta un 0,2% por operación). ${cov != null ? `Los rangos de 3 meses acertaron el ${(cov * 100).toFixed(0)}% de las veces (objetivo: 80%).` : ''}
        Solo se puede comprobar la parte técnica (precio, medias, RSI): las noticias y el sentimiento de entonces no están guardados. Datos: ${esc(bt.src || '')}${bt.updated ? ', revisado el ' + esc(bt.updated) : ''}. Lo que funcionó en el pasado puede dejar de funcionar.</div></div>`; })() : ''}
      <div class="card"><h2>Lo más probable</h2>
        <div>${esc(sc.text)}</div>
        ${odds ? `<h3>Qué pasó antes en situaciones parecidas</h3><div class="small">${esc(odds.text)}</div>
          ${odds.upPct != null ? `<div style="display:flex;height:10px;border-radius:6px;overflow:hidden;margin-top:6px"><div style="width:${(odds.upPct * 100).toFixed(0)}%;background:var(--up)"></div><div style="flex:1;background:var(--down)"></div></div>
          <div class="row small muted" style="justify-content:space-between"><span>subió ${(odds.upPct * 100).toFixed(0)}%</span><span>bajó ${(100 - odds.upPct * 100).toFixed(0)}%</span></div>` : ''}` : ''}
        ${watch.length ? `<h3>Qué vigilar</h3>${watch.map(x => `<div class="reason small">👁 ${esc(x)}</div>`).join('')}` : ''}
        <div class="small muted" style="margin-top:8px">Ningún análisis acierta siempre: esto son probabilidades a partir de los datos de hoy, y cambian cuando cambian los datos. Úsalo para no decidir por impulso, no como garantía.</div></div>
      ${ev.alerts.length ? `<div class="card"><h2>Qué ha cambiado</h2>${ev.alerts.map(x => `<div class="reason ${x.kind === 'g' ? 'up' : x.kind === 'r' ? 'down' : 'warn'}">${esc(x.text)}</div>`).join('')}</div>` : ''}
      ${note ? `<div class="card"><h2>Comentario del día <span class="badge">${esc(notes.date || '')}</span></h2><div style="white-space:pre-wrap">${esc(note)}</div></div>` : ''}
      <div class="card"><h2>El resto de lo analizado</h2><div class="small muted" style="margin-bottom:4px">Lo que más pesa ya está arriba; aquí está todo lo demás que se ha revisado (▲ suma, ▼ resta, ● solo informa).</div>${ev.reasons.filter(r => !(ev.top || []).includes(r)).map(r => `<div class="reason"><span class="${r.kind === 'g' ? 'up' : r.kind === 'r' ? 'down' : 'warn'}">${r.pts > 0 ? '▲' : r.pts < 0 ? '▼' : '●'}</span> ${esc(r.text)}</div>`).join('')}</div>
      ${v ? `<div class="card"><h2>Valoración</h2><div class="kv">
        <div><span>PER (12 meses)</span><b>${v.pe ? num(v.pe, 1) : v.eps != null && v.eps <= 0 ? 'Pérdidas' : '–'}</b></div>
        <div><span>PER medio histórico</span><b>${v.medianPe ? num(v.medianPe, 1) : '–'}</b></div>
        <div><span>PER esperado</span><b>${v.fpe ? num(v.fpe, 1) : '–'}</b></div>
        <div><span>Crecimiento ventas</span><b class="${cls(v.growth)}">${pctS(v.growth)}</b></div>
        ${v.epsGrowth != null ? `<div><span>Crecimiento BPA</span><b class="${cls(v.epsGrowth)}">${pctS(v.epsGrowth)}</b></div>` : ''}
        <div><span>PEG</span><b>${v.peg ? num(v.peg, 1) : '–'}</b></div></div>
        ${v.hist && v.hist.length ? `<div class="small muted" style="margin-top:6px">PER al cierre de cada ejercicio: ${v.hist.map(h => h.fy + ': ' + num(h.pe, 0)).join(' · ')}</div>` : ''}
        <div class="small muted" style="margin-top:4px">Fuente: ${esc(v.source || '')}${v.asOf ? ', datos hasta ' + esc(v.asOf) : ''}.</div></div>` : ''}
      <div class="card"><h2>Datos clave</h2><div class="kv">
        <div><span>1 semana</span><b class="${cls(m.ch1w)}">${pctS(m.ch1w)}</b></div>
        <div><span>1 mes</span><b class="${cls(m.ch1m)}">${pctS(m.ch1m)}</b></div>
        <div><span>3 meses</span><b class="${cls(m.ch3m)}">${pctS(m.ch3m)}</b></div>
        <div><span>1 año</span><b class="${cls(m.ch1y)}">${pctS(m.ch1y)}</b></div>
        <div><span>Techo del último año</span><b>${num(m.hi52 * fxR)} ${esc(curR)}</b></div>
        <div><span>Suelo del último año</span><b>${num(m.lo52 * fxR)} ${esc(curR)}</b></div>
        <div><span>Media 50 días</span><b>${num(m.sma50 * fxR)} ${esc(curR)}</b></div>
        <div><span>Media 200 días</span><b>${num(m.sma200 * fxR)} ${esc(curR)}</b></div>
        <div><span>RSI (14)</span><b>${m.rsi == null ? '–' : m.rsi.toFixed(0)}</b></div>
        <div><span>Volatilidad anual</span><b>${m.vol == null ? '–' : num(m.vol * 100, 0) + '%'}</b></div>
      </div></div>
      <div class="disclaimer">${DISCLAIMER} La orientación suma tendencia, RSI, distancia a las medias, valoración, tono de las noticias, miedo y codicia, compras de directivos y grandes fondos. La confianza baja cuando faltan datos o las señales se contradicen.</div>`;
    bindPa(body);
  }

  // Gráfica interactiva tipo plataforma de trading (velas, volumen, indicadores, zoom con dos dedos).
  const CANDLES = [['15m', '15 min', '5d', '15m', 140], ['1h', '1 hora', '1mo', '60m', 120], ['1d', '1 día', '5y', '1d', 120], ['1s', '1 semana', 'max', '1wk', 110], ['1me', '1 mes', 'max', '1mo', 400]];
  let chartHandle = null;
  /** Caídas de más de un 20% desde un máximo: cuándo, cuánto y cuánto tardó en recuperarse. */
  function crashesHtml(w, src) {
    const t = w.t, c = w.c, out = []; let pk = c[0], pkT = t[0], tr = c[0], trT = t[0], inC = false;
    for (let i = 1; i < c.length; i++) { const x = c[i]; if (!(x > 0)) continue;
      if (x >= pk) { if (inC) { out.push({ pkT, trT, dd: tr / pk - 1, recT: t[i] }); inC = false; } pk = x; pkT = t[i]; tr = x; trT = t[i]; }
      else { if (x < tr) { tr = x; trT = t[i]; } if (tr / pk - 1 <= -0.2) inC = true; } }
    if (inC) out.push({ pkT, trT, dd: tr / pk - 1, recT: null });
    if (!out.length) return `<div class="small muted" style="margin-top:8px">En todo su historial no ha tenido caídas de más de un 20%.</div>`;
    const ym = s => new Date(s * 1000).toLocaleDateString('es-ES', { month: 'short', year: 'numeric' });
    const yrs = (a, b) => { const y = (b - a) / (365.25 * 86400); return y < 1 ? Math.round(y * 12) + ' meses' : num(y, 1) + ' años'; };
    return `<h3 style="margin-top:10px">Grandes caídas${src ? ` de ${esc(src)}` : ''}</h3>
      <div class="small muted" style="margin-bottom:4px">Cada vez que cayó más de un 20% desde su máximo: cuánto cayó, cuánto duró la bajada y cuánto tardó en volver al máximo anterior.</div>
      ${out.slice().reverse().map(e => `<div class="reason small"><b class="down">${pctS(e.dd)}</b> · ${ym(e.pkT)} → ${ym(e.trT)} (${yrs(e.pkT, e.trT)} bajando) · ${e.recT ? `recuperado en ${ym(e.recT)} (${yrs(e.trT, e.recT)} después)` : '<span class="warn">aún no ha recuperado el máximo</span>'}</div>`).join('')}
      <div class="small muted">Con datos ${w.t.length > 2000 ? 'semanales' : 'semanales o mensuales'}: las caídas dentro de una misma semana pueden ser algo mayores. Que se recuperara antes no garantiza que vuelva a pasar.</div>`;
  }
  /** Cuando la gráfica muestra el índice: precio de una participación del fondo en cada fecha.
   *  Real si el fondo ya cotizaba; si no, estimado con el índice pasado a la moneda del fondo y escalado al precio de hoy. */
  async function fundEquivalent(a, idx, price, fundCcy, interval) {
    const fund = await yahoo(a.yahoo, 'max', interval).catch(() => null);
    const iCcy = idx.meta && idx.meta.currency, fCcy = fundCcy || 'EUR';
    let fx = null, div = 1;
    if (iCcy && iCcy !== fCcy && fCcy === 'EUR') {
      let base = iCcy; if (iCcy === 'GBp' || iCcy === 'GBX') { base = 'GBP'; div = 100; }
      fx = await yahoo(`EUR${base}=X`, 'max', interval).catch(() => null);
      if (fx && (!fx.c || !fx.c.length)) fx = null;
    }
    const near = (s, ts, tol) => { // último punto de la serie con fecha <= ts (o el primero)
      if (!s || !s.t || !s.t.length) return -1;
      let lo = 0, hi = s.t.length - 1, r = -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (s.t[m] <= ts + 3600) { r = m; lo = m + 1; } else hi = m - 1; }
      if (tol == null) return r < 0 ? 0 : r;
      return r >= 0 && ts - s.t[r] <= tol ? r : -1;
    };
    const conv = (ts, v) => fx ? v / div / fx.c[near(fx, ts)] : v;
    const lastI = idx.c.length - 1, k = price / conv(idx.t[lastI], idx.c[lastI]);
    if (!isFinite(k) || k <= 0) return null;
    const tol = (interval === '1mo' ? 20 : 5) * 86400, ccy = fCcy === 'EUR' ? '€' : fCcy;
    const fundStart = fund && fund.t && fund.t.length ? fund.t[0] : Infinity;
    const scale = ts => conv(ts, 1) * k; // índice -> precio de una participación
    const series = { ...idx, o: idx.o.map((v, i) => v * scale(idx.t[i])), h: idx.h.map((v, i) => v * scale(idx.t[i])),
      l: idx.l.map((v, i) => v * scale(idx.t[i])), c: idx.c.map((v, i) => v * scale(idx.t[i])), meta: { ...idx.meta, currency: fCcy } };
    // Al tocar un punto: precio real de la participación si el fondo ya cotizaba ese día.
    const alt = (ts) => { if (ts < fundStart) return null; const j = near(fund, ts, tol); return j >= 0 ? { v: fund.c[j], real: true, ccy } : null; };
    return { series, alt, fundStart };
  }
  async function tabChart(a, d, body) {
    if (!a.index) { const df = (window.DEFAULT_ASSETS || []).find(x => x.id === a.id); if (df && df.index) { a.index = df.index; a.indexName = df.indexName; } }
    const prefs = Object.assign({ candle: '1d', type: 'velas', main: ['ma'], sub: 'kdj', vol: true }, load('chartPrefs', {}));
    const setP = ch => { Object.assign(prefs, ch); save('chartPrefs', prefs); tabChart(a, d, body); };
    const price = d.meta.price || d.c[d.c.length - 1];
    const q0 = await euroQuote(a, d).catch(() => null), dE = q0 ? await eurSeries(d).catch(() => null) : null;
    const dl = dayWord(q0 ? q0.t : d.meta.time);
    const perf = [[dl === 'hoy' ? 'Hoy' : dl.replace(/^el /, ''), 1], ['7 días', 7], ['30 días', 30], ['90 días', 90], ['180 días', 180], ['1 año', 365]].map(([lab, days]) => {
      const ch = days === 1 ? (q0 ? q0.ch : d.meta.prev ? price / d.meta.prev - 1 : null) : dE ? chgFrom(dE, days, q0.px) : chgFrom(d, days, price);
      return `<div><span>${lab}</span><b class="${cls(ch)}">${pctS(ch)}</b></div>`;
    }).join('');
    const chip = (attr, k, label, on) => `<button class="chip ${on ? 'on' : ''}" data-${attr}="${k}">${label}</button>`;
    body.innerHTML = `<div class="card pc-card">
      <div class="pc-top">${CANDLES.map(([k, l]) => chip('cd', k, l, prefs.candle === k)).join('')}
        <span class="pc-sep"></span>${chip('ty', prefs.type === 'velas' ? 'linea' : 'velas', prefs.type === 'velas' ? 'Velas' : 'Línea', true)}<button class="chip" id="pcFit">Ver todo</button>
        <button class="chip ${prefs.all ? 'on' : ''}" id="pcAll">📜 Todo el historial</button></div>
      <div id="pcRoot"><div class="muted" style="padding:20px">Cargando gráfica…</div></div>
      <div class="pc-ind">${window.ProChart.MAIN.map(([k, l]) => chip('mi', k, l, prefs.main.includes(k))).join('')}<span class="pc-sep"></span>${chip('vo', 'vol', 'VOL', prefs.vol)}${window.ProChart.SUB.filter(x => x[0] !== 'vol').map(([k, l]) => chip('si', k, l, prefs.sub === k)).join('')}</div>
      <div class="perf">${perf}</div>
      <div class="small muted" style="margin-top:6px">Abre o cierra dos dedos para ampliar, arrastra para moverte y toca un punto para ver fecha, precio y volumen. Volumen: verde si esa vela cerró al alza y rojo si cerró a la baja (Yahoo no separa compras y ventas reales). <span id="pcCcy"></span></div>
      <details class="small" style="margin-top:6px"><summary style="color:var(--accent)">¿Qué es cada indicador?</summary><div class="muted" style="margin-top:4px">
        <b>MA</b>: media de los últimos 7, 25 y 99 cierres. Si el precio está por encima, la tendencia es alcista.<br>
        <b>EMA</b>: media que da más peso a lo reciente (12 y 26). Reacciona antes.<br>
        <b>BOLL</b>: bandas de Bollinger. Cuando el precio toca la de arriba suele estar caro a corto plazo, y la de abajo, barato.<br>
        <b>SAR</b>: puntos bajo el precio = tendencia alcista; sobre el precio = bajista. Cuando cambian de lado, posible giro.<br>
        <b>Tendencia</b>: línea que mejor se ajusta al tramo que estás viendo, con un canal de ±2 desviaciones. Cambia al hacer zoom.<br>
        <b>KDJ</b>: por encima de 80 sobrecompra, por debajo de 20 sobreventa. Cruces de K sobre D pueden anticipar giros.<br>
        <b>RSI</b>: por encima de 70 caro a corto plazo, por debajo de 30 barato.<br>
        <b>MACD</b>: barras verdes y crecientes = impulso alcista; rojas = bajista.<br>
        Ningún indicador acierta siempre; úsalos juntos y como orientación.</div></details></div>
      <div class="card" id="histCard"></div>`;
    body.querySelectorAll('[data-cd]').forEach(b => b.onclick = () => setP({ candle: b.dataset.cd }));
    body.querySelectorAll('[data-ty]').forEach(b => b.onclick = () => setP({ type: b.dataset.ty }));
    body.querySelectorAll('[data-mi]').forEach(b => b.onclick = () => { const k = b.dataset.mi; setP({ main: prefs.main.includes(k) ? prefs.main.filter(x => x !== k) : prefs.main.concat(k) }); });
    body.querySelectorAll('[data-vo]').forEach(b => b.onclick = () => setP({ vol: !prefs.vol }));
    body.querySelectorAll('[data-si]').forEach(b => b.onclick = () => setP({ sub: prefs.sub === b.dataset.si ? '' : b.dataset.si }));
    $('#pcAll').onclick = () => setP(prefs.all ? { all: false } : { all: true, candle: prefs.candle === '1me' ? '1me' : '1s' });
    const cd = CANDLES.find(x => x[0] === prefs.candle) || CANDLES[2];
    let data, idxUsed = null;
    // «Todo el historial»: si es un fondo que sigue un índice, se muestra el índice desde su origen (el fondo es más reciente).
    if (prefs.all && a.index) for (const sym of a.index) {
      const x = await yahoo(sym, 'max', cd[3] === '1mo' ? '1mo' : '1wk').catch(() => null);
      if (x && x.c && x.c.length > 24) { data = x; idxUsed = sym; break; }
    }
    let rg = prefs.all ? 'max' : cd[2], iv = prefs.all ? (cd[3] === '1mo' ? '1mo' : '1wk') : cd[3];
    if (!data) { try { data = await yahoo(a.yahoo, rg, iv); }
      catch (e) { data = cd[3] === '1d' ? d : null; rg = '2y'; iv = '1d'; } }
    if (!data || !data.c || data.c.length < 2) { $('#pcRoot').innerHTML = '<div class="muted" style="padding:20px">No hay datos para este intervalo. Prueba otro.</div>'; return; }
    if (!data.o) data = { ...data, o: data.c, h: data.c, l: data.c, v: data.c.map(() => 0) }; // datos antiguos sin velas
    // En euros con el cambio de cada fecha, como en Trade Republic. Si no hay cambio, en su moneda y se dice.
    const own = data.meta && data.meta.currency; let inEur = own === 'EUR', cut = null;
    if (!idxUsed && !inEur) { const x = await eurSeries(data, rg, iv).catch(() => null);
      if (x) { inEur = true; const k = x.fxFrom ? x.t.findIndex(t => t >= x.fxFrom - 8 * 86400) : 0;
        if (k > 0 && x.t.length - k > 2) { cut = x.t[k]; ['t', 'o', 'h', 'l', 'c', 'v'].forEach(f => { if (x[f]) x[f] = x[f].slice(k); }); }
        data = x; } }
    if (!$('#pcRoot')) return;
    if ($('#pcCcy')) $('#pcCcy').textContent = idxUsed || own === 'EUR' ? 'Precios en euros.' : inEur ? `Precios en euros: cotiza en ${own} y cada vela se pasa con el cambio de esa fecha${cut ? `. Empieza en ${new Date(cut * 1000).getFullYear()} porque antes no hay cambio a euros` : ''}. Los máximos y mínimos del día son aproximados.` : `No se ha podido pasar a euros: precios en ${own || 'su moneda'}.`;
    if (chartHandle) { try { chartHandle.destroy(); } catch (e) {} chartHandle = null; }
    const root = $('#pcRoot');
    const pos = window.Portfolio.position(a);
    // El índice se pasa a euros y a la escala de una participación, para que la gráfica cuadre con el precio del fondo.
    const eq = idxUsed ? await fundEquivalent(a, data, price, d.meta.currency, cd[3] === '1mo' ? '1mo' : '1wk').catch(() => null) : null;
    if (eq) data = eq.series;
    const alt = eq && eq.alt;
    chartHandle = window.ProChart.render(root, data, { alt, intraday: !prefs.all && /m$/.test(cd[3]), cost: !(pos.qty > 0) || (idxUsed && !eq) ? null : inEur || eq ? (pos.costEur > 0 ? pos.costEur / pos.qty : own === 'EUR' && pos.avg > 0 ? pos.avg : null) : pos.avg > 0 ? pos.avg : null, currency: data.meta && data.meta.currency, prefs, visible: prefs.all ? data.c.length : cd[4] });
    if (prefs.all) root.insertAdjacentHTML('afterbegin', `<div class="small" style="margin:4px 0">${idxUsed ? `📜 Mostrando <b>${esc(a.indexName || idxUsed)}</b> desde ${new Date(data.t[0] * 1000).getFullYear()}: este fondo cotiza desde hace menos, pero sigue a ese índice, así que se ven todas sus crisis. ${eq ? `Pasado a euros por participación, para que cuadre con el precio de hoy (${num(price, 2)} €)${isFinite(eq.fundStart) ? `; antes de ${new Date(eq.fundStart * 1000).getFullYear()} es una estimación` : ''}.` : `Las cifras son las del índice${data.meta && data.meta.currency ? ' (' + esc(data.meta.currency) + ')' : ''}, no las del fondo.`}` : `📜 Todo el historial que hay de este activo, desde ${new Date(data.t[0] * 1000).getFullYear()}.`}</div>`);
    $('#pcFit').onclick = () => chartHandle && chartHandle.fit();
    if (!data.v.some(x => x > 0)) root.insertAdjacentHTML('beforeend', '<div class="small muted" style="margin-top:4px">Este activo no publica volumen en este intervalo.</div>');
    const w = await yahoo(a.yahoo, 'max', '1wk').catch(() => null);
    // Grandes caídas (más de un 20%) en todo el historial: del índice si lo hay, si no del propio activo.
    const crashData = idxUsed ? data : (a.index ? await (async () => { for (const sym of a.index) { const x = await yahoo(sym, 'max', '1wk').catch(() => null); if (x && x.c && x.c.length > 24) return Object.assign(x, { _idx: sym }); } return null; })() : null) || w;
    const crashHtml = crashData && crashData.c && crashData.c.length > 24 ? crashesHtml(crashData, crashData === w ? null : (a.indexName || crashData._idx || idxUsed)) : '';
    if (w && w.c.length) {
      const we0 = q0 ? await eurSeries(w, 'max', '1wk').catch(() => null) : null, we = we0 && !(we0.fxFrom > w.t[0] + 10 * 86400) ? we0 : null;
      const W = we || w, first = W.c[0], last = we ? q0.px : price;
      if (!$('#histCard')) return;
      $('#histCard').innerHTML = `<h2>Historial completo${we ? ' (en euros)' : own ? ` (en ${esc(d.meta.currency)})` : ''}</h2><div class="kv">
        <div><span>Desde</span><b>${dateS(w.t[0])}</b></div><div><span>Variación</span><b class="${cls(last / first - 1)}">${pctS(last / first - 1)}</b></div>
        <div><span>Máximo</span><b>${num(Math.max(last, ...(W.h || W.c)))}</b></div><div><span>Mínimo</span><b>${num(Math.min(last, ...(W.l || W.c)))}</b></div></div>
        <div class="small muted" style="margin-top:6px">Pulsa «📜 Todo el historial» arriba para ver la gráfica completa${a.index ? ', con el índice que sigue desde su origen' : ''}.</div>${crashHtml}`;
    }
  }

  function newsList(items, limit) {
    if (!items || !items.length) return '<div class="muted">No se han encontrado noticias recientes.</div>';
    return `<div class="news">${items.slice(0, limit || 30).map(n => {
      const s = A.headlineScore(n.title);
      return `<a href="${esc(n.link)}" target="_blank" rel="noopener"><span class="${s > 0 ? 'up' : s < 0 ? 'down' : 'muted'}">${s > 0 ? '▲' : s < 0 ? '▼' : '●'}</span> ${esc(n.title)}
        <div class="meta">${esc(n.source)} · ${ago(n.date)}${A.isGeo(n.title) ? ' <span class="badge">geopolítica</span>' : ''}</div></a>`;
    }).join('')}</div>`;
  }
  async function tabNews(a, body) {
    const items = await news(a.news);
    const s = A.newsSentiment(items);
    const imp = A.importantNews(items, 5);
    body.innerHTML = `<div class="card"><h2>Lo que cambia algo</h2>
      ${imp.length ? newsList(imp, 5) : '<div class="muted">Esta semana no hay noticias con impacto claro (resultados, previsiones, contratos, regulación, cambios de directivos…).</div>'}</div>
      <div class="card"><h2>Resto de noticias (2 semanas)</h2>
      ${s ? `<div class="small muted" style="margin-bottom:6px">Tono: ${s.pos} positivas, ${s.neg} negativas, ${s.n - s.pos - s.neg} neutras (lectura automática de titulares).</div>` : ''}
      <details><summary class="small" style="color:var(--accent)">Ver todas</summary>${newsList(items)}</details></div>`;
  }
  async function geoNews(a) {
    const themes = (a.themes || []).filter(k => window.THEMES[k]);
    const lists = await Promise.all(themes.map(k => news(window.THEMES[k].q, { days: 7, esOnly: true }).then(l => l.slice(0, 6).map(n => ({ ...n, theme: k }))).catch(() => [])));
    return lists.flat().sort((x, y) => y.date - x.date);
  }
  async function tabGeo(a, body) {
    const themes = (a.themes || []).filter(k => window.THEMES[k]);
    const items = await geoNews(a);
    body.innerHTML = `<div class="small muted" style="margin:0 2px 8px">Temas que pueden mover el precio de ${esc(a.name)}: ${themes.map(k => esc(window.THEMES[k].label)).join(', ') || 'ninguno asignado'}.</div>` +
      themes.map(k => `<div class="card"><h2>${esc(window.THEMES[k].label)}</h2>${newsList(items.filter(n => n.theme === k), 6)}</div>`).join('');
  }

  async function tabOfficial(a, body) {
    if (!a.sec) {
      body.innerHTML = `<div class="card"><h2>Publicaciones oficiales</h2><div class="muted">Este activo no presenta cuentas en la SEC de EE. UU. ${a.type === 'ETF' || a.type === 'Materia prima' ? 'Al ser un fondo o materia prima, lo relevante son su folleto y su composición, que publica la gestora.' : 'Sus cuentas se publican en su país de origen.'}</div>
        <div class="btns" style="margin-top:10px"><a class="btn sec" href="https://www.google.com/search?q=${encodeURIComponent(a.name + ' informe anual investor relations')}">Buscar su informe anual</a></div></div>`;
      return;
    }
    const sec = await secData();
    const s = sec.assets && sec.assets[a.sec];
    if (!s) { body.innerHTML = `<div class="card muted">Aún no hay datos de la SEC para ${esc(a.sec)}. Se actualizan una vez al día.</div>`; return; }
    const f = s.fundamentals || {};
    const LABELS = { revenue: 'Ingresos', netIncome: 'Beneficio neto', operatingIncome: 'Beneficio operativo', eps: 'BPA diluido', assets: 'Activos totales', liabilities: 'Pasivos totales', equity: 'Patrimonio neto', cash: 'Caja', longTermDebt: 'Deuda a largo plazo', opCashFlow: 'Flujo de caja operativo' };
    const years = [...new Set(Object.values(f).flat().map(x => x.fy))].sort().slice(-5);
    const table = years.length ? `<div class="scroll"><table><tr><th></th>${years.map(y => `<th>${y}</th>`).join('')}</tr>
      ${Object.keys(LABELS).filter(k => f[k] && f[k].length).map(k => `<tr><td>${LABELS[k]}</td>${years.map(y => { const v = (f[k].find(x => x.fy === y) || {}).val; return `<td>${k === 'eps' ? num(v, 2) : big(v)}</td>`; }).join('')}</tr>`).join('')}
      </table></div><div class="small muted" style="margin-top:6px">Cifras de las cuentas anuales presentadas a la SEC (${esc(s.currency || 'USD')}).</div>` : '<div class="muted">Sin cuentas anuales en formato de datos.</div>';
    const insiders = (s.insiders || []).slice(0, 20);
    const CODES = { P: 'Compra', S: 'Venta', A: 'Concesión', M: 'Ejercicio', F: 'Impuestos', G: 'Regalo', D: 'Devolución' };
    body.innerHTML = `
      <div class="card"><h2>Cuentas anuales</h2>${table}</div>
      <div class="card"><h2>Movimientos de directivos</h2>
        ${insiders.length ? insiders.map(x => `<div class="reason"><b>${esc(x.owner)}</b> <span class="muted small">${esc(x.title || '')}</span>
          <div class="small">${esc(x.date)} · ${(x.tx || []).map(tx => `<span class="${tx.code === 'P' ? 'up' : tx.code === 'S' ? 'down' : 'muted'}">${CODES[tx.code] || tx.code} ${num(tx.shares, 0)} acc.${tx.price ? ' a ' + num(tx.price) + ' $' : ''}</span>`).join(', ') || 'sin detalle'}
          ${x.plan ? ' <span class="badge">plan 10b5-1</span>' : ''} · <a href="${esc(x.url)}" class="muted">ver</a></div></div>`).join('')
        : `<div class="muted">${s.foreign ? 'Empresa extranjera: sus directivos no presentan el formulario 4 en EE. UU.' : 'Sin movimientos recientes.'}</div>`}
        <div class="small muted" style="margin-top:6px">Compra/Venta son operaciones en el mercado; las demás suelen ser parte del sueldo.</div></div>
      <div class="card"><h2>Últimas publicaciones oficiales</h2>
        ${(s.filings || []).slice(0, 15).map(x => `<div class="reason"><a href="${esc(x.url)}" style="color:var(--text)"><b>${esc(x.form)}</b> ${esc(FORM_DESC[x.form] || '')}</a><div class="small muted">${esc(x.date)}${x.items ? ' · ' + esc(x.items) : ''}</div></div>`).join('') || '<div class="muted">Ninguna.</div>'}</div>
      <div class="small muted">Datos de SEC EDGAR, actualizados ${esc(sec.updated || '')}.</div>`;
  }
  const FORM_DESC = { '10-K': 'Informe anual', '10-Q': 'Informe trimestral', '8-K': 'Hecho relevante', '20-F': 'Informe anual (extranjera)', '6-K': 'Comunicado (extranjera)', '40-F': 'Informe anual (Canadá)', 'DEF 14A': 'Junta de accionistas', 'S-1': 'Folleto de emisión', 'N-CSR': 'Informe del fondo', 'N-2': 'Folleto del fondo', '424B3': 'Folleto' };

  async function tabFunds(a, body) {
    if (!a.sec) { body.innerHTML = '<div class="card muted">Los informes 13F de los grandes fondos solo incluyen valores cotizados en EE. UU. Para este activo no hay datos.</div>'; return; }
    const sec = await secData();
    const pos = (sec.funds && sec.funds.positions && sec.funds.positions[a.sec]) || [];
    const ST = { nueva: ['Compra nueva', 'up'], aumenta: ['Aumenta', 'up'], reduce: ['Reduce', 'down'], 'vende todo': ['Vende todo', 'down'], mantiene: ['Mantiene', 'muted'] };
    body.innerHTML = `<div class="card"><h2>Grandes fondos con ${esc(a.name)}</h2>
      ${pos.length ? `<div class="scroll"><table><tr><th>Fondo</th><th>Movimiento</th><th>Acciones</th><th>Valor</th></tr>
        ${pos.map(p => `<tr><td>${esc(p.fund)}<div class="small muted">${esc(p.manager || '')}</div></td><td class="${ST[p.status] ? ST[p.status][1] : ''}">${ST[p.status] ? ST[p.status][0] : esc(p.status)}${p.changePct != null && isFinite(p.changePct) ? ' ' + pctS(p.changePct) : ''}</td><td>${big(p.shares)}</td><td>${big(p.value)} $</td></tr>`).join('')}</table></div>`
        : '<div class="muted">Ninguno de los fondos seguidos tiene este valor en su último informe.</div>'}
      <div class="small warn" style="margin-top:8px">⚠️ Pista retrasada, no señal de compra: muestran lo que tenían al cierre del trimestre, no lo que tienen hoy.</div><div class="small muted" style="margin-top:4px">Informes 13F del trimestre ${esc((sec.funds && sec.funds.period) || '')}. Se publican hasta 45 días después del cierre del trimestre, así que reflejan el pasado. Fondos seguidos: ${esc(((sec.funds && sec.funds.tracked) || []).join(', '))}.</div></div>`;
  }

  function renderPosition(a, d) {
    const body = $('#tabBody');
    const P = window.Portfolio;
    const ccy = d ? d.meta.currency || '' : '';
    const price = d ? (d.meta.price || d.c[d.c.length - 1]) : null;
    const pos = P.position(a);
    const rules = a.rules || {};
    const ops = (a.ops || []).slice().sort((x, y) => y.date.localeCompare(x.date));
    const real = pos.qty > 0 && pos.avg > 0 && (costIsReal(a) || ccy === 'EUR'), pl = real && price ? price / pos.avg - 1 : null;
    const avgE = pos.qty > 0 && pos.costEur > 0 ? pos.costEur / pos.qty : null;
    body.innerHTML = `
      <div class="card"><h2>Resumen</h2><div id="fxBox" style="margin-bottom:10px"></div><div class="kv">
        <div><span>Cantidad</span><b>${num(pos.qty, pos.qty % 1 ? 4 : 0)}</b></div>
        <div><span>Precio medio de compra</span><b>${avgE ? num(avgE, 2) + ' €' : pos.avg ? num(pos.avg) + ' ' + esc(ccy) : '–'}</b></div>
        ${real && ccy !== 'EUR' ? `<div><span>Resultado en ${esc(ccy)}</span><b class="${cls(pl)}">${pctS(pl)}</b></div>` : ''}
        <div><span>Pagado en euros</span><b>${pos.costEur ? num(pos.costEur, 2) + ' €' : '–'}</b></div></div>
        ${a.seeded && !ops.length && String(a.seeded).startsWith('exacta') ? `<div class="small muted" style="margin-top:6px">Datos de tu posición en Trade Republic${a.avgEur ? ': precio medio ' + num(a.avgEur, 2) + ' €' : ''}.</div>` : ''}${a.seeded && !ops.length && !String(a.seeded).startsWith('exacta') ? `<div class="small warn" style="margin-top:6px">Posición estimada a partir de tu captura de Trade Republic (${esc(typeof a.seeded === 'string' ? a.seeded : '')}). La cantidad y el precio medio son aproximados; apunta tus operaciones para tener la cifra exacta.</div>` : ''}</div>
      <div class="card"><h2>Mis operaciones</h2>
        ${ops.length ? ops.map(o => `<div class="asset"><div class="grow"><b class="${o.type === 'compra' ? 'up' : 'down'}">${o.type === 'compra' ? 'Compra' : 'Venta'}</b> ${num(o.qty, o.qty % 1 ? 4 : 0)} a ${num(o.price)} ${esc(ccy)}
          <div class="small muted">${esc(o.date)}${o.eur != null ? ' · ' + num(o.eur, 2) + ' €' : ''}</div></div><button class="icon" data-del="${esc(o.id || 'n' + a.ops.indexOf(o))}">✕</button></div>`).join('')
          : `<div class="small muted">Apunta cada compra y venta con lo que pagaste o cobraste en euros (con comisiones). Así se calcula la ganancia real, el efecto de la moneda y la renta.</div>`}
        <h3>Añadir operación</h3>
        <div class="row"><select id="oType" class="grow"><option value="compra">Compra</option><option value="venta">Venta</option></select>
          <input id="oDate" type="date" class="grow" value="${new Date().toISOString().slice(0, 10)}"></div>
        <div class="row"><div class="grow"><label>Cantidad</label><input id="oQty" type="number" inputmode="decimal" step="any"></div>
          <div class="grow"><label>Precio (${esc(ccy)})</label><input id="oPrice" type="number" inputmode="decimal" step="any"></div></div>
        <label>Importe total en euros, con comisiones (lo que ves en el bróker)</label><input id="oEur" type="number" inputmode="decimal" step="any">
        <button class="btn" id="oAdd">Añadir</button></div>
      ${!ops.length ? `<div class="card"><h2>Modo rápido (sin operaciones)</h2>
        <label>Cantidad que tengo</label><input id="pQty" type="number" inputmode="decimal" step="any" value="${a.qty || ''}">
        <label>Precio medio de compra (${esc(ccy)}${a.avgEur && ccy !== 'EUR' ? ', aproximado' : ''})</label><input id="pCost" type="number" inputmode="decimal" step="any" value="${a.cost || ''}">
        <label>Total pagado en euros (opcional, para ver el efecto de la moneda)</label><input id="pCostEur" type="number" inputmode="decimal" step="any" value="${a.costEur || ''}">
        <button class="btn sec" id="pSave">Guardar</button></div>` : ''}
      <div class="card"><h2>Mis reglas</h2><div class="small muted">Te aviso en Cartera y con una notificación en el móvil cuando el precio cruce estos niveles (en ${esc(ccy)}${price ? `; ahora ${num(price)}` : ''}).</div>
        <label>Comprar más si baja de</label><input id="rBuy" type="number" inputmode="decimal" step="any" value="${rules.buyBelow || ''}">
        <label>Precio objetivo para vender</label><input id="rSell" type="number" inputmode="decimal" step="any" value="${rules.sellAbove || ''}">
        <label>Precio de salida (stop) si cae por debajo de</label><input id="rStop" type="number" inputmode="decimal" step="any" value="${rules.stopBelow || ''}">
        <button class="btn sec" id="rSave">Guardar reglas</button></div>
      <div class="card"><h2>Mis notas</h2><textarea id="pNotes" rows="3">${esc(a.notes || '')}</textarea>
        <div class="btns"><button class="btn sec" id="nSave">Guardar notas</button><button class="btn sec" id="pEdit">Editar símbolo y temas</button></div></div>`;
    if (d && pos.qty > 0) {
      snapshot(a).then(sn => {
        const box = $('#fxBox'); if (!box) return;
        if (sn.plEur != null) {
          box.innerHTML = `<div class="kv"><div><span>Valor actual</span><b style="font-size:20px">${num(sn.value, 2)} €</b></div>
            <div><span>Ganancia / pérdida</span><b style="font-size:20px" class="${cls(sn.eurRet)}">${sn.plEur >= 0 ? '+' : ''}${num(sn.plEur, 2)} €</b><div class="small ${cls(sn.eurRet)}">${pctS(sn.eurRet)}</div></div></div>
            ${sn.fxEffect == null || Math.abs(sn.fxEffect) < 0.0005 ? '' : `<div class="small" style="margin-top:6px">Del precio: <span class="${cls(sn.localRet)}">${pctS(sn.localRet)}</span> · De la moneda: <span class="${cls(sn.fxEffect)}">${pctS(sn.fxEffect)}</span> (si el ${esc(ccy)} se debilita frente al euro, pierdes aunque el precio no baje).</div>`}`;
        } else box.innerHTML = `<div><span class="small muted">Valor actual</span><div style="font-size:20px;font-weight:700">${num(sn.value, 2)} €</div></div><div class="small muted">Apunta el importe pagado en euros para ver la ganancia.</div>`;
      }).catch(() => {});
    }
    body.querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
      if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = '¿Borrar?'; return; }
      a.ops = (a.ops || []).filter((o, k) => (o.id || 'n' + k) !== b.dataset.del); persist(); renderPosition(a, d);
    });
    $('#oAdd').onclick = () => {
      const op = { id: 'o' + Date.now(), type: $('#oType').value, date: $('#oDate').value, qty: parseFloat($('#oQty').value), price: parseFloat($('#oPrice').value) };
      const e = parseFloat($('#oEur').value); if (isFinite(e)) op.eur = e;
      if (!op.date || !(op.qty > 0) || !(op.price > 0)) return toast('Faltan fecha, cantidad o precio');
      if (op.type === 'venta' && op.qty > pos.qty + 1e-9) return toast('Vendes más de lo que tienes');
      if (!a.ops || !a.ops.length) { // al pasar a operaciones, la posición rápida se convierte en una compra inicial
        a.ops = [];
        if (a.qty > 0 && a.cost > 0) a.ops.push({ id: 'o0', type: 'compra', date: '2000-01-01', qty: a.qty, price: a.cost, eur: a.costEur || undefined, initial: true });
      }
      a.ops.push(op); persist(); toast('Operación guardada'); renderPosition(a, d);
    };
    if ($('#pSave')) $('#pSave').onclick = () => { const c1 = parseFloat($('#pCost').value) || 0;
      if (Math.abs(c1 - (a.cost || 0)) > 1e-9 * Math.max(1, c1)) { delete a.avgEur; delete a.seeded; } // precio puesto a mano: ya no es una estimación
      a.qty = parseFloat($('#pQty').value) || 0; a.cost = c1; a.costEur = parseFloat($('#pCostEur').value) || 0;
      if (a.avgEur) { if (a.costEur > 0 && a.qty > 0) a.avgEur = a.costEur / a.qty; else delete a.avgEur; } persist(); renderPosition(a, d); toast('Guardado'); };
    $('#rSave').onclick = () => { a.rules = { buyBelow: parseFloat($('#rBuy').value) || null, sellAbove: parseFloat($('#rSell').value) || null, stopBelow: parseFloat($('#rStop').value) || null }; persist(); toast('Reglas guardadas'); };
    $('#nSave').onclick = () => { a.notes = $('#pNotes').value; persist(); toast('Guardado'); };
    $('#pEdit').onclick = () => go('editar', a.id);
  }

  // ---------- Vista: Riesgo y reparto ----------
  function bars(rows, fmt) {
    return rows.map(r => `<div style="margin:6px 0"><div class="row small"><span class="grow">${esc(r.k)}</span><b>${num(r.w * 100, 1)}%</b>${fmt ? `<span class="muted" style="width:70px;text-align:right">${fmt(r.v)}</span>` : ''}</div>
      <div style="height:6px;background:var(--card2);border-radius:4px"><div style="height:6px;width:${(r.w * 100).toFixed(1)}%;background:var(--accent);border-radius:4px"></div></div></div>`).join('');
  }
  /** Pantalla propia para los planes de inversión (también están en Riesgo). */
  async function renderPlansView() {
    $('#title').textContent = 'Mis planes de inversión';
    view.innerHTML = '<div class="card" id="plansCard"><div class="loading">Cargando…</div></div><div class="disclaimer">Orientativo, no es asesoramiento financiero.</div>';
    const snaps = (await Promise.all(assets.map(a => snapshot(a).catch(() => null)))).filter(Boolean);
    if (current.name !== 'planes') return;
    loadPlans(snaps);
  }
  async function renderRisk() {
    $('#title').textContent = 'Reparto y riesgo';
    const P = window.Portfolio;
    view.innerHTML = '<div class="loading">Calculando…</div>';
    const snaps = (await Promise.all(assets.map(a => snapshot(a).catch(() => null)))).filter(Boolean);
    btCache = await backtestData();
    if (current.name !== 'riesgo') return;
    const held = snaps.filter(s => s.value > 0);
    const items = held.map(s => { const m = metaOf(s.a); return { k: s.a.name, name: s.a.name, value: s.value, sector: m.sector, country: m.country, fx: m.fx || s.ccy }; });
    const byAsset = P.allocation(items.map(i => ({ ...i, asset: i.name })), 'asset');
    const bySector = P.allocation(items, 'sector'), byCountry = P.allocation(items, 'country'), byFx = P.allocation(items, 'fx');
    const warns = P.concentrationWarnings(byAsset, bySector, byCountry, byFx);
    // Riesgo por activo con todo el historial semanal.
    const rows = await Promise.all(snaps.map(async s => {
      const w = await yahoo(s.a.yahoo, 'max', '1wk').catch(() => null);
      const dd = w && w.c.length > 10 ? P.maxDrawdown(w.c, w.t) : null;
      return { s, dd, vol: A.volatility(s.d.c, 250, perYear(s.a.yahoo)) };
    }));
    // En euros: así el riesgo incluye lo que se mueve la moneda, que también lo notas.
    const series = {}; let fxMiss = 0; await Promise.all(snaps.map(async s => { series[s.a.id] = await eurSeries(s.d).catch(() => { fxMiss++; return s.d; }); }));
    if (current.name !== 'riesgo') return;
    const aligned = P.alignReturns(series, 365);
    const weights = {}; held.forEach(s => { weights[s.a.id] = s.value; });
    const pr = P.portfolioRisk(weights, aligned);
    // Correlaciones.
    const ids = (held.length >= 2 ? held : snaps).map(s => s.a.id).filter(id => series[id] && series[id].c.length > 60);
    const outR = held.filter(s => !aligned.rets[s.a.id]);
    const name = id => (assets.find(a => a.id === id) || {}).name || id;
    const pairs = [];
    const M = {};
    for (const i of ids) for (const j of ids) {
      if (i >= j) continue;
      const c = P.pairCorrelation(series[i], series[j], 365);
      M[i + '|' + j] = M[j + '|' + i] = c;
      if (c != null) pairs.push({ i, j, c });
    }
    pairs.sort((x, y) => y.c - x.c);
    const short = id => (assets.find(a => a.id === id) || {}).yahoo.replace(/\..*$/, '').replace('-USD', '').slice(0, 5);
    const color = c => c == null ? 'transparent' : c > 0 ? `rgba(239,68,68,${Math.min(1, c) * 0.85})` : `rgba(34,197,94,${Math.min(1, -c) * 0.85})`;
    const total = held.reduce((s, x) => s + x.value, 0);
    const plan = riskPlan(held);
    view.innerHTML = `
      ${held.length ? '<div class="card" id="crisisCard"><h2>Simulador de crisis</h2><div class="muted small">Calculando cómo le habría ido a tu cartera en crisis pasadas…</div></div>' : ''}
      ${plan ? `<div class="card"><h2>Reparto propuesto</h2>
        <div class="pills" style="margin-bottom:6px"><button class="pill ${plan.mode === 'igual' ? 'on' : ''}" data-pm="igual">Mismo peso</button><button class="pill ${plan.mode === 'riesgo' ? 'on' : ''}" data-pm="riesgo">Menos peso a lo que más se mueve</button></div>
        <div class="small muted" style="margin-bottom:8px">${plan.mode === 'igual' ? 'Todos tus activos con el mismo peso: al reequilibrar vendes parte de lo que más ha subido y compras lo que se ha quedado atrás. En la prueba histórica fue lo que más rentabilidad dio.' : 'Cada activo pesa menos cuanto más se mueve, para que ninguno domine las subidas y bajadas. En la prueba histórica dio algo menos de rentabilidad, pero con caídas mucho más pequeñas.'} Topes: ${PLAN_CAPS.asset * 100}% por activo y ${PLAN_CAPS.groups.Cripto * 100}% entre todas las criptos. Solo se avisa cuando un activo se separa bastante (más de un 25% de su peso o 2 puntos).</div>
        ${plan.rows.filter(r => r.out).length ? `<div class="reason warn" style="margin-bottom:6px">${plan.rows.filter(r => r.out).length} activo(s) fuera de su banda: conviene reequilibrar.</div>` : '<div class="reason up" style="margin-bottom:6px">Tu reparto está dentro de las bandas: no hace falta tocar nada.</div>'}
        <div class="scroll"><table style="font-size:12px"><tr><th></th><th>Ahora</th><th>Prop.</th><th>Ajuste</th></tr>
        ${plan.rows.map(r => `<tr><td>${esc(r.name)}${r.out ? ' <span class="warn">●</span>' : ''}</td><td>${num(r.cw * 100, 1)}%</td><td>${num(r.tw * 100, 1)}%</td><td class="${r.out ? (r.diff > 0 ? 'up' : 'down') : 'muted'}">${r.out ? (r.diff > 0 ? '+' : '') + eur(r.eur) : '–'}</td></tr>`).join('')}
        </table></div>
        <div class="small muted" style="margin-top:6px">Consejo: reequilibra sobre todo con el dinero nuevo que metas (comprando lo que está por debajo), porque vender con ganancias paga impuestos en España. Cuánto poner cada mes en cada activo, teniendo en cuenta también la señal de cada uno, lo tienes en «📅 Mis planes» (Cartera). ${plan.test ? esc(plan.test) : ''} No es asesoramiento financiero.</div></div>` : ''}
      ${!held.length ? '<div class="card warn">Aún no has puesto cantidades: el reparto aparecerá cuando apuntes tus compras. El riesgo y la correlación se muestran igualmente.</div>' : ''}
      ${warns.length ? `<div class="card"><h2>Avisos de concentración</h2>${warns.map(w => `<div class="reason warn">${esc(w)}</div>`).join('')}</div>` : held.length ? '<div class="card"><h2>Concentración</h2><div class="small up">Sin concentraciones excesivas.</div></div>' : ''}
      ${held.length ? `${plan ? '' : `<div class="card"><h2>Reparto por activo</h2>${bars(byAsset, eur)}</div>`}
      <div class="card"><h2>Por sector</h2>${bars(bySector)}</div>
      <div class="card"><h2>Por país</h2>${bars(byCountry)}</div>
      <div class="card"><h2>Por moneda real</h2>${bars(byFx)}<div class="small muted">Moneda a la que estás expuesta de verdad, aunque el fondo cotice en dólares.</div></div>` : ''}
      ${pr ? `<div class="card"><h2>Riesgo de tu cartera (último año, con tu reparto actual)</h2><div class="kv">
        <div><span>Volatilidad anual</span><b>${num(pr.vol * 100, 0)}%</b></div>
        <div><span>Máxima caída</span><b class="down">${pctS(pr.maxDD)}</b></div>
        <div><span>Peor día</span><b class="down">${pctS(pr.worstDay)}</b></div>
        <div><span>Un día malo (1 de cada 20)</span><b class="down">${pctS(pr.var95)} ≈ ${eur(pr.var95 * (total - outR.reduce((x, s) => x + s.value, 0)))}</b></div></div>
        <div class="small muted" style="margin-top:6px">${fxMiss ? 'En la moneda de cada activo cuando no se ha podido pasar a euros.' : 'Calculado en euros, así que incluye lo que se mueve la moneda.'}${outR.length ? ` Sin contar ${esc(outR.map(s => s.a.name).join(', '))}: cotiza desde hace menos de un año.` : ''}</div></div>` : ''}
      <div class="card"><h2>Riesgo por activo</h2><div class="scroll"><table><tr><th></th><th>Volat.</th><th>Máx. caída histórica</th><th>Desde máx.</th></tr>
        ${rows.sort((x, y) => (y.vol || 0) - (x.vol || 0)).map(r => `<tr><td>${esc(r.s.a.name)}</td><td>${r.vol == null ? '–' : num(r.vol * 100, 0) + '%'}</td>
          <td class="down">${r.dd ? pctS(r.dd.dd) + ' <span class="muted small">' + new Date(r.dd.troughT * 1000).getFullYear() + '</span>' : '–'}</td><td class="${r.dd && r.dd.current < -0.2 ? 'down' : ''}">${r.dd ? pctS(r.dd.current) : '–'}</td></tr>`).join('')}
        </table></div><div class="small muted" style="margin-top:6px">Volatilidad y caídas en la moneda en que cotiza cada uno. La máxima caída histórica te dice cuánto puede llegar a bajar en una mala racha. Pregúntate si aguantarías esa caída sin vender.</div></div>
      ${ids.length >= 2 ? `<div class="card"><h2>Correlación (último año)</h2>
        <div class="small muted" style="margin-bottom:6px">Cerca de 1 (rojo): se mueven juntos, no diversifican. Cerca de 0 o negativo (verde): se compensan.</div>
        <div class="scroll"><table style="font-size:10px"><tr><th></th>${ids.map(j => `<th style="writing-mode:vertical-rl;text-align:left;padding:2px">${esc(short(j))}</th>`).join('')}</tr>
        ${ids.map(i => `<tr><td style="padding:2px 4px">${esc(short(i))}</td>${ids.map(j => { const c = i === j ? 1 : M[i + '|' + j]; return `<td style="padding:2px;text-align:center;background:${color(c)}">${c == null ? '' : (c * 10).toFixed(0)}</td>`; }).join('')}</tr>`).join('')}
        </table></div><div class="small muted">Valores ×10 (8 = 0,8).</div>
        <h3>Los que más se mueven juntos</h3>${pairs.slice(0, Math.min(5, Math.max(1, pairs.length - 3))).map(p => `<div class="reason">${esc(name(p.i))} y ${esc(name(p.j))}: <b class="${p.c > 0.7 ? 'down' : ''}">${num(p.c, 2)}</b></div>`).join('')}
        ${pairs.length >= 8 ? `<h3>Los que más diversifican</h3>${pairs.slice(-3).reverse().map(p => `<div class="reason">${esc(name(p.i))} y ${esc(name(p.j))}: <b class="up">${num(p.c, 2)}</b></div>`).join('')}` : ''}</div>` : ''}
      <div class="disclaimer">${DISCLAIMER}</div>`;
    view.querySelectorAll('[data-pm]').forEach(b => b.onclick = () => { settings.planMode = b.dataset.pm; save('settings', settings); renderRisk(); });

    loadCrisis(held, total);
  }

  // ---------- Vista: Agenda ----------
  async function renderAgenda() {
    $('#title').textContent = 'Agenda';
    view.innerHTML = '<div class="loading">Buscando fechas…</div>';
    const today = new Date().toISOString().slice(0, 10);
    const limit = new Date(Date.now() + 200 * 86400000).toISOString().slice(0, 10);
    const ev = await assetEvents();
    if (current.name !== 'agenda') return;
    const kev = await keyEvents();
    const held = assets.filter(a => window.Portfolio.position(a).qty > 0);
    const big = kev.filter(e => e.date >= today && e.date <= new Date(Date.now() + 760 * 86400000).toISOString().slice(0, 10))
      .concat(ev.filter(e => e.kind === 'res' && e.a && window.Portfolio.position(e.a).qty > 0 && e.date >= today && e.date <= new Date(Date.now() + 75 * 86400000).toISOString().slice(0, 10))
        .map(e => ({ date: e.date, title: e.label, type: 'resultados', impact: 'alto', approx: e.est, only: e.a })))
      .sort((x, y) => x.date.localeCompare(y.date));
    const near = new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10);
    const chosen = big.filter(e => e.date <= near).slice(0, 8).concat(big.filter(e => e.date > near && (e.type === 'elecciones' || e.type === 'politica')));
    const tipSeen = new Set();
    const keyHtml = chosen.map(e => {
      const tip = tipSeen.has(e.type) ? '' : EVENT_TIPS[e.type] || ''; tipSeen.add(e.type);
      const dt = new Date(e.date + 'T12:00:00');
      const days = Math.round((dt - Date.now()) / 86400000);
      const aff = e.only ? [e.only] : held.filter(a => eventAffects(e, a));
      const affText = (e.themes || []).includes('todos') && !e.only ? 'toda tu cartera' : aff.map(a => a.name).join(', ') || 'ningún activo que tengas ahora';
      return `<div class="signal ${e.impact === 'alto' ? 'r' : 'y'}" style="margin-bottom:8px">
        <div class="row"><b class="grow">${esc(e.title)}</b><span class="badge">${e.impact === 'alto' ? 'impacto alto' : 'impacto medio'}</span></div>
        <div class="small">${dt.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}${e.approx ? ' (aprox.)' : ''} · <b>${days <= 0 ? 'hoy' : days < 60 ? 'en ' + days + ' días' : 'en ' + Math.round(days / 30) + ' meses'}</b></div>
        <div class="small muted" style="margin-top:4px">Afecta a: ${esc(affText)}</div>
        ${tip ? `<div class="small" style="margin-top:4px">💡 ${esc(tip)}</div>` : ''}</div>`;
    }).join('');
    // El calendario no repite lo que ya sale arriba en «Eventos clave» (mismos resultados de tus empresas y bancos centrales del mismo día).
    const keyDays = new Set(chosen.filter(e => !e.only).map(e => e.date)), keyRes = new Set(chosen.filter(e => e.only).map(e => e.date + '|' + e.only.id));
    const up = ev.filter(e => e.date >= today && e.date <= limit && !(e.kind === 'macro' && keyDays.has(e.date)) && !(e.kind === 'res' && e.a && keyRes.has(e.date + '|' + e.a.id))).sort((x, y) => x.date.localeCompare(y.date));
    const icon = { macro: '🏦', res: '📊', div: '💶' };
    let lastMonth = '';
    const td0 = today, sigs = Object.entries(aheadV).map(([sym, v]) => Object.assign({ sym }, v, { list: (v.list || []).filter(e => e.date >= td0 && e.kind === 'res') }))
      .filter(v => v.list.length && Date.now() - v.at < 3 * 86400000).sort((x, y) => x.list[0].date.localeCompare(y.list[0].date));
    const sigHtml = sigs.length ? `<div class="card"><h2>⏳ Señal de compra con una fecha cerca</h2>
      <div class="small muted" style="margin-bottom:6px">Activos con señal de compra que presentan resultados pronto: ese día el precio puede saltar un 5-15%. Para la Fed o el BCE no hace falta vender: mueven el precio, pero sin dirección fija. Si compras para poco tiempo, plantéate vender o poner un precio de salida (stop) antes de esa fecha. A largo plazo no hace falta vender. Toca uno para ver su ficha.</div>
      ${sigs.map(v => `<div class="reason ag-sig" data-id="${esc(v.id || '')}" data-sym="${esc(v.sym)}" data-nm="${esc(v.name)}" style="cursor:pointer">${v.b === 'buy' ? '💰' : '🟢'} <b>${esc(v.name)}</b>: vender antes del <b>${fdS(v.list[0].date)}</b> si compras para poco tiempo (presenta resultados, ${inDays(v.list[0].date)}) ›</div>`).join('')}</div>` : '';
    const sigSym = new Set(sigs.map(v => v.sym));
    view.innerHTML = `${sigHtml}${notifCfg().on && notifCfg().ev ? '<div class="card small">🔔 Te avisaremos en el móvil el día antes de los resultados de tus empresas y de los eventos de impacto alto.</div>' : '<div class="card small muted">🔔 Puedes recibir un aviso el día antes de cada evento importante: actívalo en Ajustes &gt; Notificaciones.</div>'}<div class="card"><h2>⚠️ Eventos clave que pueden mover mucho el precio</h2>${keyHtml || '<div class="muted">Ninguno próximo.</div>'}
      <div class="small muted">Para invertir a largo plazo, lo normal es no vender por un evento concreto, sino evitar comprar justo antes y no tener demasiado peso en un solo activo. La lista se actualiza sin instalar versiones nuevas.</div></div>
      <div class="card"><h2>Resto del calendario (6 meses)</h2>
      ${up.map(e => {
        const dt = new Date(e.date + 'T12:00:00');
        const month = dt.toLocaleDateString('es-ES', { month: 'long', year: 'numeric' });
        const head = month !== lastMonth ? `<h3 style="text-transform:capitalize">${month}</h3>` : '';
        lastMonth = month;
        const days = Math.round((dt - Date.now()) / 86400000);
        return head + `<div class="reason">${icon[e.kind]} <b>${dt.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric' })}</b> ${esc(e.label)}${e.est ? ' <span class="badge">estimada</span>' : ''}${e.a && sigSym.has(e.a.yahoo) && e.kind === 'res' ? ' <span class="badge warn">⏳ señal de compra</span>' : ''} <span class="muted small">${days <= 0 ? 'hoy' : 'en ' + days + ' d'}</span></div>`;
      }).join('') || '<div class="muted">Sin fechas.</div>'}</div>
      <div class="small muted">Las fechas de resultados y dividendos son de Yahoo Finance cuando están disponibles; si no, se estiman a partir de la última presentación. Las de la Fed y el BCE son oficiales. Antes de un resultado o una decisión de tipos el precio suele moverse más de lo normal.</div>`;
    view.querySelectorAll('.ag-sig').forEach(el => el.onclick = () => { if (el.dataset.id) { go('detalle', el.dataset.id); current.tab = 'analisis'; render(); } else openExternal({ name: el.dataset.nm, yahoo: el.dataset.sym }); });
  }
  /** Resultados y dividendos de cada activo (Yahoo, o la SEC si Yahoo no da fecha) y reuniones de bancos centrales. */
  async function assetEvents() {
    const today = new Date().toISOString().slice(0, 10);
    const ev = [];
    (window.MACRO_EVENTS || []).forEach(([dt, label]) => ev.push({ date: dt, label, kind: 'macro' }));
    const sec = await secData().catch(() => null);
    await Promise.all(assets.map(async a => {
      let gotEarnings = false;
      if (!isCrypto(a)) {
        const ys = await yahooSummary(a.yahoo).catch(() => null);
        if (ys && (a.type === 'Acción' || a.type === 'Fondo cotizado')) {
          const ms = nextEarn(ys); if (ms) { ev.push({ date: new Date(ms).toISOString().slice(0, 10), label: `${a.name}: presenta resultados`, kind: 'res', a }); gotEarnings = true; }
        }
        if (ys && ys.exDiv) {
          ev.push({ date: new Date(ys.exDiv * 1000).toISOString().slice(0, 10), label: `${a.name}: fecha ex-dividendo${ys.divYield ? ' (rent. ' + num(ys.divYield * 100, 1) + '%)' : ''}`, kind: 'div', a });
        }
      }
      const s = a.sec && sec && sec.assets && sec.assets[a.sec];
      const es = secEarn(s); if (!gotEarnings && es && a.type !== 'ETF') ev.push({ date: es, label: `${a.name}: resultados (fecha estimada)`, kind: 'res', a, est: true });
      // Dividendos pasados para estimar el siguiente (útil en ETF de distribución).
      const d = await daily(a).catch(() => null);
      if (d && d.div && d.div.length >= 2) {
        const lastD = d.div[d.div.length - 1], prevD = d.div[d.div.length - 2];
        const step = lastD.t - prevD.t;
        const next = new Date((lastD.t + step) * 1000).toISOString().slice(0, 10);
        if (!ev.some(e => e.kind === 'div' && e.a === a && e.date >= today)) ev.push({ date: next, label: `${a.name}: próximo dividendo (estimado, último ${num(lastD.amount, 3)} ${esc(d.meta.currency || '')})`, kind: 'div', a, est: true });
      }
    }));
    return ev;
  }
  /** Lo que se avisa en el móvil: resultados de tus empresas y eventos de impacto alto que te afectan, en las próximas 3 semanas. */
  let evFeedV = load('evFeedV', []);
  let aheadV = load('aheadV', {});
  async function eventFeed() {
    return cached('evfeed:' + assets.length + ':' + Object.keys(aheadV).sort().join(','), 720, async () => {
      const today = new Date().toISOString().slice(0, 10), lim = new Date(Date.now() + 21 * 86400000).toISOString().slice(0, 10);
      const [ev, kev] = await Promise.all([assetEvents(), keyEvents().catch(() => [])]);
      const held = assets.filter(a => { try { return window.Portfolio.position(a).qty > 0; } catch (e) { return false; } });
      const out = [];
      ev.filter(e => e.kind === 'res' && e.a && held.includes(e.a) && e.date >= today && e.date <= lim).forEach(e => out.push({ k: 'res:' + e.a.id + ':' + e.date, date: e.date, id: e.a.id, sym: e.a.yahoo, type: 'res',
        title: `${e.a.name} presenta resultados${e.est ? ' (fecha estimada)' : ''}`, text: 'Ese día y el siguiente el precio suele moverse mucho más de lo normal. Si pensabas comprar, suele ser más prudente esperar a ver los resultados.' }));
      kev.filter(e => e.impact === 'alto' && e.date >= today && e.date <= lim).forEach(e => {
        const aff = held.filter(a => eventAffects(e, a)); if (!aff.length) return;
        out.push({ k: 'ev:' + e.date + ':' + e.title, date: e.date, id: aff.length === 1 ? aff[0].id : null, type: e.type || 'macro', title: e.title,
          text: ((e.themes || []).includes('todos') ? 'Afecta a toda tu cartera. ' : 'Afecta a ' + aff.map(a => a.name).join(', ') + '. ') + 'Puede haber un movimiento brusco, pero sin dirección fija: depende de si la decisión sorprende al mercado. No hace falta vender; si pensabas comprar, puedes esperar a conocerla.' });
      });
      // Activos que tienes con señal de compra y un evento cerca: el aviso del día antes dice que, si compraste para poco tiempo, es el momento de vender.
      held.forEach(a => {
        const v = aheadV[a.yahoo]; if (!v) return;
        (v.list || []).filter(e => e.kind === 'res' && e.date >= today && e.date <= lim).forEach(e => {
          const tip = `${a.name} tiene señal de compra, pero ${e.kind === 'res' ? 'ese día presenta resultados y el precio puede saltar un 5-15%' : e.title + ' suele mover mucho el precio'}. Si compraste para una subida corta, plantéate vender o poner un precio de salida (stop) hoy. Si inviertes a largo plazo, no hace falta vender.`;
          const same = e.kind === 'res' && out.find(o => o.type === 'res' && o.id === a.id && o.date === e.date);
          if (same) { same.title = `${a.name} presenta resultados: vender antes si compraste para poco tiempo`; same.text = tip; same.type = 'vender'; }
          else out.push({ k: 'vd:' + a.id + ':' + e.date, date: e.date, id: a.id, sym: a.yahoo, type: 'vender', title: `${a.name}: vender antes si compraste para poco tiempo`, text: tip });
        });
      });
      return out.sort((x, y) => x.date.localeCompare(y.date));
    });
  }
  function refreshEvents() { return eventFeed().then(f => { evFeedV = f; save('evFeedV', f); syncNotif(); return f; }).catch(() => evFeedV); }
  /** Avisos de precio: entrada recomendada, caída fuerte (stop) u otro precio. Se guardan en la moneda del activo. */
  const palerts = () => settings.priceAlerts || (settings.priceAlerts = []);
  function paHtml(o) {
    if (!(o.pxEur > 0) || !(o.fx > 0)) return '';
    const mk = (what, eurV, below, txt) => {
      const k = what + ':' + o.sym, have = palerts().find(x => x.k === k);
      return have ? `<button class="btn sec pa-on" data-pdel="${esc(k)}">🔔 ${esc(txt)} a ${num(have.eur, 2)} € ✓ <span class="muted">(quitar)</span></button>`
        : `<button class="btn sec" data-pa="${what}" data-sym="${esc(o.sym)}" data-nm="${esc(o.name)}" data-id="${esc(o.id || '')}" data-eur="${eurV}" data-fx="${o.fx}" data-below="${below ? 1 : 0}">🔔 ${esc(txt)} a ${num(eurV, 2)} €</button>`;
    };
    const sd = o.limit > 0 ? -Math.log(o.limit / o.pxEur) / (0.7 * Math.sqrt(5)) : 0;
    const fall = sd > 0 ? o.pxEur * Math.exp(-1.2816 * sd * Math.sqrt(21)) : o.pxEur * 0.9;
    return `<div class="pa">${o.limit > 0 && o.limit < o.pxEur ? mk('entrada', o.limit, true, 'Avísame en la entrada') : ''}${mk('stop', fall, true, 'Avísame si cae fuerte')}</div>`;
  }
  function bindPa(root, after) {
    root.querySelectorAll('[data-pa]').forEach(b => b.onclick = e => {
      e.stopPropagation(); const d = b.dataset, eurV = +d.eur;
      settings.priceAlerts = palerts().filter(x => x.k !== d.pa + ':' + d.sym).concat([{ k: d.pa + ':' + d.sym, what: d.pa, sym: d.sym, name: d.nm, id: d.id || null, eur: eurV, v: eurV / +d.fx, below: d.below === '1', at: Date.now() }]);
      save('settings', settings); syncNotif();
      toast(notifCfg().on ? 'Aviso guardado: te llegará una notificación' : 'Aviso guardado. Activa las notificaciones en Ajustes para recibirlo');
      if (after) after(); else { b.innerHTML = `🔔 Aviso puesto a ${num(eurV, 2)} € ✓`; b.disabled = true; }
    });
    root.querySelectorAll('[data-pdel]').forEach(b => b.onclick = e => { e.stopPropagation(); settings.priceAlerts = palerts().filter(x => x.k !== b.dataset.pdel); save('settings', settings); syncNotif();
      if (after) after(); else { b.innerHTML = 'Aviso quitado'; b.disabled = true; } });
  }
  /** Aviso en la tarjeta si hay resultados pronto (no conviene entrar justo antes). */
  function evWarn(date, est) {
    if (!date) return '';
    const days = Math.round((new Date(date + 'T12:00:00') - Date.now()) / 86400000);
    if (days < 0 || days > 14) return '';
    const dt = new Date(date + 'T12:00:00').toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
    return `<div class="signal y small" style="margin-top:6px">⚠️ <b>Presenta resultados ${days <= 0 ? 'hoy' : days === 1 ? 'mañana' : 'en ' + days + ' días'}</b> (${dt}${est ? ', aprox.' : ''}). Ese día el precio puede moverse un 5-15%. Si quieres comprar, es más prudente esperar a después o entrar con poco.</div>`;
  }

  /** Fechas de los próximos 30 días que pueden mover mucho el precio: resultados, ex-dividendo y eventos de impacto alto que le afectan. */
  async function datesAhead(sym, a) {
    return cached('ahead:' + sym, 360, async () => {
      const today = new Date().toISOString().slice(0, 10), lim = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
      const iso = t => new Date(t * 1000).toISOString().slice(0, 10), out = [];
      const crypto = /-USD$/.test(sym) || (a && isCrypto(a));
      if (!crypto && !/=F$|=X$|^\^/.test(sym)) {
        const ys = await yahooSummary(sym).catch(() => null);
        const t = ys && (ys.earnings || []).find(x => x * 1000 > Date.now() - 86400000);
        if (t) out.push({ date: iso(t), kind: 'res', title: 'presenta resultados' });
        if (ys && ys.exDiv) out.push({ date: iso(ys.exDiv), kind: 'div', title: 'fecha ex-dividendo', y: ys.divYield || null });
      }
      const kev = await keyEvents().catch(() => []);
      kev.filter(e => e.impact === 'alto' && e.date >= today && e.date <= lim && eventAffects(e, a || { themes: crypto ? ['cripto'] : [] })).slice(0, 2)
        .forEach(e => out.push({ date: e.date, kind: 'macro', title: e.title, est: !!e.approx }));
      return out.filter(e => e.date >= today && e.date <= lim).sort((x, y) => x.date.localeCompare(y.date));
    });
  }
  /** Se guarda qué activos tienen señal de compra con una fecha cerca, para enlazar Oportunidades, la ficha y la Agenda. */
  function noteAhead(sym, name, id, b, list) {
    if ((b === 'buy' || b === 'acc') && list && list.some(e => e.kind === 'res')) aheadV[sym] = { name, id: id || null, b, list: list.filter(e => e.kind === 'res'), at: Date.now() };
    else delete aheadV[sym];
    save('aheadV', aheadV);
    clearTimeout(noteAhead.t); noteAhead.t = setTimeout(() => refreshEvents(), 3000); // que el aviso del móvil quede al día
  }
  const fdS = d => new Date(d + 'T12:00:00').toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' });
  const inDays = d => { const n = Math.round((new Date(d + 'T12:00:00') - Date.now()) / 86400000); return n <= 0 ? 'hoy' : n === 1 ? 'mañana' : 'en ' + n + ' días'; };
  /** El aviso, según la señal: con señal de compra, «vender antes de» si se compra para poco tiempo. */
  function beforeHtml(list, b, link = true) {
    if (!list || !list.length) return '';
    const buy = b === 'buy' || b === 'acc';
    const rows = list.map(e => {
      const when = `${fdS(e.date)}${e.est ? ', aprox.' : ''}`;
      if (e.kind === 'div') return `<div style="margin-top:4px">💶 <b>Ex-dividendo el ${when}</b> (${inDays(e.date)})${e.y ? `, rentabilidad ${num(e.y * 100, 1)}%` : ''}. Ese día el precio baja lo que paga el dividendo: no es una pérdida, porque te lo ingresan (aunque tributa). Para cobrarlo hay que tener las acciones antes de esa fecha. Vender antes no te ahorra nada.</div>`;
      if (e.kind === 'macro') return `<div style="margin-top:4px">⚠️ <b>Posible movimiento brusco el ${when}</b> (${inDays(e.date)}): ${esc(e.title)}. No suele caer por sí solo: la dirección no es fija y depende de si la decisión sorprende al mercado (lo esperado mueve poco). A largo plazo no hace falta hacer nada.</div>`;
      const why = 'presenta resultados, y ese día el precio puede saltar un 5-15% en cualquier sentido';
      return buy ? `<div style="margin-top:4px">⏳ <b>Vender antes del ${when} si compras para poco tiempo</b> (${inDays(e.date)}): ${why}. La señal de compra mira a meses vista. Si buscas una subida corta, plantéate vender o poner un precio de salida (stop) antes de esa fecha. Si aún no has comprado, puedes esperar a después o entrar con poco. Si inviertes a largo plazo, no hace falta vender.</div>`
        : `<div style="margin-top:4px">📅 <b>${when}</b> (${inDays(e.date)}): ${why}. Evita comprar justo antes.</div>`;
    }).join('');
    return `<div class="signal y small" style="margin-top:6px">${rows}${link ? '<button class="btn sec" data-go="agenda" style="margin-top:6px">📅 Ver en la Agenda</button>' : ''}</div>`;
  }
  // Enlaces a otra pestaña desde cualquier tarjeta (por ejemplo, «Ver en la Agenda»).
  document.addEventListener('click', e => { const g = e.target.closest && e.target.closest('[data-go]'); if (!g) return; e.stopPropagation(); e.preventDefault(); stack.length = 0; current = { name: g.dataset.go }; render(); }, true);

  // ---------- Vista: Renta ----------
  const manualSales = () => settings.manualSales || [];
  /** Ventas que la app sabe que hiciste (posición puesta a 0 o activo quitado) pero sin importes: el resumen fiscal está incompleto. */
  const missingSales = y => (settings.soldNoOps || []).filter(x => (+String(x.date || '').slice(0, 4) || y) === y);
  function noteSold(a, date) {
    const L = settings.soldNoOps || (settings.soldNoOps = []); if (L.some(x => x.name === a.name) || manualSales().some(x => x.name === a.name)) return;
    L.push({ id: a.id, name: a.name, date: date === null ? null : /^\d{4}-\d\d-\d\d$/.test(date || '') ? date : isoDay(new Date()) }); save('settings', settings);
  }
  // Posiciones importadas a 0 en versiones anteriores: se vendieron, pero no consta por cuánto.
  assets.forEach(a => { const m = /^exacta ?(\d{4}-\d\d-\d\d)?/.exec(String(a.seeded || '')); if (m && !(a.qty > 0) && !(a.ops && a.ops.length)) noteSold(a, m[1] || null); });
  function renderTax() {
    $('#title').textContent = 'Renta y plusvalías';
    const P = window.Portfolio;
    const all = [];
    assets.forEach(a => P.position(a).realized.forEach(r => all.push({ a, ...r })));
    manualSales().forEach((m, k) => all.push({ a: { name: m.name, type: m.crypto ? 'Cripto' : '' }, date: m.date, year: +m.date.slice(0, 4), qty: null, proceedsEur: m.got, costEur: m.paid, gainEur: m.got - m.paid, manual: k }));
    const years = [...new Set(all.map(r => r.year))].sort((x, y) => y - x);
    const yr = current.year || years[0] || new Date().getFullYear(), miss = missingSales(yr);
    const rows = all.filter(r => r.year === yr).sort((x, y) => x.date.localeCompare(y.date));
    const known = rows.filter(r => r.gainEur != null);
    const gains = known.filter(r => r.gainEur > 0).reduce((s, r) => s + r.gainEur, 0);
    const losses = known.filter(r => r.gainEur < 0 && !r.washRisk).reduce((s, r) => s + r.gainEur, 0);
    const blocked = known.filter(r => r.gainEur < 0 && r.washRisk).reduce((s, r) => s + r.gainEur, 0);
    const net = gains + losses;
    const tax = P.savingsTax(net);
    const csv = ['Activo;Fecha venta;Cantidad;Valor transmisión €;Valor adquisición €;Ganancia/pérdida €']
      .concat(rows.map(r => [r.a.name, r.date, r.qty ?? '', r.proceedsEur ?? '', r.costEur != null ? r.costEur.toFixed(2) : '', r.gainEur != null ? r.gainEur.toFixed(2) : ''].join(';'))).join('\n');
    view.innerHTML = `
      <div class="pills">${(years.length ? years : [yr]).map(y => `<button class="pill ${y === yr ? 'on' : ''}" data-y="${y}">${y}</button>`).join('')}</div>
      <div class="card"><h2>Resumen ${yr}</h2><div class="kv">
        <div><span>Ganancias</span><b class="up">${eur(gains)}</b></div>
        <div><span>Pérdidas compensables</span><b class="down">${eur(losses)}</b></div>
        <div><span>Saldo neto</span><b class="${cls(net)}">${eur(net)}</b></div>
        <div><span>Impuesto estimado</span><b>${eur(tax)}</b></div></div>
        ${miss.length ? `<div class="small warn" style="margin-top:8px">⚠️ Resumen incompleto: falta apuntar la venta de ${esc(miss.map(m => m.name).join(', '))}. Añádela abajo, en «Apuntar una venta», con los importes que ves en Trade Republic.</div>` : ''}
        ${blocked ? `<div class="small warn" style="margin-top:8px">${eur(blocked)} de pérdidas no se pueden compensar todavía por la regla de los 2 meses (recompraste el mismo valor 2 meses antes o después). Se podrán usar cuando vendas esas acciones recompradas.</div>` : ''}
        ${net < 0 ? '<div class="small muted" style="margin-top:6px">Un saldo negativo se puede compensar con ganancias de los 4 años siguientes (y hasta un 25% con rendimientos como dividendos o intereses).</div>' : ''}
        <div class="small muted" style="margin-top:6px">Tramos del ahorro: 19% hasta 6.000 €, 21% hasta 50.000 €, 23% hasta 200.000 €, 27% hasta 300.000 €, 30% el resto. Se calcula por FIFO (primero en entrar, primero en salir), como exige Hacienda.</div></div>
      <div class="card"><h2>Ventas de ${yr}</h2>
        ${rows.length ? rows.map(r => `<div class="reason"><b>${esc(r.a.name)}</b> <span class="muted small">${esc(r.date)}</span><div class="small">
          ${r.qty != null ? `Vendes ${num(r.qty, r.qty % 1 ? 4 : 0)} · ` : ''}cobras ${r.proceedsEur != null ? eur(r.proceedsEur) : '?'} · te costaron ${r.costEur != null ? eur(r.costEur) : '?'} ·
          <b class="${cls(r.gainEur)}">${r.gainEur != null ? (r.gainEur >= 0 ? '+' : '') + eur(r.gainEur) : 'falta el importe en euros'}</b>
          ${r.washRisk ? ' <span class="badge">regla 2 meses</span>' : ''}${r.oversold ? ' <span class="badge">vendes más de lo apuntado</span>' : ''}${isCrypto(r.a) ? ' <span class="badge">cripto</span>' : ''}${r.manual != null ? ` <button class="icon" data-msdel="${r.manual}">✕</button>` : ''}</div></div>`).join('')
          : `<div class="muted">${miss.length ? 'Todavía no hay ninguna apuntada.' : 'No hay ventas apuntadas este año.'}</div>`}</div>
      <div class="card"><h2>Apuntar una venta</h2><div class="small muted">Para ventas que hiciste sin apuntarlas en la app. Si todavía tienes el activo, apúntala mejor en su ficha, en «Mi posición».</div>
        <label>Activo</label><input id="msName" value="${esc(miss[0] ? miss[0].name : '')}">
        <label>Fecha de la venta</label><input id="msDate" type="date" value="${esc(miss[0] && miss[0].date || isoDay(new Date()))}">
        <div class="row"><div class="grow"><label>Cobrado (€)</label><input id="msGot" type="number" inputmode="decimal" step="any"></div><div class="grow"><label>Te costó (€)</label><input id="msPaid" type="number" inputmode="decimal" step="any"></div></div>
        <button class="btn sec" id="msAdd">Guardar venta</button></div>
      <div class="card"><h2>Para el borrador de la renta</h2><div class="small muted">Copia esta tabla; tiene los datos que pide la declaración por cada venta.</div><textarea rows="5" readonly>${esc(csv)}</textarea></div>
      <div class="disclaimer">Estimación orientativa. No incluye dividendos, intereses ni otras rentas del ahorro, ni deducciones. Las criptomonedas también tributan por FIFO; las permutas entre criptos también generan ganancia o pérdida. Consúltalo con un asesor fiscal o con el borrador de Hacienda.</div>`;
    $('#msAdd').onclick = () => { const m = { name: $('#msName').value.trim(), date: $('#msDate').value, got: parseFloat($('#msGot').value), paid: parseFloat($('#msPaid').value) };
      if (!m.name || !m.date || !(m.got >= 0) || !(m.paid >= 0)) return toast('Faltan el nombre, la fecha o los importes');
      const a = assets.find(x => x.name === m.name); m.crypto = a ? isCrypto(a) : false;
      settings.manualSales = manualSales().concat([m]); settings.soldNoOps = (settings.soldNoOps || []).filter(x => x.name !== m.name);
      save('settings', settings); toast('Venta guardada'); current.year = +m.date.slice(0, 4); renderTax(); };
    view.querySelectorAll('[data-msdel]').forEach(b => b.onclick = () => { if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = '¿Borrar?'; return; } settings.manualSales = manualSales().filter((_, k) => k !== +b.dataset.msdel); save('settings', settings); renderTax(); });
    view.querySelectorAll('[data-y]').forEach(b => b.onclick = () => { current.year = +b.dataset.y; renderTax(); });
    if (yr === new Date().getFullYear()) yearEndTax().then(t => { if (current.name === 'renta') view.insertAdjacentHTML('afterbegin', yearEndCard(t)); }).catch(() => {});
  }

  // ---------- Simulador de crisis ----------
  const CRISES = [
    ['Crisis financiera 2008', '2007-10-09', '2009-03-09', 'Quiebra de Lehman Brothers y crisis bancaria mundial.'],
    ['Caída de finales de 2018', '2018-09-20', '2018-12-24', 'Subidas de tipos de la Fed y guerra comercial con China.'],
    ['Pandemia 2020', '2020-02-19', '2020-03-23', 'Confinamientos por la COVID-19: la caída más rápida de la historia.'],
    ['Inflación y tipos 2022', '2022-01-03', '2022-10-12', 'Inflación alta, subidas de tipos y caída de tecnológicas y criptos.'],
    ['Invierno cripto 2018', '2018-01-06', '2018-12-15', 'Pinchazo de la burbuja de las criptomonedas de 2017.']
  ];
  async function loadCrisis(held, total) {
    const card = $('#crisisCard'); if (!card || !held.length) return;
    const P = window.Portfolio;
    const spx = await yahoo('^GSPC', 'max', '1wk').catch(() => null);
    const btcA = assets.find(a => a.id === 'btc');
    const btc = await yahoo(btcA ? btcA.yahoo : 'BTC-USD', 'max', '1wk').catch(() => null);
    const day = s => Date.parse(s + 'T00:00:00Z') / 1000;
    // Peor caída dentro de la ventana, desde el precio del inicio.
    const drop = (w, a0, a1) => {
      if (!w || !w.t.length || w.t[0] > a0 + 8 * 86400) return null;
      let i0 = 0; while (i0 + 1 < w.t.length && w.t[i0 + 1] <= a0) i0++;
      let lo = w.c[i0]; for (let i = i0; i < w.t.length && w.t[i] <= a1 + 7 * 86400; i++) lo = Math.min(lo, w.c[i]);
      return lo / w.c[i0] - 1;
    };
    const months = (w, a0, a1) => { // meses hasta recuperar el nivel del inicio
      if (!w || !w.t.length || w.t[0] > a0 + 8 * 86400) return null; let i0 = 0; while (i0 + 1 < w.t.length && w.t[i0 + 1] <= a0) i0++;
      for (let i = i0 + 1; i < w.t.length; i++) if (w.t[i] > a1 && w.c[i] >= w.c[i0]) return Math.round((w.t[i] - w.t[i0]) / 2629800);
      return null;
    };
    const vol = w => { if (!w || w.c.length < 30) return null; const r = A.priceRanges(w, w.c[w.c.length - 1]); return r ? r[0].volYear : null; };
    const ws = {}; await Promise.all(held.map(async s => { ws[s.a.id] = await yahoo(s.a.yahoo, 'max', '1wk').catch(() => null); }));
    const vSpx = vol(spx), vBtc = vol(btc);
    const res = CRISES.map(([name, d0, d1, why]) => {
      const a0 = day(d0), a1 = day(d1);
      const mkt = drop(spx, a0, a1), mktB = drop(btc, a0, a1);
      let loss = 0, est = 0, worst = null;
      const items = held.map(s => {
        let d = drop(ws[s.a.id], a0, a1), estimated = false;
        if (d == null) { // sin historial: se estima con el mercado de referencia y su volatilidad relativa
          const v = vol(ws[s.a.id]);
          if (isCrypto(s.a) && mktB != null) d = Math.max(-0.95, mktB * (v && vBtc ? v / vBtc : 1));
          else if (mkt != null) d = Math.max(-0.95, mkt * (v && vSpx ? Math.min(3, v / vSpx) : 1.5));
          estimated = true;
        }
        if (d == null) return null;
        loss += s.value * d; if (estimated) est += s.value;
        if (!worst || d < worst.d) worst = { name: s.a.name, d };
        return { d, estimated };
      });
      if (!items.some(Boolean)) return null;
      return { name, why, d0, d1, mkt, loss, pct: total ? loss / total : null, estShare: total ? est / total : 0, worst, rec: months(spx, a0, a1) };
    }).filter(Boolean);
    if (!res.length) { card.innerHTML = '<h2>Simulador de crisis</h2><div class="muted small">No se ha podido descargar el historial del mercado. Prueba más tarde.</div>'; return; }
    card.innerHTML = `<h2>Simulador de crisis</h2><div class="small muted" style="margin-bottom:8px">Cuánto habría caído tu cartera actual (${eur(total)}) en el peor momento de cada crisis. Para los activos que aún no existían se estima a partir del mercado y de lo que se mueve cada uno.</div>
      ${res.map(r => `<div style="margin:10px 0"><div class="row"><b class="grow">${esc(r.name)}</b><b class="down">${r.pct != null ? pctS(r.pct) : '–'} · ${eur(r.loss)}</b></div>
        <div style="height:8px;border-radius:5px;background:var(--card2);margin:5px 0"><div style="height:8px;border-radius:5px;width:${Math.min(100, Math.abs((r.pct || 0) * 100)).toFixed(0)}%;background:var(--down)"></div></div>
        <div class="small muted">${esc(r.why)} S&P 500: ${r.mkt != null ? pctS(r.mkt) : '–'}${r.rec ? `, tardó ${r.rec} meses en recuperarse` : ''}. Lo que más habría caído: ${r.worst ? esc(r.worst.name) + ' (' + pctS(r.worst.d) + ')' : '–'}.${r.estShare > 0.05 ? ` Un ${num(r.estShare * 100, 0)}% de la cartera es estimado.` : ''}</div></div>`).join('')}
      <div class="small muted">Supone que todo toca fondo a la vez, así que es el peor caso. No incluye el efecto del euro. Pregúntate si aguantarías esa caída sin vender: quien vende en el fondo convierte la caída en pérdida real.</div>`;
  }

  // ---------- Oportunidades de compra ----------
  // La prueba histórica dice que la señal sola apenas acierta la dirección, pero que comprar lo que se ha quedado
  // por debajo del reparto propuesto (rebalancear con dinero nuevo) sí mejoró el resultado y redujo caídas.
  // Por eso la lista combina: hueco en el reparto (lo que más pesa), la señal de la app y si la señal ha funcionado antes en ese activo.
  /** Precio de entrada y hasta dónde podría llegar: rango de 8 de cada 10 casos según lo que se mueve el activo y, si hay historial, lo que pasó tras esta misma señal. */
  /** Con qué frecuencia terminó más alto que al empezar, a 1, 3 y 12 meses, en los últimos ~10 años de este activo (datos mensuales). */
  async function upProbs(sym) {
    return cached('pu3:' + sym, 720, async () => {
      const d = await yahoo(sym, '10y', '1mo');
      const c = (d.c || []).filter(x => x > 0);
      if (c.length < 24) return null;
      const f = h => { let up = 0, n = 0; for (let i = 0; i + h < c.length; i++) { n++; if (c[i + h] > c[i]) up++; } return n >= 12 ? { up: up / n, n } : null; };
      const r12 = []; for (let i = 0; i + 12 < c.length; i++) r12.push(c[i + 12] / c[i] - 1);
      r12.sort((x, y) => x - y);
      return { m1: f(1), m3: f(3), y1: f(12), yrs: Math.round(c.length / 12), y1med: r12.length >= 12 ? r12[Math.floor(r12.length / 2)] : null, r12: r12.length >= 12 ? r12.map(x => Math.round(x * 1000) / 1000) : null };
    });
  }
  // ---------- Previsión a 1 año ----------
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const Phi = z => { const t = 1 / (1 + 0.2316419 * Math.abs(z)), d = 0.3989423 * Math.exp(-z * z / 2), p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; };
  /**
   * Subida esperada a 1 año con lo que se sabe hoy. Se suman:
   *  · largo plazo: lo que suele dar este tipo de activo, con un poco de su propio historial;
   *  · analistas: su precio objetivo, rebajado porque suelen ser optimistas (pesa más cuantos más analistas haya);
   *  · valoración: si el PER está por encima o por debajo de su propia media de años anteriores;
   *  · previsiones de beneficio: si los analistas las están subiendo o bajando (últimas 4 semanas);
   *  · el resto de la señal de la app: tendencia, noticias, sentimiento, directivos, grandes fondos, geopolítica y mercado.
   * Además dice lo segura que es: si esas fuentes apuntan al mismo lado o se contradicen.
   */
  function forecast(o) {
    const { sym, ev, extra, pr } = o;
    const vol = clamp(o.vol || 0.3, 0.08, 1.5);
    const ys = extra && extra.summary, val = extra && extra.valuation, ld = extra && extra.leading;
    const an = ys && ys.targetPrice && o.pxN ? ys.targetPrice / o.pxN - 1 : null, nAn = ys && ys.analysts || null;
    const tA = ((assets.find(a => a.yahoo === sym) || {}).type || '') + ' ' + (o.tag || '');
    const kindA = /-USD$/.test(sym) || /Cripto/i.test(tA) ? 'cripto' : /=F$/.test(sym) || /Materia/i.test(tA) ? 'materia' : /ETF|Índice|Fondo/i.test(tA) ? 'etf' : 'accion';
    const base = { cripto: 0.05, materia: 0.04, etf: 0.07, accion: 0.07 }[kindA];
    const hist = pr && pr.y1med != null ? clamp(pr.y1med, -0.15, 0.25) : null;
    const longRun = hist != null ? 0.75 * base + 0.25 * hist : base;
    const wA = an == null ? 0 : nAn >= 5 ? 0.6 : nAn >= 2 ? 0.45 : 0.35;
    const anPart = an != null ? 0.6 * clamp(an, -0.5, 0.6) : 0;
    const core = wA * anPart + (1 - wA) * longRun;
    // Valoración frente a su propia historia: un PER un 50% por encima de su media resta unos 5 puntos (y al revés).
    let vAdj = null, vText = null;
    if (val && val.eps != null && val.eps <= 0) { vAdj = -0.01; vText = 'pierde dinero (sin PER)'; }
    else if (val && val.pe > 0 && val.medianPe > 0) { const ratio = val.pe / val.medianPe; vAdj = clamp(-0.05 * Math.log(ratio) / Math.log(1.5), -0.05, 0.05);
      vText = `PER ${num(val.pe, 0)} frente a ${num(val.medianPe, 0)} de media: ${ratio > 1.1 ? 'cara' : ratio < 0.9 ? 'barata' : 'en su precio habitual'}`; }
    else if (val && val.pe > 0 && val.fpe > 0) { const g = val.pe / val.fpe - 1; vAdj = clamp(0.03 * g, -0.02, 0.02); vText = `PER ${num(val.pe, 0)} hoy y ${num(val.fpe, 0)} con los beneficios previstos (sin historia para comparar)`; }
    // Tendencia de las previsiones de beneficio de los analistas.
    let rAdj = null, rText = null;
    if (ld && ld.revUp != null && (ld.revUp + (ld.revDown || 0)) >= 2) { const up = ld.revUp, dn = ld.revDown || 0; rAdj = 0.03 * (up - dn) / (up + dn); rText = `${up} suben y ${dn} bajan sus previsiones de beneficio`; }
    // El resto de la señal, sin valoración ni analistas (ya cuentan arriba) para no contarlos dos veces.
    const reasons = ev && ev.reasons || [];
    const sc = ev ? ev.score - reasons.filter(x => x.cat === 'valoracion' || x.cat === 'analistas').reduce((a, x) => a + x.pts, 0) : (o.score || 0);
    const sAdj = 0.05 * clamp(sc / 4, -1, 1);
    const exp = core + (vAdj || 0) + (rAdj || 0) + sAdj;
    const m = Math.log(1 + exp), lo = Math.exp(m - 1.2816 * vol) - 1, hi = Math.exp(m + 1.2816 * vol) - 1;
    const pUp = Phi(m / vol), pAn = an != null ? 1 - Phi((Math.log(1 + an) - m) / vol) : null;
    // Seguridad: cuántas fuentes apuntan al mismo lado (frente a lo normal a largo plazo), cuántos analistas hay y cuánto oscila.
    const votes = [an != null ? anPart - longRun : null, vAdj, rAdj, Math.abs(sAdj) > 0.004 ? sAdj : null, hist != null ? hist - base : null].filter(x => x != null && Math.abs(x) > 0.004);
    const pos = votes.filter(x => x > 0).length, neg = votes.length - pos, agree = votes.length ? Math.max(pos, neg) / votes.length : 0;
    let pts = 0;
    if (votes.length >= 3) pts++; if (agree >= 0.75 && votes.length >= 2) pts++; if (nAn >= 5) pts++; if (vol < 0.35) pts++;
    if (votes.length >= 2 && agree < 0.6) pts--; if (ys && ys.targetClash) pts--;
    const level = pts >= 3 ? 'alta' : pts >= 2 ? 'media' : 'baja';
    const why = [votes.length ? `${Math.max(pos, neg)} de ${votes.length} fuentes ${pos >= neg ? 'a favor' : 'en contra'}` : 'pocas fuentes',
      nAn ? `${nAn} analistas` : 'sin analistas', vol < 0.25 ? 'oscila poco' : vol < 0.45 ? 'oscila bastante' : 'oscila mucho'].join(' · ');
    const kindName = { cripto: 'la cripto', materia: 'las materias primas', etf: 'fondos así', accion: 'la bolsa' }[kindA];
    const sgn = x => `${x >= 0 ? '+' : ''}${num(x * 100, 1)}`;
    const parts = [
      `largo plazo ${pctS(longRun)} (media de ${kindName}${hist != null ? ' y su historial' : ''})`,
      an != null ? `analistas ${pctS(an)}${nAn ? ` (${nAn})` : ''}, rebajado y con peso ${Math.round(wA * 100)}%${ys.targetNote ? ` (${ys.targetNote})` : ''}` : 'sin objetivo de analistas',
      vText ? `valoración ${sgn(vAdj)} puntos: ${vText}` : 'sin datos de valoración',
      rText ? `previsiones de beneficio ${sgn(rAdj)} puntos: ${rText}` : null,
      `resto de la señal ${sgn(sAdj)} puntos`].filter(Boolean);
    return { exp, lo, hi, pUp, an, nAn, pAn, vol, parts, safety: { level, why, votes: votes.length, agree }, hmed: pr && pr.y1med, yrs: pr && pr.yrs };
  }

  /** Lo que se mueve un activo en un año, para el rango de la previsión: volatilidad semanal de 3 años ampliada como en la prueba
   *  histórica (a 12 meses hizo falta 1,45 en vez de 1,28 para acertar el 80%). La de los últimos 60 días se dispara tras unas
   *  semanas agitadas y daba años «buenos» y «malos» exagerados: solo se usa si el activo lleva poco cotizando. */
  async function yearVol(sym, sdD) {
    const w = await yahoo(sym, 'max', '1wk').catch(() => null), r = w && w.c.length ? A.priceRanges(w, w.c[w.c.length - 1]) : null;
    return r ? r[0].volYear * 1.45 / 1.2816 : (sdD || 0.02) * Math.sqrt(perYear(sym));
  }
  /** Registro de previsiones para comprobar después cuánto acierta (se guarda en el móvil, una por activo y semana). */
  function fcRecord(sym, name, pxN, f) {
    if (!(pxN > 0) || !f) return;
    const log = load('fcLog', []), today = new Date().toISOString().slice(0, 10);
    const last = log.filter(x => x.s === sym).pop();
    if (last && (Date.parse(today) - Date.parse(last.d)) / 86400000 < 7) return;
    log.push({ s: sym, n: name, d: today, p: +pxN.toPrecision(6), e: Math.round(f.exp * 1000) / 1000, v: Math.round(f.vol * 1000) / 1000, sf: f.safety.level });
    save('fcLog', log.slice(-3000));
  }
  /** Compara las previsiones guardadas con el precio real 1, 3, 6 y 12 meses después. */
  async function fcCheck(onlySym) {
    const log = load('fcLog', []).filter(x => !onlySym || x.s === onlySym);
    const H = [[1, 30], [3, 91], [6, 182], [12, 365]];
    const now = Date.now(), old = log.filter(x => now - Date.parse(x.d) >= 30 * 86400000);
    const first = log.length ? log.reduce((a, x) => x.d < a ? x.d : a, log[0].d) : null;
    const res = { total: log.length, first, by: {} };
    if (!old.length) return res;
    const syms = [...new Set(old.map(x => x.s))].slice(0, 40);
    const series = {};
    await Promise.all(syms.map(async s => { series[s] = await yahoo(s, '2y', '1d').catch(() => null); }));
    for (const [mo, days] of H) {
      const rows = [];
      old.forEach(x => {
        const t0 = Date.parse(x.d) / 1000, t1 = t0 + days * 86400, d = series[x.s];
        if (!d || t1 * 1000 > now) return;
        let px = null; for (let i = 0; i < d.t.length; i++) { if (d.t[i] <= t1) px = d.c[i]; else break; }
        if (!(px > 0)) return;
        const act = px / x.p - 1, f = mo / 12, m = Math.log(1 + x.e) * f, sd = x.v * Math.sqrt(f);
        const lo = Math.exp(m - 1.2816 * sd) - 1, hi = Math.exp(m + 1.2816 * sd) - 1;
        rows.push({ act, exp: Math.exp(m) - 1, inBand: act >= lo && act <= hi, dirOk: (act > 0) === (x.e > 0), e: x.e, sf: x.sf });
      });
      if (!rows.length) continue;
      const avg = k => rows.reduce((a, r) => a + r[k], 0) / rows.length;
      const srt = rows.slice().sort((a, b) => b.e - a.e), h = Math.floor(srt.length / 2);
      const top = h >= 3 ? srt.slice(0, h).reduce((a, r) => a + r.act, 0) / h : null, bot = h >= 3 ? srt.slice(-h).reduce((a, r) => a + r.act, 0) / h : null;
      res.by[mo] = { n: rows.length, inBand: avg('inBand'), dirOk: avg('dirOk'), act: avg('act'), exp: avg('exp'), top, bot };
    }
    return res;
  }
  function fcCheckHtml(r, one) {
    if (!r || !r.total) return `<div class="small muted">Aún no hay previsiones guardadas. Desde hoy se guarda una por activo cada semana para comprobar después cuánto acierta.</div>`;
    const ks = Object.keys(r.by);
    if (!ks.length) { const dt = new Date(Date.parse(r.first) + 30 * 86400000).toLocaleDateString('es-ES', { day: 'numeric', month: 'long' });
      return `<div class="small muted">${r.total} ${r.total === 1 ? 'previsión guardada' : 'previsiones guardadas'} desde el ${new Date(r.first + 'T12:00').toLocaleDateString('es-ES', { day: 'numeric', month: 'long' })}. La primera comprobación será hacia el ${dt} (al mes), y la de verdad a 1 año. Hasta entonces, tómala con prudencia.</div>`; }
    const P = v => Math.round(v * 100) + '%';
    return `<div class="small">${ks.map(k => { const b = r.by[k];
      return `<div style="margin-top:4px"><b>A ${k} ${k === '1' ? 'mes' : 'meses'}</b> (${b.n} ${b.n === 1 ? 'previsión' : 'previsiones'}): acabó dentro del rango previsto el <b class="${b.inBand >= 0.7 ? 'up' : b.inBand >= 0.5 ? 'warn' : 'down'}">${P(b.inBand)}</b> de las veces (objetivo 80%) · acertó si subía o bajaba el <b>${P(b.dirOk)}</b> · de media se esperaba ${pctS(b.exp)} y fue ${pctS(b.act)}${b.top != null && !one ? ` · las que más prometían dieron ${pctS(b.top)} y las que menos ${pctS(b.bot)} ${b.top > b.bot ? '(ordena bien)' : '(aún no ordena bien)'}` : ''}.</div>`; }).join('')}
      <div class="muted" style="margin-top:4px">Previsiones de semanas seguidas del mismo activo se parecen entre sí, así que con pocos meses de registro la cifra todavía puede cambiar mucho.</div></div>`;
  }
  /** Bloque de la previsión para la ficha del activo. */
  function forecastCardHtml(f, chk) {
    const P = v => Math.round(v * 100) + '%';
    return `<div class="card"><h2>🔮 Previsión a 1 año</h2>
      <div>Subida esperada: <b class="${f.exp >= 0 ? 'up' : 'down'}" style="font-size:18px">${pctS(f.exp)}</b> <span class="badge ${f.safety.level === 'alta' ? 'up' : f.safety.level === 'media' ? 'warn' : 'down'}">seguridad ${f.safety.level}</span></div>
      <div class="small muted" style="margin:2px 0 6px">${esc(f.safety.why)}</div>
      <div class="tc-prob"><div class="g" style="width:${P(f.pUp)}">${f.pUp >= 0.18 ? 'gana ' + P(f.pUp) : ''}</div><div class="r" style="width:${P(1 - f.pUp)}">${1 - f.pUp >= 0.18 ? 'pierde ' + P(1 - f.pUp) : ''}</div></div>
      <div class="row small" style="justify-content:space-between;margin-top:4px"><span class="down">año malo ${pctS(f.lo)}</span><span class="up">año bueno ${pctS(f.hi)}</span></div>
      <div class="small muted" style="margin-top:2px">8 de cada 10 veces acabaría entre el año malo y el año bueno.${f.an != null ? ` Llegar al objetivo de los analistas (${pctS(f.an)}): ${P(f.pAn)}.` : ''}</div>
      <div class="small" style="margin-top:6px"><b>De dónde sale:</b><ul class="small" style="margin:2px 0 0 16px;padding:0">${f.parts.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>
      <div class="small" style="margin-top:6px"><b>📏 ¿Cuánto ha acertado en este activo?</b>${fcCheckHtml(chk, true)}</div>
      <div class="small muted" style="margin-top:4px">Estimación orientativa, no una garantía.</div></div>`;
  }

  /** Qué empuja a favor y en contra, y qué tipos de datos se han podido revisar. */
  function factorsHtml(ev, extra) {
    if (!ev) return '<div class="small muted" style="margin-top:4px">Solo se ha revisado el precio (no entró en el análisis a fondo).</div>';
    const rs = (ev.reasons || []).filter(r => r.pts);
    const pro = rs.filter(r => r.pts > 0).sort((x, y) => y.pts - x.pts).slice(0, 3), con = rs.filter(r => r.pts < 0).sort((x, y) => x.pts - y.pts).slice(0, 3);
    const e = extra || {}, has = [
      ['Gráfica', true], ['Noticias' + (e.news && e.news.length ? ` (${e.news.length})` : ''), !!(e.news && e.news.length)], ['Miedo/codicia', !!e.fearGreed],
      ['Mercado', !!e.regime], ['Geopolítica', !!(e.geoNews && e.geoNews.length)], ['Analistas', !!(e.leading && (e.leading.revUp != null || e.leading.rating))],
      ['Cuentas', !!e.valuation], ['Directivos', !!(e.insiders && e.insiders.length)], ['Grandes fondos', !!(e.funds && e.funds.length)]];
    const li = L => L.map(r => `<li>${esc(r.text)}</li>`).join('');
    return `<div class="factors">${pro.length ? `<div class="small up"><b>A favor</b></div><ul class="small">${li(pro)}</ul>` : ''}${con.length ? `<div class="small down"><b>En contra</b></div><ul class="small">${li(con)}</ul>` : ''}
      <div class="small muted">Datos revisados: ${has.map(([t, ok]) => `<span class="${ok ? '' : 'off'}">${ok ? '✓' : '✗'} ${esc(t)}</span>`).join(' · ')}</div></div>`;
  }
  function strength(score) { const a = Math.abs(score); return a >= 2 ? 'Fuerte' : a >= 1.25 ? 'Moderada' : 'Débil'; }
  /** Cuánto ha acertado antes esta misma señal en este activo (prueba histórica, 3 meses después). */
  function histText(bt, b) {
    const s = bt && bt.byBucket && bt.byBucket[b], base = bt && bt.base;
    if (!s || !base || s.n < 8 || (s.indep || 0) < 4) return 'Acierto histórico: no hay suficientes casos en este activo para medirlo.';
    const p = x => Math.round(x * 100) + '%';
    if (b === 'buy' || b === 'acc') return `Acierto histórico: tras esta señal subió a 3 meses el ${p(s.up)} de las veces (en general, el ${p(base.up)}). ${s.up > base.up + 0.03 ? 'Aquí ha servido algo.' : 'Aquí no ha acertado más que el azar.'}`;
    return `Acierto histórico: tras esta señal bajó a 3 meses el ${p(1 - s.up)} de las veces (en general, el ${p(1 - base.up)}). ${1 - s.up > 1 - base.up + 0.03 ? 'Aquí ha servido algo para evitar caídas.' : 'Aquí NO ha acertado más que el azar: tómalo con mucha cautela.'}`;
  }

  /** Espera como mucho ms; si no ha llegado, sigue con lo que haya (fb). Lo que tarde se termina igual en segundo plano y queda guardado. */
  const within = (p, ms, fb) => Promise.race([Promise.resolve(p).catch(() => fb), new Promise(r => setTimeout(() => r(fb), ms))]);
  async function renderOpps() {
    $('#title').textContent = 'Oportunidades de compra';
    try { await renderOppsInner(); } catch (e) {
      if (current.name !== 'oportunidades') return;
      view.innerHTML = `<div class="card"><b>No se han podido cargar las oportunidades.</b><div class="small muted" style="margin:6px 0">Puede ser la conexión o que alguna fuente de datos no responde. Detalle: ${esc(String(e && e.message || e))}</div><button class="btn" id="oppRetry">Reintentar</button></div>`;
      $('#oppRetry').onclick = () => renderOpps();
    }
  }
  async function renderOppsInner() {
    view.innerHTML = `<div class="card"><div class="small muted">Analizando a fondo tus ${assets.length} activos (gráfica, noticias, cuentas, directivos, grandes fondos, analistas, geopolítica, miedo y codicia) y buscando entre unos 600 más del mercado… La primera vez del día puede tardar 1-2 minutos.</div><div class="small" id="oppStep" style="margin-top:6px">Preparando…</div></div>`;
    const step = t => { const el = document.getElementById('oppStep'); if (el && current.name === 'oportunidades') el.textContent = t; };
    // Tope total de unos 2 minutos: lo que no haya llegado para entonces se deja fuera (se avisa abajo) y queda para la próxima vez.
    const T0 = Date.now(), left = ms => Math.max(3000, Math.min(ms, 120000 - (Date.now() - T0)));
    let late = false; const TO = {};
    const w8 = async (p, ms, fb) => { const v = await within(Promise.resolve(p).catch(() => fb), left(ms), TO); if (v === TO) { late = true; return fb; } return v; };
    const evP = keyEvents().catch(() => []), fccP = fcCheck().catch(() => null);
    const [fgS, fgC] = await Promise.all([within(fearGreedStocks(), 15000, null), within(fearGreedCrypto(), 15000, null)]);
    const fg = { stocks: fgS, crypto: fgC };
    let nDone = 0; const nAll = assets.length;
    step(`Tus activos: 0 de ${nAll}…`);
    if (current.name !== 'oportunidades') return;
    const snaps = (await Promise.all(assets.map(a => w8(snapshot(a), 45000, null)))).filter(Boolean);
    if (current.name !== 'oportunidades') return;
    const plan = riskPlan(snaps);
    const gap = {}; if (plan) plan.rows.forEach(r => gap[r.id] = r);
    const regimes = {};
    const rows = await Promise.all(snaps.map(async sn => {
      const a = sn.a, d = sn.d;
      const key = isCrypto(a) ? 'c' : 's';
      if (!(key in regimes)) regimes[key] = marketRegime(a).catch(() => null);
      const regime = await w8(regimes[key], 15000, null);
      // Todo lo que hay de cada activo: técnica, noticias y su tono, geopolítica, miedo y codicia, directivos, grandes fondos (13F),
      // cuentas presentadas y valoración, analistas, posiciones cortas y tendencia del mercado.
      const extra = await w8(gatherExtra(a, d), 40000, { fearGreed: isCrypto(a) ? fg.crypto : fg.stocks, rules: a.rules, regime });
      const ev = A.evaluate(d, extra);
      const bt = await w8(assetBacktest(a), 15000, null);
      step(`Tus activos: ${++nDone} de ${nAll}…`);
      const ver = bt ? A.backtestVerdict(bt, ev.score) : null;
      const b = A.bucketOf(ev.score);
      const g = gap[a.id] || null, diff = g ? g.diff : 0;
      // Precio de entrada: una bajada normal de una semana según lo que se mueve el activo (se toca más o menos la mitad de las veces).
      const c = d.c.slice(-61), lr = []; for (let i = 1; i < c.length; i++) if (c[i] > 0 && c[i - 1] > 0) lr.push(Math.log(c[i] / c[i - 1]));
      const mu = lr.reduce((x, y) => x + y, 0) / (lr.length || 1);
      const sdD = lr.length > 20 ? Math.sqrt(lr.reduce((x, y) => x + (y - mu) ** 2, 0) / (lr.length - 1)) : 0.02;
      const pxEur = sn.pxEur, y1 = await eurSeries(d).then(x => chgFrom(x, 365, pxEur)).catch(() => null), limit = pxEur * Math.exp(-0.7 * sdD * Math.sqrt(5));
      const sma50 = c.length >= 50 ? c.slice(-50).reduce((x, y) => x + y, 0) / 50 * sn.fx : null;
      let rank = diff * 100 + ev.score * 1.5 + (ver && ver.worked && (b === 'buy' || b === 'acc') ? 0.5 : 0);
      return { sn, a, ev, extra, b, ver, bt, diff, g, pxEur, limit, sma50, rank, sdD, y1 };
    }));
    // Fuera de tu cartera: solo la señal (no hay reparto que completar), así que se exige que sea claramente favorable.
    const mine = new Set(assets.map(a => a.yahoo));
    const evalW = async w => {
      try {
        const d = await yahoo(w.yahoo, '2y', '1d'); if (d.c.length < 200) return null;
        const fx = await fxToEur(d.meta.currency); const key = isCrypto(w) ? 'c' : 's';
        if (!(key in regimes)) regimes[key] = marketRegime(w).catch(() => null);
        const ev = A.evaluate(d, { fearGreed: isCrypto(w) ? fg.crypto : fg.stocks, regime: await regimes[key] });
        const c = d.c.slice(-61), lr = []; for (let i = 1; i < c.length; i++) if (c[i] > 0 && c[i - 1] > 0) lr.push(Math.log(c[i] / c[i - 1]));
        const mu = lr.reduce((x, y) => x + y, 0) / (lr.length || 1), sdD = Math.sqrt(lr.reduce((x, y) => x + (y - mu) ** 2, 0) / Math.max(1, lr.length - 1));
        const pxEur = (d.meta.price || d.c[d.c.length - 1]) * fx;
        return { w: { name: w.name, yahoo: w.yahoo, tag: w.tag || w.type || '' }, score: ev.score, label: ev.label, kind: ev.kind, b: A.bucketOf(ev.score), pxEur, limit: pxEur * Math.exp(-0.7 * sdD * Math.sqrt(5)), y1: await eurSeries(d).then(x => chgFrom(x, 365, pxEur)).catch(() => null), sdD, fx };
      } catch (e) { return null; }
    };
    // Los ~100 de la lista se revisan como mucho cada 6 horas (se guarda el resultado), para no saturar a Yahoo.
    step('Buscando en el resto del mercado…');
    const [phoneRes, scan, usd] = await Promise.all([
      w8(cached('opp-watch2:' + (window.WATCHLIST || []).length, 360, async () => (await Promise.all((window.WATCHLIST || []).map(evalW))).filter(Boolean)), 60000, []),
      w8(cached('scan:' + settings.dataRepo, 360, async () => { const r = await http(`https://raw.githubusercontent.com/${settings.dataRepo}/${settings.branch}/data/scan.json`); return r.status === 200 ? JSON.parse(r.text) : null; }), 30000, null),
      w8(fxToEur('USD'), 15000, null)
    ]);
    const usd1 = usd ? await w8(fxAt('USD', Date.now() / 1000 - 365 * 86400), 15000, null) : null;
    if (current.name !== 'oportunidades') return;
    const seen = new Set([...mine, ...(window.WATCHLIST || []).map(w => w.yahoo)]);
    const fromScan = scan && usd ? scan.top.filter(x => !seen.has(x.sym)).map(x => ({ w: { name: x.name, yahoo: x.sym, tag: [x.sector, x.idx].filter(Boolean).join(' · ') }, score: x.score, label: x.label, kind: x.kind, b: x.b, pxEur: x.px * usd, limit: x.limit * usd, y1: x.y1 != null && usd1 ? (1 + x.y1) * usd / usd1 - 1 : null, night: true, fx: usd, dealFiling: x.dealFiling || null, tb: x.tb || 0 })) : [];
    // Segunda vuelta: los 14 mejores por precio se analizan a fondo (noticias, analistas, cuentas, geopolítica…) y se reordenan.
    const pre = [...phoneRes.filter(r => !mine.has(r.w.yahoo)), ...fromScan].filter(r => r.b === 'buy' || r.b === 'acc').sort((x, y) => y.score - x.score).slice(0, 20);
    // Análisis completo (noticias, analistas, cuentas, sentimiento, mercado, OPAs) de un activo que no tienes.
    const deepen = async (r, type) => {
      try {
        const ta = { id: 'x:' + r.w.yahoo, name: r.w.name, yahoo: r.w.yahoo, type: type || (/-USD$/.test(r.w.yahoo) ? 'Cripto' : 'Acción'), news: r.w.name, themes: [], dealFiling: r.dealFiling || null };
        const d = await yahoo(ta.yahoo, '2y', '1d');
        const extra = await gatherExtra(ta, d);
        const ev = A.evaluate(d, extra);
        const c = d.c.slice(-61), lr = []; for (let i = 1; i < c.length; i++) if (c[i] > 0 && c[i - 1] > 0) lr.push(Math.log(c[i] / c[i - 1]));
        const mu = lr.reduce((x, y) => x + y, 0) / (lr.length || 1), sdD = Math.sqrt(lr.reduce((x, y) => x + (y - mu) ** 2, 0) / Math.max(1, lr.length - 1));
        // Precio, entrada y variación de ahora mismo (el escaneo de anoche ya se ha quedado viejo).
        const pxN = d.meta.price || d.c[d.c.length - 1], fx = await fxToEur(d.meta.currency).catch(() => null), now = fx ? { pxN, fx, pxEur: pxN * fx, limit: pxN * fx * Math.exp(-0.7 * sdD * Math.sqrt(5)), night: false,
          y1: await eurSeries(d).then(x => chgFrom(x, 365, pxN * fx)).catch(() => r.y1) } : {};
        return Object.assign({}, r, now, { sdD, score: ev.score, label: ev.label, kind: ev.kind, b: A.bucketOf(ev.score), ev, extra, deep: true });
      } catch (e) { return r; }
    };
    step(`Analizando a fondo los ${pre.length} mejores de fuera…`);
    const deep = await Promise.all(pre.map(r => w8(deepen(r), 40000, r)));
    // Objetivo: la mayor rentabilidad de la forma más fiable. A igual señal, va antes el que menos oscila (ajuste por riesgo).
    // Desempate con datos que no son el precio: objetivo medio de los analistas y tono de las noticias.
    const tbOf = r => { const ys = r.extra && r.extra.summary, up = ys && ys.targetPrice && r.pxEur && r.fx ? ys.targetPrice / (r.pxN || r.pxEur / r.fx) - 1 : null;
      const tone = r.ev && r.ev.news ? r.ev.news.avg || 0 : 0; return up != null ? Math.max(-0.3, Math.min(0.3, up)) + 0.2 * Math.max(-1, Math.min(1, tone)) : (r.tb || 0) + 0.2 * Math.max(-1, Math.min(1, tone)); };
    const riskAdj = r => r.score - 3 * Math.max(0, (r.sdD || 0) * Math.sqrt(perYear(r.w.yahoo)) - 0.3) + tbOf(r);
    // Solo se proponen los confirmados: analizados a fondo, sin oferta de compra (precio fijado) y con al menos 3 tipos de datos que lo respalden.
    const dropped = deep.filter(r => r.ev && r.ev.deal).map(r => r.w.name);
    const outside = deep.filter(r => r.deep && r.ev && !r.ev.deal && (r.ev.cats || []).length >= 3 && (r.b === 'buy' || r.b === 'acc')).sort((x, y) => riskAdj(y) - riskAdj(x)).slice(0, 8);
    const watchN = (window.WATCHLIST || []).length + (scan ? scan.scanned : 0);
    // Tu lista también con el análisis completo, como todo lo demás.
    const own = (settings.watch || []).length ? (await Promise.all(settings.watch.map(w => w8((async () => { const r = await evalW(w); return r ? deepen(r, w.type) : null; })(), 45000, null)))) : [];
    step('Últimos detalles: resultados y fechas clave…');
    if (current.name !== 'oportunidades') return;
    const balance = rows.filter(r => !r.ev.deal && r.b !== 'caut' && r.b !== 'sell' && r.diff > 0.005).sort((x, y) => y.diff - x.diff || y.ev.score - x.ev.score).slice(0, 5);
    const asSig = r => ({ ev: r.ev, extra: r.extra, deep: true, ownId: r.a.id, w: { name: r.a.name, yahoo: r.a.yahoo, tag: 'En tu cartera' }, score: r.ev.score, label: r.ev.label, kind: r.ev.kind, b: r.b, pxEur: r.pxEur, limit: r.limit, y1: r.y1, hist: histText(r.bt, r.b), bt: r.bt, sdD: r.sdD, fx: r.sn.fx, pxN: r.sn.price });
    const clear = [...rows.filter(r => !r.ev.deal && (r.b === 'buy' || r.b === 'acc')).map(asSig), ...outside].sort((x, y) => riskAdj(y) - riskAdj(x)).slice(0, 10);
    const heavy = rows.filter(r => r.g && r.g.out && r.diff < 0 && r.b !== 'caut' && r.b !== 'sell');
    const monthly = planTotal() || +settings.monthly || 0;
    // Resultados en los próximos 14 días (para no entrar justo antes) y eventos de impacto alto de esta semana.
    const earn = {}, prob = {}, ahead = {}, volY = {};
    const shown = [...balance.map(r => r.a.yahoo), ...clear.map(r => r.w.yahoo), ...own.filter(Boolean).map(r => r.w.yahoo)];
    await w8(Promise.all([...[...new Set(shown)].filter(sym => !/-USD$|=F$|=X$|^\^/.test(sym)).map(async sym => {
      const ys = await yahooSummary(sym).catch(() => null);
      const t = ys && (ys.earnings || []).find(x => x * 1000 > Date.now() - 86400000);
      if (t) earn[sym] = new Date(t * 1000).toISOString().slice(0, 10);
    }), ...[...new Set(shown)].map(async sym => { prob[sym] = await upProbs(sym).catch(() => null); }),
      ...[...new Set(shown)].map(async sym => { volY[sym] = await yearVol(sym, ([...clear, ...own.filter(Boolean)].find(r => r.w.yahoo === sym) || balance.find(r => r.a.yahoo === sym) || {}).sdD).catch(() => null); }),
      ...[...new Set(shown)].map(async sym => { ahead[sym] = await datesAhead(sym, assets.find(a => a.yahoo === sym)).catch(() => []); })]), 30000, null);
    balance.forEach(r => noteAhead(r.a.yahoo, r.a.name, r.a.id, r.b, ahead[r.a.yahoo]));
    [...clear, ...own.filter(Boolean)].forEach(r => noteAhead(r.w.yahoo, r.w.name, r.ownId, r.b, ahead[r.w.yahoo]));
    const wk = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10), td = new Date().toISOString().slice(0, 10);
    const soon = ((await w8(evP, 10000, [])) || []).filter(e => e.impact === 'alto' && e.date >= td && e.date <= wk);
    if (current.name !== 'oportunidades') return;
    // Una sola lista: cada activo sale una vez, con la previsión a 1 año que junta todo (analistas, cuentas, valoración,
    // lo que suele dar este tipo de activo y la señal de hoy con noticias, sentimiento, directivos, fondos y mercado).
    // Entran los de señal favorable (tuyos o no) y los tuyos que se han quedado por debajo del reparto.
    const fcOf = r => { const sym = r.w.yahoo, pxN = r.pxN || (r.fx ? r.pxEur / r.fx : null);
      const f = forecast({ sym, tag: r.w.tag, vol: volY[sym] || (r.sdD || 0.02) * Math.sqrt(perYear(sym)), pxN, ev: r.ev, extra: r.extra, pr: prob[sym], score: r.score });
      const risk = f.lo > -0.2 ? ['bajo', 'up'] : f.lo > -0.35 ? ['medio', 'warn'] : ['alto', 'down'];
      return Object.assign({ bal: f.exp + 0.25 * f.lo, risk }, f); };
    const seenC = new Set(clear.map(r => r.w.yahoo));
    const main = [...clear, ...balance.filter(r => !seenC.has(r.a.yahoo)).map(asSig)].map(r => {
      const g = gap[r.ownId] || null, fc = fcOf(r);
      fcRecord(r.w.yahoo, r.w.name, r.pxN || (r.fx ? r.pxEur / r.fx : null), fc);
      return Object.assign(r, { g, diff: g ? g.diff : 0, fc, earn: earn[r.w.yahoo], ahead: ahead[r.w.yahoo] });
    }).sort((x, y) => y.fc.bal - x.fc.bal).slice(0, 10);
    own.forEach(r => { if (r) Object.assign(r, { fc: fcOf(r), earn: earn[r.w.yahoo], ahead: ahead[r.w.yahoo] }); });
    const P = v => Math.round(v * 100) + '%';
    const oneCard = (r, i, del) => {
      const f = r.fc, pl = r.ownId ? plans().find(p => p.id === r.ownId) : null;
      const amt = r.g && r.diff > 0 && plan ? Math.max(10, Math.round((monthly ? Math.min(monthly / 2, r.diff * plan.total) : r.diff * plan.total) / 10) * 10) : null;
      const good = r.b === 'buy' || r.b === 'acc';
      const when = good ? `Puedes comprar ahora o poner una <b>orden límite a ${num(r.limit, 2)} €</b> válida una semana.`
        : r.b === 'caut' || r.b === 'sell' ? 'Hoy la señal no acompaña: mejor no comprar de más.'
        : `Sin prisa: pon una <b>orden límite a ${num(r.limit, 2)} €</b> válida una semana. Si no se ejecuta, cómpralo con tu próxima aportación al precio que esté.`;
      return `<div class="opp" data-open="${esc(r.ownId || '')}" data-sym="${esc(r.w.yahoo)}" data-nm="${esc(r.w.name)}"><div class="row"><span class="badge">${del ? '★' : i + 1}</span><b class="grow" style="font-size:16px">${esc(r.w.name)}</b>${f ? `<span class="badge ${f.risk[1]}">riesgo ${f.risk[0]}</span>` : ''}<span class="dot ${r.kind}"></span>${del ? `<button class="icon" data-wdel="${esc(del)}">✕</button>` : ''}</div>
        <div class="small muted">${esc(r.w.tag)} · ${esc(r.w.yahoo)}${r.y1 != null ? ` · último año <span class="${cls(r.y1)}">${pctS(r.y1)}</span>` : ''}</div>
        ${f ? `<div class="small" style="margin:6px 0 2px">Subida esperada en 1 año: <b class="${f.exp >= 0 ? 'up' : 'down'}" style="font-size:16px">${pctS(f.exp)}</b> <span class="badge ${f.safety.level === 'alta' ? 'up' : f.safety.level === 'media' ? 'warn' : 'down'}">seguridad ${f.safety.level}</span></div>
        <div class="tc-prob"><div class="g" style="width:${P(f.pUp)}">${f.pUp >= 0.18 ? 'gana ' + P(f.pUp) : ''}</div><div class="r" style="width:${P(1 - f.pUp)}">${1 - f.pUp >= 0.18 ? 'pierde ' + P(1 - f.pUp) : ''}</div></div>
        <div class="row small" style="justify-content:space-between"><span class="down">año malo ${pctS(f.lo)}</span><span class="up">año bueno ${pctS(f.hi)}</span></div>
        <div class="small muted">Sale de: ${f.parts.map(esc).join(' · ')}</div>` : ''}
        ${r.g && r.diff > 0.005 ? `<div class="small" style="margin-top:6px">⚖️ Le falta peso en tu cartera: <b>${num(r.g.cw * 100, 1)}% → ${num(r.g.tw * 100, 1)}%</b> propuesto${amt ? ` (unos <b>${eur(amt)}</b>)` : ''}. Completar el reparto con dinero nuevo es lo que mejor ha funcionado en la prueba histórica.</div>` : ''}
        <div class="kv" style="margin-top:8px"><div><span>Precio ahora</span><b>${num(r.pxEur, 2)} €</b></div><div><span>Entrada recomendada</span><b class="up">${num(r.limit, 2)} €</b></div></div>
        <div class="small" style="margin-top:6px">${when}</div>${pl ? `<div class="small" style="margin-top:4px">📅 Ya tienes un plan de ${eur(+pl.eur)} el día ${pl.day}: lo de arriba sería además del plan.</div>` : ''}${beforeHtml((r.ahead || []).filter(e => e.kind !== 'macro'), r.b) || evWarn(r.earn)}
        ${paHtml({ sym: r.w.yahoo, name: r.w.name, id: r.ownId, pxEur: r.pxEur, fx: r.fx, limit: r.limit })}
        <div class="small" style="margin-top:4px">Señal de hoy: <b class="${r.score > 0 ? 'up' : r.score < 0 ? 'down' : ''}">${strength(r.score)}</b> · «${esc(r.label)}»${r.night ? ' (revisión de anoche, precio en dólares pasado a euros)' : ''}.</div>
        ${factorsHtml(r.ev, r.extra)}
        <div class="small muted" style="margin-top:2px">${r.hist || histText(r.bt, r.b)}</div></div>`;
    };
    const fcc = await w8(fccP, 10000, null);
    if (current.name !== 'oportunidades') return;
    view.innerHTML = `${late ? `<div class="card small">⏳ Alguna fuente de datos tardaba demasiado y se ha dejado fuera para no hacerte esperar. Lo que faltaba se sigue cargando por detrás: pulsa ↻ en un par de minutos para verlo completo.</div>` : ''}${soon.length ? `<div class="card signal y"><b>⚠️ Esta semana: ${soon.map(e => `${esc(e.title)} (${new Date(e.date + 'T12:00:00').toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric' })})`).join(' · ')}</b><div class="small" style="margin-top:4px">Si vas a comprar, plantéate esperar a conocer el resultado: evita entrar justo antes de un salto. Más detalle en la Agenda.</div></div>` : ''}
      <div class="card"><h2>🏆 Oportunidades de hoy</h2><div class="small" style="margin-bottom:4px">👆 Toca cualquiera para ver su ficha.</div>
        <div class="small muted" style="margin-bottom:6px">Cada activo sale una sola vez. Están ordenadas por la subida esperada en un año, restando el riesgo de un año malo. Esa cifra junta todo lo analizado: objetivo de los analistas (rebajado, porque suelen prometer de más), cuentas y valoración, lo que suele dar este tipo de activo y la señal de hoy (gráfica, noticias, sentimiento, directivos, grandes fondos, geopolítica y mercado). Entran tus activos que se han quedado por debajo del reparto y los que tienen señal favorable, tuyos o no: revisados tus activos y ${num(watchN, 0)} más${scan ? ` (último escaneo: ${esc(scan.date)})` : ''}. De fuera solo salen los confirmados por al menos 3 tipos de datos. ${dropped.length ? `Descartados por oferta de compra o precio fijado: ${esc(dropped.join(', '))}. ` : ''}Si compras algo nuevo, empieza con poco (un 2-3% de tu cartera). Con «Avísame…» te llega una notificación (se gestionan en Ajustes &gt; Notificaciones).</div>
        ${main.length ? main.map((r, i) => oneCard(r, i)).join('') : '<div class="muted small">Hoy ninguno da una señal favorable y tu cartera está cerca del reparto propuesto.</div>'}
        ${heavy.length ? `<div class="small" style="margin-top:8px"><b>Pesan de más</b> (por encima del reparto): ${heavy.map(r => `${esc(r.a.name)} ${num(r.g.cw * 100, 1)}% (propuesto ${num(r.g.tw * 100, 1)}%)`).join(', ')}. Lo más sencillo es no comprar más de estos y equilibrar con tus aportaciones.</div>` : ''}</div>
      ${main.length ? `<div class="card"><h2>📏 ¿Cuánto acierta la previsión?</h2>${fcCheckHtml(fcc)}</div>` : ''}
      <div class="card" id="ownCard"><h2>⭐ Tu lista</h2><div class="small muted" style="margin-bottom:6px">Activos que quieres vigilar aunque no los tengas. Aquí salen siempre, con el mismo análisis completo que el resto.</div>
        ${own.map((r, i) => r ? oneCard(r, i, settings.watch[i].yahoo) : `<div class="reason small">${esc(settings.watch[i].name)}: sin datos ahora <button class="icon" data-wdel="${esc(settings.watch[i].yahoo)}">✕</button></div>`).join('') || '<div class="muted small">Aún no has añadido ninguno.</div>'}
        <input id="wq" placeholder="Añadir: busca por nombre o ticker (ej. Coca-Cola, KO)" style="margin-top:8px"><div id="wres"></div></div>
      <div class="card small muted">Fear & Greed: bolsa ${fg.stocks ? Math.round(fg.stocks.score) : '–'}, cripto ${fg.crypto ? Math.round(fg.crypto.score) : '–'}. De tus activos se usa el precio de LS Exchange (Trade Republic) o el de su bolsa, el más reciente; de los de fuera, el de su bolsa al cambio de hoy. ${monthly ? `Las cantidades parten de tus planes: ${eur(monthly)} al mes.` : 'Si apuntas tus planes en «📅 Mis planes», las cantidades se ajustan a ellos.'}</div>
      <div class="disclaimer">Lista orientativa generada automáticamente, no es asesoramiento financiero. Nadie sabe si un precio va a subir o bajar: la prueba histórica muestra que la app acierta la dirección poco más que el azar, y que lo que más ayuda es repartir bien y comprar de forma regular. Decide tú y no inviertas dinero que puedas necesitar.</div>`;
    view.querySelectorAll('.opp[data-open]').forEach(el => el.onclick = e => {
      if (e.target.closest('button')) return;
      if (el.dataset.open) { go('detalle', el.dataset.open); current.tab = 'analisis'; render(); }
      else openExternal({ name: el.dataset.nm, yahoo: el.dataset.sym }, 'analisis');
    });
    bindPa(view);
    view.querySelectorAll('[data-wdel]').forEach(b => b.onclick = e => { e.stopPropagation(); settings.watch = (settings.watch || []).filter(x => x.yahoo !== b.dataset.wdel); save('settings', settings); renderOpps(); });
    let tm; $('#wq').oninput = () => { clearTimeout(tm); tm = setTimeout(async () => {
      const q = $('#wq').value.trim(); if (q.length < 2) { $('#wres').innerHTML = ''; return; }
      try {
        const r = await http(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`);
        const qs = (JSON.parse(r.text).quotes || []).filter(x => x.symbol && ['EQUITY', 'ETF', 'CRYPTOCURRENCY', 'MUTUALFUND', 'FUTURE'].includes(x.quoteType));
        $('#wres').innerHTML = qs.map((x, i) => `<div class="asset" data-wi="${i}"><div class="grow"><div class="name">${esc(x.shortname || x.longname || x.symbol)}</div><div class="small muted">${esc(x.symbol)} · ${esc(x.exchDisp || '')}</div></div><b>+</b></div>`).join('') || '<div class="small muted">Sin resultados</div>';
        $('#wres').querySelectorAll('[data-wi]').forEach(el => el.onclick = () => {
          const x = qs[+el.dataset.wi];
          const type = { EQUITY: 'Acción', ETF: 'ETF', CRYPTOCURRENCY: 'Cripto', FUTURE: 'Materia prima', MUTUALFUND: 'Fondo cotizado' }[x.quoteType] || 'Acción';
          settings.watch = (settings.watch || []).filter(w => w.yahoo !== x.symbol).concat([{ name: x.shortname || x.longname || x.symbol, yahoo: x.symbol, type, tag: type }]);
          save('settings', settings); toast('Añadido a tu lista'); renderOpps();
        });
      } catch (e) { $('#wres').innerHTML = '<div class="small warn">No se pudo buscar ahora</div>'; }
    }, 400); };
  }

  // ---------- Diario de decisiones ----------
  const ACTIONS = { compra: 'Compro', venta: 'Vendo', mantener: 'Mantengo', idea: 'Vigilo' };
  function journal() { return settings.journal || (settings.journal = []); }
  async function renderJournal() {
    $('#title').textContent = 'Diario de decisiones';
    const J = journal();
    view.innerHTML = `<div class="card"><h2>Apuntar una decisión</h2>
        <label>Activo</label><select id="jAsset">${assets.map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select>
        <label>Qué haces</label><select id="jAct">${Object.entries(ACTIONS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
        <label>Por qué (en tus palabras)</label><textarea id="jWhy" rows="3" placeholder="Ej.: ha caído mucho tras resultados pero el negocio sigue creciendo"></textarea>
        <label>Qué esperas que pase (opcional)</label><input id="jExp" placeholder="Ej.: que recupere 150 $ en 6 meses">
        <div class="btns"><button class="btn" id="jSave">Guardar</button></div>
        <div class="small muted">Se guarda también el precio y lo que decía la app ese día, para que con el tiempo veas qué te funciona.</div></div>
      <div class="card" id="jStats"><h2>Qué te funciona</h2><div class="muted small">Calculando…</div></div>
      <div class="card"><h2>Tus decisiones</h2><div id="jList">${J.length ? '' : '<div class="muted">Aún no has apuntado ninguna.</div>'}</div></div>
      <div class="disclaimer">El diario solo está en este móvil y en tu copia de seguridad (Ajustes).</div>`;
    $('#jSave').onclick = async () => {
      const a = assets.find(x => x.id === $('#jAsset').value); const why = $('#jWhy').value.trim();
      if (!why) { toast('Escribe el motivo'); return; }
      $('#jSave').disabled = true;
      let price = null, priceEur = null, ccy = '', sig = null;
      try { const d = await daily(a); price = d.meta.price || d.c[d.c.length - 1]; ccy = d.meta.currency || ''; priceEur = (await euroQuote(a, d).catch(() => ({}))).px || null;
        const fg = await (isCrypto(a) ? fearGreedCrypto() : fearGreedStocks()).catch(() => null);
        const ev = A.evaluate(d, { fearGreed: fg }); sig = { label: ev.label, kind: ev.kind, score: Math.round(ev.score * 100) / 100 }; } catch (e) {}
      J.unshift({ id: Date.now().toString(36), date: new Date().toISOString().slice(0, 10), asset: a.id, action: $('#jAct').value, why, expect: $('#jExp').value.trim(), price, priceEur, ccy, sig });
      save('settings', settings); toast('Decisión guardada'); renderJournal();
    };
    // Resultado de cada decisión: cómo ha ido el precio desde entonces.
    const rows = await Promise.all(J.map(async j => {
      const a = assets.find(x => x.id === j.asset); let ch = null;
      if (a && j.price) { const d = await daily(a).catch(() => null), q = d && j.priceEur ? await euroQuote(a, d).catch(() => null) : null;
        if (q) ch = q.px / j.priceEur - 1; else if (d) ch = (d.meta.price || d.c[d.c.length - 1]) / j.price - 1; }
      const days = Math.round((Date.now() - Date.parse(j.date)) / 86400000);
      const good = ch == null || days < 30 || j.action === 'idea' ? null : j.action === 'venta' ? ch < 0 : ch > 0;
      const withApp = j.sig ? (j.action === 'compra' && j.sig.kind === 'g') || (j.action === 'venta' && j.sig.kind === 'r') || (j.action === 'mantener' && j.sig.kind !== 'r') : null;
      return { j, a, ch, days, good, withApp };
    }));
    if (current.name !== 'diario') return;
    $('#jList').innerHTML = rows.map(r => `<div class="reason"><div class="row"><b class="grow">${esc(ACTIONS[r.j.action])} ${esc(r.a ? r.a.name : r.j.asset)}</b><span class="muted small">${esc(r.j.date)}</span>
        <button class="icon" data-jdel="${esc(r.j.id)}">✕</button></div>
      <div class="small">${esc(r.j.why)}</div>${r.j.expect ? `<div class="small muted">Esperabas: ${esc(r.j.expect)}</div>` : ''}
      <div class="small muted">Precio entonces ${r.j.priceEur ? num(r.j.priceEur, 2) + ' €' : r.j.price ? num(r.j.price) + ' ' + esc(r.j.ccy) : '–'}${r.ch != null ? ` · desde entonces <b class="${cls(r.ch)}">${pctS(r.ch)}</b>` : ''}${r.j.sig ? ` · la app decía «${esc(r.j.sig.label)}»` : ''}
      ${r.good != null ? ` · <b class="${r.good ? 'up' : 'down'}">${r.good ? 'de momento, bien' : 'de momento, mal'}</b>` : r.days < 30 ? ' · demasiado pronto para valorar' : ''}</div></div>`).join('') || '<div class="muted">Aún no has apuntado ninguna.</div>';
    view.querySelectorAll('[data-jdel]').forEach(b => b.onclick = () => { settings.journal = J.filter(x => x.id !== b.dataset.jdel); save('settings', settings); renderJournal(); });
    const judged = rows.filter(r => r.good != null);
    const rate = L => L.length ? `${num(L.filter(r => r.good).length / L.length * 100, 0)}% bien (${L.length})` : '–';
    $('#jStats').innerHTML = `<h2>Qué te funciona</h2>${judged.length < 3 ? `<div class="muted small">Cuando tengas al menos 3 decisiones con más de un mes, aquí verás cuántas salieron bien, y si te va mejor cuando sigues a la app o cuando vas por libre. Llevas ${J.length}.</div>` :
      `<div class="kv"><div><span>Todas</span><b>${rate(judged)}</b></div><div><span>Compras</span><b>${rate(judged.filter(r => r.j.action === 'compra'))}</b></div>
        <div><span>Ventas</span><b>${rate(judged.filter(r => r.j.action === 'venta'))}</b></div><div><span>Mantener</span><b>${rate(judged.filter(r => r.j.action === 'mantener'))}</b></div>
        <div><span>Cuando coincidías con la app</span><b>${rate(judged.filter(r => r.withApp === true))}</b></div><div><span>Cuando ibas en contra</span><b>${rate(judged.filter(r => r.withApp === false))}</b></div></div>
        <div class="small muted" style="margin-top:6px">«Bien» = el precio fue en la dirección que te convenía. Con pocas decisiones, el azar pesa mucho: míralo con calma.</div>`}`;
  }

  // ---------- Impuestos antes de fin de año ----------
  async function yearEndTax() {
    const P = window.Portfolio, y = new Date().getFullYear();
    let realized = 0;
    assets.forEach(a => P.position(a).realized.forEach(r => { if (r.year === y && r.gainEur != null && !r.washRisk) realized += r.gainEur; }));
    manualSales().forEach(m => { if (+m.date.slice(0, 4) === y) realized += m.got - m.paid; });
    const snaps = (await Promise.all(assets.map(a => snapshot(a).catch(() => null)))).filter(s => s && s.value > 0 && s.plEur != null);
    const now = Date.now(), two = 61 * 86400000;
    const losers = snaps.filter(s => s.plEur < -10).map(s => {
      const pl = plans().filter(p => p.id === s.a.id && p.eur > 0);
      const recentBuy = isCrypto(s.a) ? null : (s.a.ops || []).filter(o => o.type === 'compra').map(o => o.date).concat(...pl.map(p => p.done || [])).filter(x => now - Date.parse(x) < two).sort().pop();
      return { s, loss: s.plEur, recentBuy, plan: !isCrypto(s.a) && pl.length > 0 };
    }).sort((x, z) => x.loss - z.loss);
    const winners = snaps.filter(s => s.plEur > 10).map(s => ({ s, gain: s.plEur })).sort((x, z) => z.gain - x.gain);
    let saving = 0, used = 0;
    if (realized > 0) for (const l of losers) { if (l.recentBuy || l.plan) continue; const take = Math.min(-l.loss, realized - used); if (take <= 0) break; used += take; }
    saving = P.savingsTax(realized) - P.savingsTax(realized - used);
    return { y, realized, losers, winners, saving, used, miss: missingSales(y) };
  }
  function yearEndCard(t) {
    const until = new Date(Date.now() + 61 * 86400000).toLocaleDateString('es-ES', { day: 'numeric', month: 'long' });
    let body = '';
    if (t.miss && t.miss.length) body += `<div class="small warn" style="margin-bottom:6px">⚠️ Falta apuntar la venta de ${esc(t.miss.map(m => m.name).join(', '))}: sin ella no se puede saber si te conviene compensar. Apúntala abajo.</div>`;
    if (t.miss && t.miss.length && !t.realized) { /* sin esos importes no se puede decir nada más */ }
    else if (t.realized > 0) {
      body += `<div class="small">Este año llevas <b class="up">${eur(t.realized)}</b> de ganancias por ventas. Si vendes antes del 31 de diciembre posiciones que van en pérdidas, esas pérdidas restan y pagas menos.</div>`;
      body += t.losers.length ? t.losers.slice(0, 6).map(l => `<div class="reason small"><b>${esc(l.s.a.name)}</b>: ${eur(l.loss)}${l.recentBuy ? ` · <span class="warn">compraste el ${esc(l.recentBuy)}: por la regla de los 2 meses esa pérdida no contaría todavía</span>` : l.plan ? ' · <span class="warn">tu plan lo vuelve a comprar cada mes: por la regla de los 2 meses la pérdida no contaría todavía</span>' : ''}</div>`).join('') + (t.losers.length > 6 ? `<div class="small muted">y ${t.losers.length - 6} más con pérdidas menores.</div>` : '') +
        (t.saving > 1 ? `<div class="reason up small">Ahorro estimado: unos ${eur(t.saving)} de impuestos.</div>` : '') : '<div class="small muted">No tienes posiciones con pérdidas para compensar.</div>';
    } else if (t.realized < 0) {
      body += `<div class="small">Llevas <b class="down">${eur(t.realized)}</b> de pérdidas por ventas este año. Puedes vender posiciones con ganancias por ese importe sin pagar impuestos (y volver a comprarlas, porque la regla de los 2 meses solo afecta a las pérdidas): así subes tu precio de compra a efectos fiscales.</div>` +
        t.winners.slice(0, 5).map(w => `<div class="reason small"><b>${esc(w.s.a.name)}</b>: +${eur(w.gain)}</div>`).join('') +
        '<div class="small muted">Si no las usas, las pérdidas se guardan para compensar en los 4 años siguientes.</div>';
    } else {
      body += `<div class="small">No hay ventas apuntadas este año, así que no hay ganancias que compensar. Vender ahora con pérdidas no te ahorra nada este año, aunque la pérdida se guardaría 4 años para el futuro.</div>`;
      if (t.losers.length) body += `<div class="small muted" style="margin-top:4px">Posiciones en pérdidas ahora: ${t.losers.slice(0, 6).map(l => `${esc(l.s.a.name)} (${eur(l.loss)})`).join(', ')}.</div>`;
    }
    body += `<div class="small muted" style="margin-top:6px"><b>Regla de los 2 meses:</b> si vendes acciones o ETFs con pérdidas y compras los mismos 2 meses antes o después (si vendes hoy, hasta el ${until}), Hacienda no deja restar esa pérdida hasta que vendas los recomprados. Según el criterio actual de Hacienda no se aplica a criptomonedas, pero confírmalo con un asesor. Importes en euros desde tu precio de compra; estimación orientativa.</div>`;
    return `<div class="card"><h2>Antes del 31 de diciembre de ${t.y}</h2>${body}</div>`;
  }

  // ---------- Vista: Mercado ----------
  const MACRO = [['^GSPC', 'S&P 500'], ['^IXIC', 'Nasdaq'], ['^STOXX50E', 'Euro Stoxx 50'], ['^IBEX', 'IBEX 35'], ['^VIX', 'VIX (miedo)'], ['^TNX', 'Bono EE. UU. 10 años'], ['GC=F', 'Oro'], ['HG=F', 'Cobre'], ['BZ=F', 'Petróleo Brent'], ['EURUSD=X', 'EUR/USD'], ['DX-Y.NYB', 'Índice dólar']];
  async function renderMarket() {
    $('#title').textContent = 'Mercado y geopolítica';
    const myThemes = [...new Set(assets.flatMap(a => a.themes || []))].filter(k => window.THEMES[k]);
    view.innerHTML = `
      <div class="card"><h2>Miedo y codicia</h2><div id="fg" class="muted">Cargando…</div></div>
      <div class="card"><h2>Indicadores del mercado</h2><div id="macro" class="muted">Cargando…</div></div>
      <div class="card" id="notesCard" style="display:none"></div>
      <h3 style="margin:14px 4px 8px">Geopolítica y macro que afectan a tu cartera</h3>
      <div id="geo">${myThemes.map(k => `<div class="card"><h2>${esc(window.THEMES[k].label)}</h2><div id="th-${k}" class="muted small">Cargando…</div></div>`).join('')}</div>
      <div class="disclaimer">${DISCLAIMER}</div>`;
    const [s, c] = await Promise.all([fearGreedStocks().catch(() => null), fearGreedCrypto().catch(() => null)]);
    const gauge = (name, x) => x ? `<div style="margin-bottom:10px"><div class="row"><b class="grow">${name}</b><b>${Math.round(x.score)}</b></div>
      <div class="gauge"><i style="left:calc(${x.score}% - 2px)"></i></div><div class="small muted">${esc(fgLabel(x.score))} · hace una semana ${Math.round(x.prevWeek)} · hace un mes ${Math.round(x.prevMonth)}</div></div>` : `<div class="small warn">${name}: sin datos</div>`;
    $('#fg').innerHTML = gauge('Bolsa (CNN)', s) + gauge('Cripto', c) + '<div class="small muted">0 = miedo extremo, 100 = codicia extrema (FOMO). Comprar con miedo y ser prudente con codicia suele funcionar mejor a largo plazo.</div>';
    const rows = await Promise.all(MACRO.map(async ([sym, name]) => {
      try { const d = await yahoo(sym, '2y', '1d'); const p = d.meta.price || d.c[d.c.length - 1]; const base = n => { const c = chgFrom(d, n, p); return c == null ? null : p / (1 + c); }, dif = b => b == null ? null : sym === '^TNX' ? p - b : p / b - 1;
        return { name, p, pts: sym === '^TNX', time: d.meta.time, d1: dif(d.meta.prev), m1: dif(base(30)), y1: dif(base(365)) }; }
      catch (e) { return { name, p: null }; }
    }));
    const pt = (r, v) => r.pts && v != null ? (v >= 0 ? '+' : '') + num(v, 2) + ' pts' : pctS(v);
    $('#macro').innerHTML = `<div class="scroll"><table><tr><th></th><th>Valor</th><th>Último día</th><th>1 mes</th><th>1 año</th></tr>${rows.map(r => `<tr><td>${esc(r.name)}${r.time ? `<div class="small muted">${esc(hhmm(r.time))}</div>` : ''}</td><td>${num(r.p)}</td><td class="${cls(r.d1)}">${pt(r, r.d1)}</td><td class="${cls(r.m1)}">${pt(r, r.m1)}</td><td class="${cls(r.y1)}">${pt(r, r.y1)}</td></tr>`).join('')}</table></div>`;
    const notes = await analysisNotes();
    if (notes && notes.market) { const nc = $('#notesCard'); nc.style.display = ''; nc.innerHTML = `<h2>Resumen del día <span class="badge">${esc(notes.date || '')}</span></h2><div style="white-space:pre-wrap">${esc(notes.market)}</div>`; }
    await Promise.all(myThemes.map(async k => {
      const items = await news(window.THEMES[k].q, { days: 7, esOnly: true }).catch(() => []);
      const el = $('#th-' + k); if (!el) return;
      const affected = assets.filter(a => (a.themes || []).includes(k)).map(a => a.name);
      el.className = '';
      el.innerHTML = `<div class="small muted" style="margin-bottom:4px">Afecta a: ${esc(affected.join(', '))}</div>${newsList(items, 5)}`;
    }));
  }
  function fgLabel(v) { return v < 25 ? 'Miedo extremo' : v < 45 ? 'Miedo' : v <= 55 ? 'Neutral' : v <= 75 ? 'Codicia' : 'Codicia extrema'; }

  // ---------- Vista: Ajustes ----------
  function renderSettings() {
    $('#title').textContent = 'Ajustes';
    view.innerHTML = `
      <div class="card"><h2>Apariencia</h2><div class="small muted" style="margin-bottom:8px">Color de fondo de la app.</div>
        <div class="themes">${THEMES_BG.map(([k, l, c]) => `<button data-theme-k="${k}" class="${(settings.theme || '') === k ? 'on' : ''}"><i style="background:${c}"></i>${l}</button>`).join('')}</div></div>
      ${trCardHtml()}
      <div class="card"><h2>Mis activos</h2>
        ${assets.map((a, i) => `<div class="asset"><div class="grow"><div class="name">${esc(a.name)}</div><div class="small muted">${esc(a.yahoo)}${a.sec ? ' · SEC ' + esc(a.sec) : ''}</div></div>
          <button class="icon" data-up="${i}">↑</button><button class="icon" data-ed="${esc(a.id)}">✎</button></div>`).join('')}
        <div class="btns" style="margin-top:10px"><button class="btn" id="addBtn">+ Añadir activo</button></div></div>
      <div class="card"><h2>Copia de seguridad</h2><div class="small muted">Tus cantidades solo están en este móvil. Copia este texto y guárdalo para no perderlas.</div>
        <textarea id="backup" rows="4"></textarea>
        <div class="btns"><button class="btn sec" id="expBtn">Exportar</button><button class="btn sec" id="impBtn">Importar el texto pegado</button></div></div>
      <div class="card"><h2>Datos oficiales y análisis diario</h2>
        <label>Repositorio de GitHub (usuario/nombre)</label><input id="repo" value="${esc(settings.dataRepo)}">
        <button class="btn sec" id="repoBtn">Guardar</button>
        <div class="small muted" style="margin-top:8px">De ahí se leen cada día los datos de la SEC (cuentas, directivos, fondos 13F) y el comentario diario.</div></div>
      <div class="card"><h2>Comprobación de datos</h2><div id="chkBox" class="small muted">Cargando…</div>
        <div class="btns"><button class="btn sec" id="chkBtn">Comprobar ahora</button></div></div>
      ${notifCard()}
      <div class="card"><h2>Fuentes</h2><div class="small muted">Precios: LS Exchange (la bolsa de Trade Republic) y Yahoo Finance, el más reciente de los dos. Analistas: Yahoo y Nasdaq. Noticias: Google Noticias. Miedo y codicia: CNN y alternative.me. Cuentas, directivos y 13F: SEC EDGAR.</div></div>
      <div class="disclaimer">${DISCLAIMER}</div>
      <div class="btns"><button class="btn danger" id="resetBtn">Restaurar lista inicial</button></div>
      <div class="small muted" style="text-align:center;margin:14px 0">Mi Cartera · versión ${esc((() => { try { return window.NativeNotif.version(); } catch (e) { return 'web'; } })() || '–')}</div>`;
    view.querySelectorAll('[data-ed]').forEach(b => b.onclick = () => go('editar', b.dataset.ed));
    bindNotif();
    view.querySelectorAll('[data-theme-k]').forEach(b => b.onclick = () => { settings.theme = b.dataset.themeK; save('settings', settings); applyTheme(); renderSettings(); });
    view.querySelectorAll('[data-up]').forEach(b => b.onclick = () => { const i = +b.dataset.up; if (i > 0) { [assets[i - 1], assets[i]] = [assets[i], assets[i - 1]]; persist(); renderSettings(); } });
    $('#addBtn').onclick = () => go('editar', null);
    const showChk = r => { const el = $('#chkBox'); if (!el) return;
      if (!r) { el.textContent = 'Todavía no se ha hecho ninguna comprobación.'; return; }
      const bad = r.items.filter(x => x.issues.length);
      el.innerHTML = `Se comprueba sola cada 4 horas al abrir la app: precio, que esté al día, historial y rango de 12 meses de cada activo. Última: ${new Date(r.at).toLocaleString('es-ES', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}.<br>` +
        (bad.length ? `<span class="warn">${bad.length} con problemas:</span><br>` + bad.map(x => `<b>${esc(x.name)}</b>: ${esc(x.issues.join('; '))}`).join('<br>') : `<span class="up">Los ${r.items.length} activos están bien.</span>`) +
        `<details style="margin-top:6px"><summary style="color:var(--accent)">Ver detalle</summary>${r.items.map(x => `${esc(x.name)}: ${x.price ? num(x.price) + ' ' + esc(x.ccy || '') : '–'} · desde ${x.since ? dateS(x.since) : '–'} · 12 meses ${x.range ? pctS(x.range[0]) + ' / ' + pctS(x.range[1]) : '–'}`).join('<br>')}</details>`; };
    showChk(load('dataCheck', null));
    backtestData().then(bt => { const el = $('#chkBox'); if (!bt || !bt.validation || !el) return;
      const v = bt.validation, f = k => v[k] ? pctS(v[k].edge) : '–', c = bt.summary && bt.summary.coverage || {};
      el.insertAdjacentHTML('afterend', `<div class="small muted" style="margin-top:8px"><b>Prueba histórica</b> (${esc(bt.updated)}, ${Object.keys(bt.assets).length} activos): 3 meses después de una señal favorable, el activo rindió ${f('fava')} frente a su media antes de 2022 y ${f('favb')} desde 2022; tras «Precaución», ${f('unfa')} y ${f('unfb')}. Los rangos acertaron el ${c[4] ? (c[4] * 100).toFixed(0) : '–'}% a 1 mes, ${c[13] ? (c[13] * 100).toFixed(0) : '–'}% a 3 meses y ${c[52] ? (c[52] * 100).toFixed(0) : '–'}% a 12 meses (objetivo 80%). La ventaja es pequeña: sirve más para evitar caídas que para acertar subidas.</div>`); });
    $('#chkBtn').onclick = async () => { $('#chkBox').textContent = 'Comprobando los ' + assets.length + ' activos…'; showChk(await dataCheck(true).catch(() => null)); };
    $('#expBtn').onclick = () => { $('#backup').value = JSON.stringify({ assets, settings }); $('#backup').select(); };
    bindTR();
    $('#impBtn').onclick = () => { try { const j = JSON.parse($('#backup').value);
      if ((j.pos || j.quitar) && !j.assets) { // posiciones exactas del bróker: {"pos":{"id":[acciones, precio medio en €]}, "quitar":["id"]}
        let n = 0;
        const miss = [];
        // Activos vendidos del todo y sin plan: se quitan de la lista junto con sus órdenes.
        const gone = assets.filter(a => (j.quitar || []).includes(a.id));
        gone.forEach(a => { if (a.qty > 0) noteSold(a, j.date); });
        if (gone.length) { const syms = gone.map(a => a.yahoo); assets = assets.filter(a => !gone.includes(a)); settings.orders = orders().filter(o => !syms.includes(o.sym)); save('settings', settings); syncNotif(); }
        Object.entries(j.pos || {}).forEach(([id, [q, avg]]) => { let a = assets.find(x => x.id === id);
          // Si el activo está en la lista inicial pero aún no en el móvil, se añade al importar.
          if (!a) { const d = window.DEFAULT_ASSETS.find(x => x.id === id); if (d) { a = Object.assign({ qty: 0, cost: 0 }, d); assets.push(a); } else miss.push(id); }
          if (a && !(q > 0) && window.Portfolio.position(a).qty > 0) noteSold(a, j.date);
          if (a) { a.qty = q; a.avgEur = avg; a.costEur = q * avg; a.cost = 0; a.ops = []; delete a.seed; a.seeded = j.date ? 'exacta ' + j.date : 'exacta'; n++; } });
        // Lo vendido del todo ya no tiene nada que vender: fuera sus órdenes de venta.
        const zero = assets.filter(a => j.pos && j.pos[a.id] && !(+j.pos[a.id][0] > 0)).map(a => a.yahoo);
        if (zero.length) { settings.orders = orders().filter(o => !(o.side === 'venta' && zero.includes(o.sym))); save('settings', settings); syncNotif(); }
        persist(); clearCache(); toast(`Cargadas ${n} posiciones${gone.length ? `, quitado: ${gone.map(a => a.name).join(', ')}` : ''}${miss.length ? ` (no se encontró: ${miss.join(', ')})` : ''}`); stack.length = 0; current = { name: 'cartera' }; render(); return;
      }
      if (j.orders && !j.assets) { // órdenes limitadas: {"orders":[[símbolo Yahoo, nombre, "compra"|"venta", límite €, importe €, revisar?]]}
        settings.orders = j.orders.map(([sym, name, side, lim, e, chk]) => ({ id: Math.random().toString(36).slice(2, 9), sym, name: (assets.find(a => a.yahoo === sym) || {}).name || name, side, lim: +lim, eur: +e || null, check: !!chk }));
        save('settings', settings); syncNotif(); toast(`Cargadas ${settings.orders.length} órdenes`); stack.length = 0; current = { name: 'cartera' }; render(); return;
      }
      if (j.plans && !j.assets) { // planes de inversión: {"plans":[["id", € al mes, día]], "date": "AAAA-MM-DD"}
        const since = j.date || isoDay(new Date());
        j.plans.forEach(([id]) => { if (!assets.some(a => a.id === id)) { const d = window.DEFAULT_ASSETS.find(x => x.id === id); if (d) assets.push(Object.assign({ qty: 0, cost: 0 }, d)); } });
        persist();
        settings.plans = j.plans.filter(([id]) => assets.some(a => a.id === id)).map(([id, e, day]) => ({ id, eur: +e, day: +day, since }));
        save('settings', settings); toast(`Cargados ${settings.plans.length} planes de inversión`); return;
      }
      if (j.seed && !j.assets) { // formato corto: {"seed":{"id":[valor €, % desde la compra]}, "date": "..."}
        let n = 0;
        Object.entries(j.seed).forEach(([id, [v, pc]]) => { const a = assets.find(x => x.id === id); if (a) { a.seed = { valueEur: v, pct: pc / 100, date: j.date }; a.qty = 0; a.ops = []; n++; } });
        persist(); clearCache(); toast(`Cargadas ${n} posiciones`); stack.length = 0; current = { name: 'cartera' }; render(); return;
      }
      if (!Array.isArray(j.assets)) throw 0; assets = j.assets; settings = Object.assign(settings, { retired: [] }, j.settings || {}); persist(); save('settings', settings); toast('Importado'); renderSettings(); } catch (e) { toast('El texto no es una copia válida'); } };
    $('#repoBtn').onclick = () => { settings.dataRepo = $('#repo').value.trim(); save('settings', settings); clearCache(); toast('Guardado'); };
    $('#resetBtn').onclick = () => { if (!$('#resetBtn').dataset.sure) { $('#resetBtn').dataset.sure = 1; $('#resetBtn').textContent = 'Toca otra vez para confirmar (se borran tus cantidades)'; return; } assets = window.DEFAULT_ASSETS.map(a => Object.assign({ qty: 0, cost: 0 }, a)); persist(); renderSettings(); };
  }

  function renderEdit(id) {
    const isNew = !id;
    const a = isNew ? { id: 'a' + Date.now(), name: '', yahoo: '', type: 'Acción', sec: '', news: '', themes: [], qty: 0, cost: 0 } : assets.find(x => x.id === id);
    $('#title').textContent = isNew ? 'Añadir activo' : 'Editar ' + a.name;
    view.innerHTML = `<div class="card">
      ${isNew ? `<label>Buscar por nombre o ticker</label><input id="q" placeholder="ej. Microsoft, VWCE, BTC"><div id="results"></div>` : ''}
      <label>Nombre</label><input id="eName" value="${esc(a.name)}">
      <label>Símbolo en Yahoo Finance</label><input id="eYahoo" value="${esc(a.yahoo)}" autocapitalize="characters">
      <label>Tipo</label><select id="eType">${['Acción', 'ETF', 'Cripto', 'Materia prima', 'Fondo cotizado'].map(t => `<option ${t === a.type ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <label>Ticker en la SEC (solo si presenta cuentas en EE. UU.)</label><input id="eSec" value="${esc(a.sec || '')}" autocapitalize="characters">
      <label>Texto para buscar noticias</label><input id="eNews" value="${esc(a.news)}">
      <label>Temas geopolíticos que le afectan</label>
      <div class="pills" style="flex-wrap:wrap">${Object.entries(window.THEMES).map(([k, t]) => `<button class="pill ${(a.themes || []).includes(k) ? 'on' : ''}" data-th="${k}">${esc(t.label)}</button>`).join('')}</div>
      <div class="btns" style="margin-top:8px"><button class="btn" id="eSave">Guardar</button>${isNew ? '' : '<button class="btn danger" id="eDel">Quitar de la cartera</button>'}</div></div>`;
    const themes = new Set(a.themes || []);
    view.querySelectorAll('[data-th]').forEach(b => b.onclick = () => { const k = b.dataset.th; themes.has(k) ? themes.delete(k) : themes.add(k); b.classList.toggle('on'); });
    if (isNew) {
      let timer;
      $('#q').oninput = () => { clearTimeout(timer); timer = setTimeout(async () => {
        const q = $('#q').value.trim(); if (q.length < 2) return;
        const r = await http(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`);
        let quotes = []; try { quotes = JSON.parse(r.text).quotes || []; } catch (e) { /* nada */ }
        $('#results').innerHTML = quotes.map((x, i) => `<div class="asset" data-i="${i}"><div class="grow"><div class="name">${esc(x.shortname || x.longname || x.symbol)}</div><div class="small muted">${esc(x.symbol)} · ${esc(x.exchDisp || '')} · ${esc(x.typeDisp || '')}</div></div></div>`).join('') || '<div class="small muted">Sin resultados</div>';
        $('#results').querySelectorAll('[data-i]').forEach(el => el.onclick = () => {
          const x = quotes[+el.dataset.i];
          $('#eName').value = x.shortname || x.longname || x.symbol; $('#eYahoo').value = x.symbol; $('#eNews').value = x.shortname || x.symbol;
          const type = { EQUITY: 'Acción', ETF: 'ETF', CRYPTOCURRENCY: 'Cripto', FUTURE: 'Materia prima', MUTUALFUND: 'Fondo cotizado' }[x.quoteType] || 'Acción';
          $('#eType').value = type;
          if (type === 'Acción' && /^[A-Z.]{1,6}$/.test(x.symbol) && !x.symbol.includes('.')) $('#eSec').value = x.symbol;
          $('#results').innerHTML = '';
        });
      }, 400); };
    }
    $('#eSave').onclick = () => {
      Object.assign(a, { name: $('#eName').value.trim(), yahoo: $('#eYahoo').value.trim(), type: $('#eType').value, sec: $('#eSec').value.trim().toUpperCase(), news: $('#eNews').value.trim() || $('#eName').value.trim(), themes: [...themes] });
      if (!a.name || !a.yahoo) return toast('Faltan el nombre o el símbolo');
      delete a.note; delete a.resolveIsin;
      if (isNew) assets.push(a);
      persist(); toast('Guardado'); window.appBack();
    };
    if (!isNew) $('#eDel').onclick = () => { const b = $('#eDel'); if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Toca otra vez para confirmar'; return; } assets = assets.filter(x => x.id !== a.id); persist(); stack.length = 0; current = { name: 'ajustes' }; render(); };
  }

  function toast(msg) {
    const t = document.createElement('div');
    t.textContent = msg;
    t.style.cssText = 'position:fixed;left:50%;bottom:80px;transform:translateX(-50%);background:var(--card2);color:var(--text);border:1px solid var(--line);padding:10px 16px;border-radius:10px;z-index:20';
    document.body.appendChild(t); setTimeout(() => t.remove(), 1800);
  }

  // ---------- Notificaciones en el móvil (las envía Android aunque la app esté cerrada) ----------
  const NOTIF_DEF = { on: true, move: true, moveTh: 0.08, levels: true, ev: true, signal: true, fg: true, ins: true, max: 3, quiet: true, week: true };
  const notifCfg = () => Object.assign({}, NOTIF_DEF, settings.notif || {});
  function syncNotif() {
    if (!window.NativeNotif) return;
    try {
      const n = notifCfg(), P = window.Portfolio;
      const held = assets.filter(a => { try { return P.position(a).qty > 0; } catch (e) { return a.qty > 0; } });
      const lastFx = load('lastFx', {});
      const list = (held.length ? held : assets).map(a => ({ id: a.id, name: a.name, sym: a.yahoo, crypto: isCrypto(a), ls: lsIdOf(a), q: (() => { try { return P.position(a).qty || 0; } catch (e) { return 0; } })(), fx: lastFx[a.id] || 0,
        buy: (a.rules || {}).buyBelow || 0, sell: (a.rules || {}).sellAbove || 0, stop: (a.rules || {}).stopBelow || 0 }));
      window.NativeNotif.setConfig(JSON.stringify(Object.assign({}, n, { repo: settings.dataRepo, branch: settings.branch, assets: list,
        palerts: palerts().map(x => ({ k: x.k, sym: x.sym, name: x.name, id: x.id, v: x.v, ve: x.eur, ls: lsIdOf(assets.find(a => a.yahoo === x.sym)), eur: x.eur, below: x.below, what: x.what })).concat(orderAlerts()),
        events: (evFeedV || []).map(e => ({ k: e.k, date: e.date, title: e.title, text: e.text, id: e.id })) })));
    } catch (e) {}
  }
  function paListHtml() {
    const L = palerts(), hit = new Set(notifStatus().paHit || []);
    const W = { entrada: 'entrada recomendada', stop: 'caída fuerte', objetivo: 'objetivo' };
    return L.length ? L.map(x => `<div class="reason small row"><span class="grow"><b>${esc(x.name)}</b>: ${x.below ? 'si baja a' : 'si sube a'} ${num(x.eur, 2)} € (${W[x.what] || x.what})${hit.has(x.k) ? ' · <b class="up">✓ se cumplió</b>' : ''}</span><button class="icon" data-pdel="${esc(x.k)}">✕</button></div>`).join('')
      : '<div class="small muted">Aún no tienes. En Oportunidades, toca «🔔 Avísame…» en cualquier activo.</div>';
  }
  function notifStatus() { try { return JSON.parse(window.NativeNotif.status()); } catch (e) { return {}; } }
  function notifCard() {
    if (!window.NativeNotif) return '<div class="card"><h2>Notificaciones</h2><div class="small muted">Solo funcionan en la app instalada en el móvil.</div></div>';
    const n = notifCfg(), ck = (k, t, sub) => `<label class="row" style="gap:10px;align-items:flex-start;margin:8px 0"><input type="checkbox" data-nk="${k}" ${n[k] ? 'checked' : ''} style="width:auto;margin-top:3px"><span class="grow">${t}${sub ? `<div class="small muted">${sub}</div>` : ''}</span></label>`;
    return `<div class="card" id="notifCard"><h2>Notificaciones</h2>
      ${ck('on', '<b>Recibir avisos en el móvil</b>', 'La app revisa tu cartera cada 2 horas más o menos, aunque esté cerrada.')}
      <div id="notifOpts" style="${n.on ? '' : 'opacity:.45;pointer-events:none'}">
      ${ck('levels', 'Tus precios de aviso', 'Los que pones en «Mi posición» (comprar más, vender, salida) y los que activas con 🔔 en Oportunidades.')}
      ${ck('week', 'Resumen de la semana', 'El domingo por la tarde: lo que ha ganado o perdido tu cartera, frente al FTSE All-World, lo mejor y lo peor, y los eventos de la semana siguiente.')}
      ${ck('ev', 'Eventos importantes', 'El día antes de que tus empresas presenten resultados y de reuniones de bancos centrales u otros eventos de impacto alto que te afecten.')}
      ${ck('move', 'Movimientos fuertes del día', `Si un activo tuyo sube o baja más de <select id="nTh" style="width:auto;display:inline-block;padding:2px 6px;margin:0">${[0.05, 0.08, 0.1, 0.15].map(v => `<option value="${v}" ${v === n.moveTh ? 'selected' : ''}>${v * 100}%</option>`).join('')}</select> en un día (en criptos, 1,5 veces eso).`)}
      ${ck('signal', 'Cambios importantes de la señal', 'Cuando un activo pasa a «Comprar», «Reducir» o «Precaución», o sale de ahí. Una vez al día.')}
      ${ck('ins', 'Compras de directivos', 'Cuando un directivo compra acciones de su empresa con su dinero.')}
      ${ck('fg', 'Miedo o codicia extremos', 'Cuando el mercado entra en miedo extremo (15 o menos) o codicia extrema (85 o más).')}
      <label>Máximo de avisos al día</label><select id="nMax">${[1, 3, 5, 10].map(v => `<option ${v === n.max ? 'selected' : ''}>${v}</option>`).join('')}</select>
      ${ck('quiet', 'No avisar de noche', 'Entre las 22:00 y las 8:00 no llega nada.')}
      <div class="small muted">Si hay más avisos de los que caben, se juntan en una sola notificación.</div>
      <h3 style="margin-top:12px">🔔 Tus avisos de precio</h3><div id="paList">${paListHtml()}</div>
      </div>
      <div class="btns"><button class="btn sec" id="nTest">Probar</button><button class="btn sec" id="nNow">Comprobar ahora</button></div>
      <div class="small muted" id="nStat"></div></div>`;
  }
  function bindNotif() {
    if (!$('#notifCard')) return;
    const upd = () => { settings.notif = Object.assign(notifCfg(), { moveTh: +$('#nTh').value, max: +$('#nMax').value });
      $('#notifCard').querySelectorAll('[data-nk]').forEach(c => settings.notif[c.dataset.nk] = c.checked);
      save('settings', settings); syncNotif(); $('#notifOpts').style.cssText = settings.notif.on ? '' : 'opacity:.45;pointer-events:none';
      if (settings.notif.on) window.NativeNotif.askPermission(); showStat(); };
    $('#notifCard').querySelectorAll('[data-nk]').forEach(c => c.onchange = upd);
    const rebindPa = () => { $('#paList').innerHTML = paListHtml(); bindPa($('#paList'), rebindPa); }; bindPa($('#paList'), rebindPa);
    $('#nTh').onchange = upd; $('#nMax').onchange = upd;
    $('#nTest').onclick = () => { window.NativeNotif.askPermission(); window.NativeNotif.test(); setTimeout(showStat, 800); };
    $('#nNow').onclick = () => { window.NativeNotif.askPermission(); window.NativeNotif.runNow(); toast('Comprobando… te llegará una notificación'); setTimeout(showStat, 15000); };
    const showStat = () => { const st = notifStatus(); if (!$('#nStat')) return;
      $('#nStat').innerHTML = (st.perm === false ? '<div class="warn">El móvil no deja a la app enviar notificaciones. Toca «Probar» para dar permiso, o actívalo en los ajustes de Android.</div>' : '') +
        (st.last ? `Última revisión: ${new Date(st.last).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} (${st.lastPrices} precios). Avisos hoy: ${st.today}.` : 'Aún no ha hecho ninguna revisión.') +
        '<div style="margin-top:4px">Si no te llegan, en Android pon la batería de Mi Cartera en «Sin restricciones».</div>'; };
    showStat();
  }
  window.openAsset = id => { if (assets.some(a => a.id === id)) { stack.length = 0; current = { name: 'cartera' }; go('detalle', id); } };
  setTimeout(() => refreshEvents(), 8000);
  setTimeout(() => applyPlans().catch(() => {}), 4000);
  try { syncNotif(); if (window.NativeNotif && notifCfg().on && !settings.notifAsked) { settings.notifAsked = 1; save('settings', settings); window.NativeNotif.askPermission(); } } catch (e) {}

  render();
})();

// Sonda manual: precio de cada activo en LS Exchange (la bolsa de Trade Republic) y en su bolsa de origen (CNBC), con el cambio del BCE. Solo datos públicos.
import { DEFAULT_ASSETS } from './lib.mjs';
const UA = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36' };
const get = async (u, h = {}) => { try { const r = await fetch(u, { headers: { ...UA, ...h }, signal: AbortSignal.timeout(20000) }); return { s: r.status, t: await r.text() }; } catch (e) { return { s: 0, t: String(e) }; } };
const ISIN = { nvda: 'US67066G1040', vst: 'US92840M1027', mp: 'US5533681012', rddt: 'US75734B1008', tsm: 'US8740391003', poet: 'CA73044W3021', pdd: 'US7223041028', googl: 'US02079K3059', mitsu: 'JP3898400001', nucera: 'DE000NCA0001' };
const S = u => 'https://www.ls-tc.de/_rpc/json/' + u, iso = t => new Date(t).toISOString().slice(0, 16);
await Promise.all(DEFAULT_ASSETS.map(async a => {
  const q = a.isin || ISIN[a.id] || a.name.split(' ')[0];
  const r = await get(S(`.lstc/instrument/search/main?q=${encodeURIComponent(q)}&localeId=2`));
  let L = []; try { L = JSON.parse(r.t); } catch (e) {}
  if (!L.length) return console.log(a.id, q, r.s, 'SIN RESULTADO', r.t.slice(0, 80));
  const x = L[0], out = [];
  for (const qt of a.id === 'nvda' || a.id === 'gold' ? ['mid', 'bid', 'ask', 'last'] : ['mid']) {
    const c = await get(S(`instrument/chart/dataForInstrument?container=chart1&instrumentId=${x.id}&marketId=1&quotetype=${qt}&series=intraday,history,flags&localeId=2`));
    try { const j = JSON.parse(c.t), i = j.series.intraday.data, h = (j.series.history || {}).data || [], pl = (j.info.plotlines || [])[0];
      out.push(`${qt} intradía ${i.length} [${iso(i[0][0])} … ${iso(i[i.length - 1][0])}] = ${i[i.length - 1][1]} · vortag ${pl && pl.value} · hist ${h.length} [${h.length ? iso(h[0][0]) : ''}] ${h.slice(-3).map(p => iso(p[0]).slice(0, 10) + '=' + p[1]).join(' ')}`); } catch (e) { out.push(qt + ' ' + c.s + ' ' + c.t.slice(0, 150)); }
  }
  console.log(`${a.id} ${x.isin} «${x.displayname}» n=${L.length}\n   ` + out.join('\n   '));
}));
const m = { gold: 'PPFB-DE', water: 'IQQQ-DE', allworld: 'VWCE-DE', sp500: 'SXR8-DE', nucera: 'NCH2-DE', mitsu: '8058.T-JP', hynix: '000660-KR', japan: 'LCUJ-DE', china: 'ICGA-DE', copx: '4COP-DE', copper: 'OD7C-DE', btc: 'BTC.CB=', eth: 'ETH.CB=', sol: 'SOL.CB=' };
const c = await get('https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=' + encodeURIComponent(DEFAULT_ASSETS.map(a => m[a.id] || a.yahoo).concat(['EUR=', 'EURUSD=']).join('|')) + '&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json');
try { for (const x of [].concat(JSON.parse(c.t).FormattedQuoteResult.FormattedQuote)) console.log('CNBC', x.symbol, x.last, x.currencyCode, x.last_time, 'previo', x.previous_day_closing, x.change_pct, 'PER', x.pe, x.code); } catch (e) { console.log('cnbc', c.s, String(e)); }
for (const s of ['wst', 'nvda', 'googl', 'mp', 'vst', 'rddt', 'pdd', 'tsm', 'spcx']) { const r = await get(`https://api.nasdaq.com/api/analyst/${s}/targetprice`, { Accept: 'application/json', Origin: 'https://www.nasdaq.com', Referer: 'https://www.nasdaq.com/' }); try { console.log('objetivo', s, JSON.stringify(JSON.parse(r.t).data.consensusOverview)); } catch (e) { console.log('objetivo', s, r.s); } }

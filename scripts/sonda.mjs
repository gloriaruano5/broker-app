// Sonda manual: qué fuentes de precios responden desde GitHub y si coinciden entre sí. Solo datos públicos de mercado.
const UA = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36' };
const NH = { Accept: 'application/json', Origin: 'https://www.nasdaq.com', Referer: 'https://www.nasdaq.com/' };
const get = async (u, h = {}) => { try { const r = await fetch(u, { headers: { ...UA, ...h }, signal: AbortSignal.timeout(20000) }); return { s: r.status, t: await r.text() }; } catch (e) { return { s: 0, t: String(e) }; } };
const show = async (n, u, h, len = 700) => { const r = await get(u, h); console.log(`\n### ${n} [${r.s}]`, r.t.replace(/\s+/g, ' ').slice(0, len)); return r; };
await show('yahoo NVDA', 'https://query1.finance.yahoo.com/v8/finance/chart/NVDA?range=5d&interval=1d', {}, 1500);
await show('cnbc', 'https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=NVDA%7CMP%7CWST%7CRDDT%7CEUR%3D%7C%40GC.1%7CPPFB-DE%7CVWCE-DE%7C8058.T-JP&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json', {}, 6000);
await show('nasdaq info', 'https://api.nasdaq.com/api/quote/NVDA/info?assetclass=stocks', NH, 1500);
await show('nasdaq WST summary', 'https://api.nasdaq.com/api/quote/WST/summary?assetclass=stocks', NH, 1500);
await show('nasdaq WST target', 'https://api.nasdaq.com/api/analyst/WST/targetprice', NH, 1500);
await show('frankfurter', 'https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD,JPY,KRW,GBP');
await show('ecb', 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml', {}, 900);
await show('coinbase', 'https://api.coinbase.com/v2/prices/BTC-EUR/spot');
for (const isin of ['US67066G1040', 'IE00B4ND3602']) {
  const r = await show('ls-tc search ' + isin, 'https://www.ls-tc.de/_rpc/json/.lstc/instrument/search/main?q=' + isin + '&localeId=2', {}, 900);
  try { const id = JSON.parse(r.t)[0].id; await show('ls-tc chart ' + id, `https://www.ls-tc.de/_rpc/json/instrument/chart/dataForInstrument?container=chart1&instrumentId=${id}&marketId=1&quotetype=mid&series=intraday&localeId=2`, {}, 1500); } catch (e) { console.log(String(e)); }
}
await show('gettex/onvista', 'https://api.onvista.de/api/v1/instruments/query?searchValue=US67066G1040', {}, 900);
await show('google news', 'https://news.google.com/rss/search?q=NVIDIA%20when%3A7d&hl=es&gl=ES&ceid=ES:es', {}, 500);
await show('robots ls-tc', 'https://www.ls-tc.de/robots.txt', {}, 600);

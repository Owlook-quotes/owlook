// ---------- Dock: le liste di mercato di Yahoo Finance ----------
// Azioni e criptovalute: di tendenza, più scambiate, in maggior rialzo e ribasso della giornata. 25 righe per lista,
// come le pagine di Yahoo Finance (1-25). Caricato dal service worker (importScripts in background.js).
//   azioni:  tendenza = /v1/finance/trending/US (solo azioni ed ETF) con i dettagli da /v7/finance/quote;
//            più scambiate, rialzo, ribasso = screener predefiniti most_actives, day_gainers, day_losers
//   cripto:  le prime 100 per capitalizzazione (screener predefinito all_cryptocurrencies_us), ordinate qui per
//            volume o variazione; di tendenza = quelle che Yahoo segnala fra i titoli di tendenza
const DOCK_N = 25;
const DOCK_SCR = { ma: "most_actives", ga: "day_gainers", lo: "day_losers" };
const dockMem = {}; // chiave "s:ma" ecc. -> { at, v }
const dockJob = {};
// riga della tabella dai campi di Yahoo (screener e quote hanno gli stessi nomi)
function dockRow(q) {
  const n = (x) => (typeof x === "number" && isFinite(x) ? x : x && typeof x.raw === "number" ? x.raw : null);
  return {
    s: q.symbol, n: String(q.shortName || q.longName || q.symbol || "").slice(0, 60), qt: q.quoteType || null, cur: q.currency || null,
    p: n(q.regularMarketPrice), ch: n(q.regularMarketChange), pc: n(q.regularMarketChangePercent),
    v: n(q.regularMarketVolume), av: n(q.averageDailyVolume3Month), mc: n(q.marketCap),
    pe: n(q.trailingPE), w52: n(q.fiftyTwoWeekChangePercent), lo: n(q.fiftyTwoWeekLow), hi: n(q.fiftyTwoWeekHigh),
    v24: n(q.volume24Hr), sup: n(q.circulatingSupply),
  };
}
async function dockQuotes(symbols) { // dettagli completi (v7 con crumb), nell'ordine dato
  if (!symbols.length) return [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const c = await getCrumb(attempt > 0);
    if (!c) throw new Error("Yahoo: sessione non disponibile");
    const r = await getJSON(`${Y}/v7/finance/quote?symbols=${encodeURIComponent(symbols.join(","))}&crumb=${encodeURIComponent(c)}`, { credentials: "include" });
    if (r.status === 401 || r.status === 403) { crumb = null; continue; }
    if (!r.ok) throw new Error(`Yahoo ${r.status}`);
    const res = ((await r.json()).quoteResponse || {}).result || [], by = new Map(res.map((q) => [q.symbol, q]));
    return symbols.map((s) => by.get(s)).filter(Boolean);
  }
  throw new Error("Yahoo: accesso negato");
}
async function dockScreener(id, count) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const c = await getCrumb(attempt > 0);
    const r = await getJSON(`${Y}/v1/finance/screener/predefined/saved?scrIds=${id}&count=${count}&formatted=false&lang=en-US&region=US${c ? `&crumb=${encodeURIComponent(c)}` : ""}`, { credentials: "include" });
    if ((r.status === 401 || r.status === 403) && attempt === 0) { crumb = null; continue; }
    if (!r.ok) throw new Error(`Yahoo ${r.status}`);
    const j = await r.json(), fe = j && j.finance && j.finance.error;
    if (fe) throw new Error(`Yahoo: ${fe.description || fe.code || "errore"}`);
    return ((((j.finance || {}).result || [])[0] || {}).quotes) || [];
  }
  return [];
}
async function dockTrending(count) {
  const r = await getJSON(`${Y}/v1/finance/trending/US?count=${count}&lang=en-US&region=US`);
  if (!r.ok) throw new Error(`Yahoo ${r.status}`);
  const j = await r.json();
  return ((((j.finance || {}).result || [])[0] || {}).quotes || []).map((x) => x.symbol).filter(Boolean);
}
async function dockBuild(m, k) {
  if (m === "s") {
    if (k === "tr") {
      const syms = await dockTrending(50);
      const q = await dockQuotes(syms);
      return { rows: q.filter((x) => x.quoteType === "EQUITY" || x.quoteType === "ETF").slice(0, DOCK_N).map(dockRow) };
    }
    return { rows: (await dockScreener(DOCK_SCR[k], DOCK_N)).slice(0, DOCK_N).map(dockRow) };
  }
  // criptovalute: le prime 100 per capitalizzazione, una sola richiesta per tre liste
  const all = (await dockAllCrypto()).map(dockRow).filter((x) => x.p != null);
  if (k === "tr") {
    let syms = [];
    try { syms = await dockTrending(100); } catch (_) {}
    const set = new Set(syms), got = all.filter((x) => set.has(x.s)).sort((a, b) => syms.indexOf(a.s) - syms.indexOf(b.s));
    // pochi o nessuno fra i titoli di tendenza: le più scambiate, e lo dico
    if (got.length >= 5) return { rows: got.slice(0, DOCK_N) };
    return { rows: all.slice().sort((a, b) => (b.v || 0) - (a.v || 0)).slice(0, DOCK_N), fb: 1 };
  }
  const by = k === "ma" ? (a, b) => (b.v || 0) - (a.v || 0) : k === "ga" ? (a, b) => (b.pc ?? -1e9) - (a.pc ?? -1e9) : (a, b) => (a.pc ?? 1e9) - (b.pc ?? 1e9);
  return { rows: all.slice().sort(by).slice(0, DOCK_N) };
}
let dockCry = null;
async function dockAllCrypto() {
  if (dockCry && Date.now() - dockCry.at < 50000) return dockCry.v;
  const v = await dockScreener("all_cryptocurrencies_us", 100);
  dockCry = { at: Date.now(), v };
  return v;
}
// una lista; in memoria per un minuto (le pagine di Yahoo si aggiornano più o meno così)
async function dockList(m, k, force) {
  m = m === "c" ? "c" : "s"; k = ["tr", "ma", "ga", "lo"].includes(k) ? k : "tr";
  const key = `${m}:${k}`, c = dockMem[key];
  if (c && !force && Date.now() - c.at < 60000) return c.v;
  if (!dockJob[key]) dockJob[key] = (async () => {
    try {
      const v = { at: Date.now(), m, k, ...(await dockBuild(m, k)) };
      dockMem[key] = { at: Date.now(), v };
      return v;
    } catch (e) {
      const old = dockMem[key];
      return old ? { ...old.v, err: String(e.message || e).slice(0, 120) } : { at: Date.now(), m, k, rows: [], err: String(e.message || e).slice(0, 120) };
    }
  })().finally(() => { delete dockJob[key]; });
  return dockJob[key];
}
chrome.runtime.onMessage.addListener((msg, _sender, send) => {
  if (msg && msg.type === "dock") { dockList(msg.m, msg.k, !!msg.force).then(send, (e) => send({ rows: [], err: String(e.message || e) })); return true; }
});
// la vecchia sezione Segnali (fino alla 1.89 beta): via promemoria, risultati salvati e liste create da lei
chrome.alarms.clear("sgmorn"); chrome.alarms.clear("sgscan"); chrome.alarms.clear("sgeve"); chrome.alarms.clear("sgmon");
chrome.storage.local.remove(["sgres", "sgprog", "sghist"]).catch(() => {});
chrome.storage.local.get("lists").then((v) => {
  if (Array.isArray(v.lists) && v.lists.some((l) => l && (l.id === "sgi" || l.id === "sgo"))) chrome.storage.local.set({ lists: v.lists.filter((l) => !(l && (l.id === "sgi" || l.id === "sgo"))) });
}, () => {});

/* ---------------- alerts for companies' new SEC filings (local) ----------------
   Research > Filings: "Alert me to SYM's filings" and "And all my holdings'". The tab that checks the alerts
   (js/alerts.js isAlertLeader) reads each followed company's filings every CHECK_MS (the server keeps them 15
   minutes) and hands the new ones (research-model.js filingCheck: annual, quarterly and news reports, active stakes
   above 5%) to the alerts' delivery: the history, the toast, the sound, the notification and Telegram. A company is
   read once when it is followed, to learn its newest filing; only filings after that one alert.
   Saved (js/sync.js): doc.filingFollow = {syms: [SYM], holdings: bool} and doc.filingSeen = {SYM: {id, date}}. */
import { getDoc, commit } from "./sync.js";
import { fetchFilings, isAbortError } from "./api.js";
import { isAlertLeader, deliverExternal } from "./alerts.js";
import { heldSymbols } from "./portfolio.js";
import { isQuoteless } from "./userdata.js";
import { filingCheck } from "./research-model.js";
import { setFilingFollow } from "./research.js";

export const CHECK_MS = 30 * 60000, TICK_MS = 60000, FOLLOW_MAX = 100;
const K = s => String(s || "").trim().toUpperCase();
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
export const filingStats = { runs: 0, asks: 0, failed: 0, fired: 0 };

/** The choices: {syms, holdings}. */
function follow(){
  const f = isObj(getDoc()?.filingFollow) ? getDoc().filingFollow : {};
  const syms = [...new Set((Array.isArray(f.syms) ? f.syms : []).filter(s => typeof s === "string" && s).map(K))].slice(0, FOLLOW_MAX);
  return { syms, holdings: f.holdings === true };
}
function setFollow(patch){
  const d = getDoc(); if(!d) return;
  d.filingFollow = { ...follow(), ...patch };
  commit();
  setTimeout(tick, 2000);                    // a company just followed: its newest filing now (in the checking tab)
}
const seenNow = () => isObj(getDoc()?.filingSeen) ? getDoc().filingSeen : {};
/** The companies followed now: the chosen ones, and every holding while that is on. */
export function followed(){
  const f = follow(), out = new Set(f.syms);
  if(f.holdings) for(const s of heldSymbols()) out.add(K(s));
  return [...out].filter(s => s && !isQuoteless(s));
}

let lastRun = 0, busy = false;
/** Read the filings of `syms` (all followed: a full check) and deliver what is new. */
async function run(syms, full){
  if(busy || !syms.length) return;
  busy = true; filingStats.runs++;
  const fired = [], seen = {};
  try{
    for(const s of syms){
      let r;
      try{ filingStats.asks++; r = await fetchFilings(s, { channel: "filing-alert:" + s, timeout: 60000 }); }
      catch(e){ if(!isAbortError(e)) filingStats.failed++; continue; }
      const logged = new Set((getDoc()?.alertLog || []).map(e => e && e.alertId));
      const c = filingCheck(s, r?.data?.filings, seenNow()[s] || null, logged);
      fired.push(...c.entries);
      if(c.seen) seen[s] = c.seen;
    }
  } finally { busy = false; }
  if(full) lastRun = Date.now();
  const d = getDoc(); if(!d) return;
  const now = followed(), next = { ...seenNow(), ...seen };
  for(const s of Object.keys(next)) if(!now.includes(s)) delete next[s];      // one no longer followed
  if(JSON.stringify(next) !== JSON.stringify(seenNow())){ d.filingSeen = next; commit(); }
  if(fired.length && deliverExternal(fired)) filingStats.fired += fired.length;
}
/** Every TICK_MS in the checking tab: the full check when it is due, else the companies not read yet. */
function tick(){
  if(busy || !isAlertLeader()) return;
  const syms = followed(); if(!syms.length) return;
  if(Date.now() - lastRun >= CHECK_MS) run(syms, true);
  else { const seen = seenNow(), fresh = syms.filter(s => !seen[s]); if(fresh.length) run(fresh, false); }
}
export function initFilingAlerts(){
  setFilingFollow({
    on: s => follow().syms.includes(K(s)),
    set: (s, on) => { const k = K(s), l = follow().syms.filter(x => x !== k); setFollow({ syms: on ? [...l, k] : l }); },
    holdings: () => follow().holdings,
    setHoldings: on => setFollow({ holdings: !!on }),
  });
  setInterval(tick, TICK_MS);
  setTimeout(tick, 15000);
}
/** What is followed and seen (tests, the console). */
export function filingAlertsInfo(){ return { follow: follow(), followed: followed(), seen: { ...seenNow() }, lastRun, busy, stats: { ...filingStats } }; }

/* ---------------- item 40: the command palette's matching (pure, no DOM) ----------------
   fuzzyScore(query, text, more): how well the words typed name `text` (a command's label), or the words in
   `more` (its group, its keywords) a little less well. Every word typed must match; 0 = no match.
   A word matches, from best to worst: the whole label, the label's start, the start of a word, the first
   letters of consecutive words ("tr" = "Total return"), any place inside a word (two letters or more), and an
   abbreviation, each letter either right after the one before it or at the start of a word ("bband" = Bollinger
   bands). The last one is a WEAK match: a ticker typed for a symbol ("AAPL") can abbreviate a command by
   accident, so the palette lists weak matches under the symbols and never runs one before the symbol search
   has answered. */

export const STRONG = 40;
const norm = s => String(s ?? "").toLowerCase();
const isWordChar = c => /[\p{L}\p{N}]/u.test(c);
/** The indexes at which a word starts in `s`. */
function starts(s){
  const out = [];
  for(let i = 0; i < s.length; i++) if(isWordChar(s[i]) && (i === 0 || !isWordChar(s[i - 1]))) out.push(i);
  return out;
}
/** "bband" in "bollinger bands": each letter right after the last one matched, or at a word's start. */
function abbreviates(q, s, at){
  const ok = new Set(at);
  const walk = (i, prev) => {
    if(i === q.length) return true;
    for(let j = prev + 1; j < s.length; j++){
      if(s[j] !== q[i] || !(j === prev + 1 && prev >= 0 || ok.has(j))) continue;
      if(walk(i + 1, j)) return true;
    }
    return false;
  };
  return walk(0, -1);
}
function wordScore(q, s){
  if(!q || !s) return 0;
  if(s === q) return 100;
  if(s.startsWith(q)) return 92;
  const at = starts(s);
  const w = at.findIndex(i => s.startsWith(q, i));
  if(w > 0) return 82 - Math.min(w, 6);
  if(q.length >= 2){
    const initials = at.map(i => s[i]).join("");
    if(initials.startsWith(q)) return 70;
    if(s.includes(q)) return q.length >= 3 ? 55 : 42;
    if(q.length <= 8 && abbreviates(q, s, at)) return 20;
  }
  return 0;
}
/** 0 (no match) to 100; under STRONG it is a weak match (the header). */
export function fuzzyScore(query, text, more = ""){
  const words = norm(query).split(/\s+/).filter(Boolean);
  if(!words.length) return 0;
  const label = norm(text).trim(), extra = norm(more).trim();
  const whole = words.length > 1 ? wordScore(words.join(" "), label) : 0;       // "log sc" = "Log scale"
  let sum = 0, weak = false;
  for(const w of words){
    const a = wordScore(w, label), b = extra ? wordScore(w, extra) : 0;
    const s = Math.max(a, b >= 70 ? b * 0.7 : 0);              // a keyword from its start only
    if(!s) return whole >= STRONG ? whole : 0;
    if(s < STRONG) weak = true;
    sum += s;
  }
  let score = sum / words.length;
  if(weak) score = Math.min(score, STRONG - 1);                // one word that only abbreviates: weak as a whole
  score = Math.max(score, whole);
  return Math.max(1, score - Math.min(label.length, 60) / 60);  // of two alike, the shorter label
}

/* 2.3.3: a company name typed wrong ("mircosoft"), once the symbol search found nothing: the closest names. */
const KNOWN = `AAPL Apple|MSFT Microsoft|NVDA Nvidia|GOOGL Alphabet|GOOGL Google|AMZN Amazon|META Meta Platforms|META Facebook|TSLA Tesla|BRK-B Berkshire Hathaway|AVGO Broadcom|TSM Taiwan Semiconductor
LLY Eli Lilly|JPM JPMorgan Chase|JPM JP Morgan|V Visa|MA Mastercard|WMT Walmart|COST Costco|NFLX Netflix|ORCL Oracle|XOM Exxon Mobil|CVX Chevron|UNH UnitedHealth|JNJ Johnson & Johnson|PG Procter & Gamble
HD Home Depot|KO Coca-Cola|PEP PepsiCo|ABBV AbbVie|MRK Merck|PFE Pfizer|MRNA Moderna|AMD Advanced Micro Devices|INTC Intel|QCOM Qualcomm|MU Micron|TXN Texas Instruments|ASML ASML|ARM Arm Holdings|AMAT Applied Materials
CRM Salesforce|ADBE Adobe|CSCO Cisco|IBM IBM|NOW ServiceNow|PLTR Palantir|SNOW Snowflake|CRWD CrowdStrike|PANW Palo Alto Networks|SHOP Shopify|UBER Uber|ABNB Airbnb|BKNG Booking|PYPL PayPal|XYZ Block|COIN Coinbase|HOOD Robinhood
MSTR MicroStrategy|SPOT Spotify|RBLX Roblox|DELL Dell|HPQ Hewlett Packard|SMCI Super Micro Computer|BAC Bank of America|WFC Wells Fargo|GS Goldman Sachs|MS Morgan Stanley|C Citigroup|AXP American Express|BLK BlackRock|SCHW Charles Schwab
BA Boeing|LMT Lockheed Martin|CAT Caterpillar|DE Deere|GE General Electric|GM General Motors|F Ford|TM Toyota|HMC Honda|RIVN Rivian|LCID Lucid|NIO Nio|MCD McDonald's|SBUX Starbucks|CMG Chipotle|NKE Nike|LULU Lululemon|TGT Target|DIS Disney
CMCSA Comcast|T AT&T|VZ Verizon|TMUS T-Mobile|UPS United Parcel Service|FDX FedEx|DAL Delta Air Lines|AAL American Airlines|UAL United Airlines|GME GameStop|AMC AMC Entertainment|BABA Alibaba|BIDU Baidu|SONY Sony|NVO Novo Nordisk|SAP SAP
BTC-USD Bitcoin|ETH-USD Ethereum|SOL-USD Solana|XRP-USD Ripple|DOGE-USD Dogecoin|ADA-USD Cardano`.split(/[|\n]/).map(x => ({ symbol: x.slice(0, x.indexOf(" ")), name: x.slice(x.indexOf(" ") + 1) }));
const plain = s => norm(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/ (?:inc|corp|corporation|company|co|plc|ltd|limited|ag|se|sa|nv)$/, "");
/** Letters changed, missing, added or swapped with the next between `a` and `b`; `max` + 1 when more than `max`. */
function apart(a, b, max){
  if(Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null, prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for(let i = 1; i <= a.length; i++){
    const row = [i];
    for(let j = 1; j <= b.length; j++){
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if(prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], prev2[j - 2] + 1);
    }
    prev2 = prev; prev = row;
  }
  return Math.min(prev[b.length], max + 1);
}
/** The names closest to `query` ([{symbol, name}], the closest first, at most `limit`): among `own` (the user's symbols with
    the names on screen) and the well-known ones, one letter off, two from eight letters on. Under four letters: none. */
export function nearNames(query, own = [], limit = 3){
  const q = plain(query);
  if(q.length < 4) return [];
  const max = q.length >= 8 ? 2 : 1, best = new Map();
  for(const x of [...own, ...KNOWN]){
    if(!x?.symbol) continue;
    const name = plain(x.name), words = new Set([name, name.split(" ")[0], plain(x.symbol)]);
    let d = max + 1;
    for(const w of words) if(w.length >= 4) d = Math.min(d, apart(q, w, max));
    if(d <= max && !(best.get(x.symbol)?.d <= d)) best.set(x.symbol, { d, symbol: x.symbol, name: x.name || "" });
  }
  return [...best.values()].sort((a, b) => a.d - b.d).slice(0, limit).map(({ symbol, name }) => ({ symbol, name }));
}

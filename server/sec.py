# Local addition: company statements and filings from the SEC, and Yahoo's whole-market screener.
#   GET /api/company?symbol=AAPL   annual and quarterly income statement, balance sheet and cash flow
#                                  (data.sec.gov companyfacts, 12 h)
#   GET /api/filings?symbol=AAPL   the newest filings with a link to each document (submissions, 15 min)
#   GET /api/screen?f=pe:lt:15,roe:gt:20&sector=...&sort=mcap&dir=desc&offset=0   US-listed shares by fundamentals (5 min)
# The SEC files by CIK, not ticker: the number ends every link in Yahoo's secFilings (".../AAPL/<accession>_320193").
# www.sec.gov's own ticker list is never asked: it refuses a client that sends no contact address.
import datetime
import json
import math
import re
import urllib.parse

from .cache import error_body
from .upstream import CrumbUnavailable, UpstreamError

SEC_DATA = "https://data.sec.gov/"
SEC_UA = "Chartbook/2.1 (local desktop app)"
SEC_TIMEOUT = 30            # a large bank's facts are 8 MB
TTL_CIK = 24 * 3600
TTL_FACTS = 12 * 3600
TTL_FILINGS = 15 * 60
TTL_SCREEN = 300
FILINGS_KEPT = 400
MAX_CIKS = 3
MAX_ANNUAL, MAX_QUARTERS = 20, 48
CIK_RE = re.compile(r"_(\d{1,10})$")
# The reports whose figures the statements are made of, each with its amendments (/A). A proxy statement (DEF 14A) gives
# net income too, under rules of its own. A year comes from a yearly report: a 10-Q may give the last 12 months.
ANNUAL_FORMS = ("10-K", "20-F", "40-F")
PERIODIC_FORMS = (*ANNUAL_FORMS, "10-Q")
YEAR_DAYS = (340, 385)      # first day to last
QUARTER_DAYS = (75, 119)    # 12 to 17 weeks: a 52-week year of 12, 12, 12 and 16 weeks has a long quarter
END_SLACK = 7               # days between two ends of one period (a 52-week year's own end, and the month's)

# ---- statement lines: id -> (what it is, tags in order of preference; us-gaap and ifrs-full names never clash here)
#   flow  an amount over a period (a quarter is worked out from year-to-date figures when it is not reported)
#   avg   an average over a period (never subtracted), share = its split adjustment multiplies
#   per   per share over a period, its split adjustment divides
#   at    an amount on a day
LINES = {
    "revenue": ("flow", "Revenues RevenueFromContractWithCustomerExcludingAssessedTax RevenueFromContractWithCustomerIncludingAssessedTax "
                        "SalesRevenueNet RevenuesNetOfInterestExpense SalesRevenueGoodsNet Revenue RevenueFromContractsWithCustomers"),
    "cogs": ("flow", "CostOfRevenue CostOfGoodsAndServicesSold CostOfGoodsSold CostOfSales"),
    "gross": ("flow", "GrossProfit"),
    "rnd": ("flow", "ResearchAndDevelopmentExpense ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost"),
    "sga": ("flow", "SellingGeneralAndAdministrativeExpense GeneralAndAdministrativeExpense SellingGeneralAndAdministrativeExpenseIFRS"),
    "opinc": ("flow", "OperatingIncomeLoss ProfitLossFromOperatingActivities"),
    "interest": ("flow", "InterestExpense InterestExpenseNonoperating InterestExpenseDebt FinanceCosts"),
    "pretax": ("flow", "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest "
                       "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments ProfitLossBeforeTax"),
    "tax": ("flow", "IncomeTaxExpenseBenefit IncomeTaxExpenseContinuingOperations"),
    "netinc": ("flow", "NetIncomeLoss ProfitLossAttributableToOwnersOfParent NetIncomeLossAvailableToCommonStockholdersBasic ProfitLoss"),
    "eps": ("per", "EarningsPerShareDiluted EarningsPerShareBasicAndDiluted DilutedEarningsLossPerShare"),
    "dps": ("per", "CommonStockDividendsPerShareDeclared CommonStockDividendsPerShareCashPaid"),
    "shares": ("avg", "WeightedAverageNumberOfDilutedSharesOutstanding WeightedAverageNumberOfShareOutstandingBasicAndDiluted AdjustedWeightedAverageShares"),
    "cash": ("at", "CashAndCashEquivalentsAtCarryingValue CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents CashAndDueFromBanks CashAndCashEquivalents"),
    "stinv": ("at", "MarketableSecuritiesCurrent ShortTermInvestments AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
    "receivables": ("at", "AccountsReceivableNetCurrent ReceivablesNetCurrent TradeAndOtherCurrentReceivables"),
    "inventory": ("at", "InventoryNet Inventories"),
    "curassets": ("at", "AssetsCurrent CurrentAssets"),
    "ppe": ("at", "PropertyPlantAndEquipmentNet PropertyPlantAndEquipment"),
    "goodwill": ("at", "Goodwill"),
    "intangibles": ("at", "IntangibleAssetsNetExcludingGoodwill FiniteLivedIntangibleAssetsNet"),
    "assets": ("at", "Assets"),
    "payables": ("at", "AccountsPayableCurrent AccountsPayableAndAccruedLiabilitiesCurrent TradeAndOtherCurrentPayables"),
    "curliab": ("at", "LiabilitiesCurrent CurrentLiabilities"),
    "ltdebt": ("at", "LongTermDebtNoncurrent LongTermDebtAndCapitalLeaseObligations LongtermBorrowings NoncurrentPortionOfNoncurrentBondsIssued"),
    "liabilities": ("at", "Liabilities"),
    "retained": ("at", "RetainedEarningsAccumulatedDeficit RetainedEarnings"),
    "equity": ("at", "StockholdersEquity EquityAttributableToOwnersOfParent StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest Equity"),
    "cfo": ("flow", "NetCashProvidedByUsedInOperatingActivities NetCashProvidedByUsedInOperatingActivitiesContinuingOperations CashFlowsFromUsedInOperatingActivities"),
    "da": ("flow", "DepreciationDepletionAndAmortization DepreciationAmortizationAndAccretionNet DepreciationAndAmortization DepreciationAndAmortisationExpense Depreciation"),
    "sbc": ("flow", "ShareBasedCompensation"),
    "capex": ("flow", "PaymentsToAcquirePropertyPlantAndEquipment PaymentsToAcquireProductiveAssets PaymentsToAcquireOtherPropertyPlantAndEquipment "
                      "PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities"),
    "acquisitions": ("flow", "PaymentsToAcquireBusinessesNetOfCashAcquired"),
    "cfi": ("flow", "NetCashProvidedByUsedInInvestingActivities CashFlowsFromUsedInInvestingActivities"),
    "divpaid": ("flow", "PaymentsOfDividendsCommonStock PaymentsOfDividends DividendsPaidClassifiedAsFinancingActivities"),
    "buybacks": ("flow", "PaymentsForRepurchaseOfCommonStock PaymentsToAcquireOrRedeemEntitysShares"),
    "debtissued": ("flow", "ProceedsFromIssuanceOfLongTermDebt ProceedsFromIssuanceOfDebt ProceedsFromDebtNetOfIssuanceCosts"),
    "debtrepaid": ("flow", "RepaymentsOfLongTermDebt RepaymentsOfDebt"),
    "cff": ("flow", "NetCashProvidedByUsedInFinancingActivities CashFlowsFromUsedInFinancingActivities"),
    # parts of the total debt, folded into `debt` below
    "_debt": ("at", "LongTermDebt LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities NotesPayable DebtInstrumentCarryingAmount"),
    "_debtcur": ("at", "DebtCurrent"),
    "_ltcur": ("at", "LongTermDebtCurrent LongTermDebtAndCapitalLeaseObligationsCurrent CurrentPortionOfLongtermBorrowings"),
    "_short": ("at", "ShortTermBorrowings CommercialPaper OtherShortTermBorrowings ShorttermBorrowings"),
}


def _day(s):
    return datetime.date.fromisoformat(s).toordinal()


def main_currency(facts):
    """The currency the company reports in: the one most of its total assets are given in."""
    for tag in ("Assets", "EquityAndLiabilities", "NetIncomeLoss", "ProfitLoss"):
        units = {}
        for tax in ("us-gaap", "ifrs-full"):
            for u, rows in (((facts.get(tax) or {}).get(tag) or {}).get("units") or {}).items():
                if re.fullmatch(r"[A-Z]{3}", u):
                    units[u] = units.get(u, 0) + len(rows)
        if units:
            return max(units, key=units.get)
    return "USD"


def _unit(kind, cur):
    return "shares" if kind == "avg" else f"{cur}/shares" if kind == "per" else cur


def split_factor(filed, splits):
    """New shares per old one for a figure filed on `filed`: every split after that day."""
    f = 1.0
    for day, ratio in splits:
        if day > filed:
            f *= ratio
    return f


def tag_periods(rows, kind, splits, worked=None):
    """One tag's facts -> ({end: value} for years, {end: value} for quarters). The fact filed last wins (a restatement).
    `worked`: a set that takes the ends of the quarters worked out by subtraction."""
    latest = {}
    for r in rows:
        v, end = r.get("val"), r.get("end")
        if not isinstance(v, (int, float)) or isinstance(v, bool) or not end:
            continue
        form = str(r.get("form") or "").removesuffix("/A")
        if form not in PERIODIC_FORMS:
            continue
        if kind != "at":
            if not r.get("start"):
                continue
            if form not in ANNUAL_FORMS and YEAR_DAYS[0] <= _day(end) - _day(r["start"]) <= YEAR_DAYS[1]:
                continue
        key = (r.get("start") if kind != "at" else None, end)
        old = latest.get(key)
        if old is None or r.get("filed", "") >= old[0]:
            latest[key] = (r.get("filed", ""), v)
    if kind in ("avg", "per") and splits:
        latest = {k: (f, v * split_factor(f, splits) if kind == "avg" else v / split_factor(f, splits)) for k, (f, v) in latest.items()}
    if kind == "at":
        at = {end: v for (_, end), (_, v) in latest.items()}
        return at, dict(at)
    years, quarters, by_start = {}, {}, {}
    for (start, end), (_, v) in latest.items():
        n = _day(end) - _day(start)
        if YEAR_DAYS[0] <= n <= YEAR_DAYS[1]:
            years[end] = v
        if QUARTER_DAYS[0] <= n <= QUARTER_DAYS[1]:
            quarters[end] = v
        if n <= YEAR_DAYS[1]:
            by_start.setdefault(start, []).append((end, v))
    if kind != "avg":
        # year to date less the year to date a quarter earlier (a cash flow statement's only form; every fourth quarter)
        for rows_ in by_start.values():
            rows_.sort()
            for (e0, v0), (e1, v1) in zip(rows_, rows_[1:]):
                if QUARTER_DAYS[0] <= _day(e1) - _day(e0) <= QUARTER_DAYS[1] and e1 not in quarters:
                    quarters[e1] = v1 - v0
                    if worked is not None:
                        worked.add(e1)
    return years, quarters


def merge_ends(src, ends):
    """The periods of `ends`, oldest first: [(end, lines)]. Ends up to END_SLACK days apart are one period: the end with the
    most lines (the later of two alike), and from the others only the lines it lacks. A balance sheet or a cash flow statement
    dated that near joins it too; a lone figure of another day does not."""
    day = {e: _day(e) for e in src}
    groups = []
    for e in sorted(ends):
        if groups and day[e] - day[groups[-1][0]] <= END_SLACK:
            groups[-1].append(e)
        else:
            groups.append([e])
    out = []
    for g in groups:
        end = max(g, key=lambda e: (len(src[e]), e))
        lines = dict(src[end])
        near = [e for e in src if e != end and (e in g or (e not in ends and abs(day[e] - day[end]) <= END_SLACK
                                                           and ("assets" in src[e] or "cfo" in src[e])))]
        for e in sorted(near, key=lambda e: (abs(day[e] - day[end]), e)):
            for line, v in src[e].items():
                lines.setdefault(line, v)
        out.append((end, lines))
    return out


def _share_power(p):
    """The power of ten (0, 3, 6, -3, -6) the share count is away from net income / earnings per share, or None when the period
    cannot tell."""
    if p.get("_worked") or not (p.get("shares") and p.get("eps") and p.get("netinc")):
        return None
    away = math.log10(abs(p["shares"] * p["eps"] / p["netinc"]))
    power = 3 * round(away / 3)
    return power if abs(power) in (3, 6) and abs(away - power) < 0.4 else 0


def fix_shares(periods):
    """Share counts filed in thousands or millions as if they were shares (or the other way), put right in place. A count that
    fits the other periods' as it is stays: there the earnings per share or the net income is the one off."""
    powers = [_share_power(p) for p in periods]
    good = sorted(p["shares"] for p, n in zip(periods, powers) if n == 0 and p["shares"] > 0)
    usual = good[len(good) // 2] if good else None
    for p, n in zip(periods, powers):
        if not n or p["shares"] < 0:
            continue
        right = p["shares"] / 10 ** n if n > 0 else p["shares"] * 10 ** -n
        if usual is None or abs(math.log10(right / usual)) < abs(math.log10(p["shares"] / usual)):
            p["shares"] = right


def _derive(p):
    """What a filer may leave out, from what it gives."""
    g = p.get
    if g("gross") is None and g("revenue") is not None and g("cogs") is not None:
        p["gross"] = p["revenue"] - p["cogs"]
    if g("liabilities") is None and g("assets") is not None and g("equity"):
        p["liabilities"] = p["assets"] - p["equity"]
    if g("cfo") is not None and g("capex") is not None:
        p["fcf"] = p["cfo"] - p["capex"]
    # (not from an EPS worked out by subtraction: the quarters' EPS do not add up to the year's)
    if g("shares") is None and g("eps") and g("netinc") is not None and not g("_worked"):
        p["shares"] = p["netinc"] / p["eps"]
    cur = g("_debtcur")
    if cur is None and (g("_ltcur") is not None or g("_short") is not None):
        cur = (g("_ltcur") or 0) + (g("_short") or 0)
    if g("ltdebt") is not None:
        p["debt"] = p["ltdebt"] + (cur or 0)
    elif g("_debt") is not None:
        p["debt"] = p["_debt"] + (g("_short") or 0)
        p["ltdebt"] = p["_debt"]
    # (short-term debt alone is no total: a filer whose long-term debt has no tag here shows none rather than too little)
    if g("equity") == 0:
        del p["equity"]
    if cur is not None:
        p["stdebt"] = cur
    for k in [k for k in p if k.startswith("_")]:
        del p[k]
    return p


def statements(doc, splits=()):
    """companyfacts JSON -> {name, cik, currency, annual: [...], quarterly: [...]}, oldest first. A period is one the
    net income or revenue is given for; balance sheet lines join it by its last day (merge_ends)."""
    facts = doc.get("facts")
    if not isinstance(facts, dict):
        raise ValueError("not a companyfacts answer")
    cur = main_currency(facts)
    years, quarters = {}, {}
    ends_y, ends_q, eps_worked = set(), set(), set()
    for line, (kind, tags) in LINES.items():
        ys, qs = {}, {}
        for tag in tags.split():
            for tax in ("us-gaap", "ifrs-full"):
                rows = (((facts.get(tax) or {}).get(tag) or {}).get("units") or {}).get(_unit(kind, cur))
                if not rows:
                    continue
                worked = set()
                y, q = tag_periods(rows, kind, splits, worked)
                if line == "eps":
                    eps_worked |= {end for end in worked if end not in qs}
                for into, got in ((ys, y), (qs, q)):
                    for end, v in got.items():
                        into.setdefault(end, v)         # the first tag that has the period
        if line in ("revenue", "netinc"):
            ends_y |= set(ys)
            ends_q |= set(qs)
        for end, v in ys.items():
            years.setdefault(end, {})[line] = v
        for end, v in qs.items():
            quarters.setdefault(end, {})[line] = v
    for end in eps_worked:
        quarters[end]["_worked"] = True

    def table(src, ends, keep):
        periods = merge_ends(src, ends)[-keep:]
        fix_shares([p for _, p in periods])
        return [{"end": e, **_derive(p)} for e, p in periods]
    return {"name": doc.get("entityName") or "", "cik": int(doc.get("cik") or 0), "currency": cur,
            "annual": table(years, ends_y, MAX_ANNUAL), "quarterly": table(quarters, ends_q, MAX_QUARTERS)}


def filings(doc):
    """submissions JSON -> {name, cik, industry, filings: [{form, date, accepted, period, items, title, url}]}, newest first."""
    r = (doc.get("filings") or {}).get("recent") or {}
    cik, out = int(doc.get("cik") or 0), []
    col = lambda name, i: (r.get(name) or [None] * (i + 1))[i] or ""
    for i, form in enumerate((r.get("form") or [])[:FILINGS_KEPT]):
        acc, primary = col("accessionNumber", i), col("primaryDocument", i)
        if not re.fullmatch(r"\d{10}-\d{2}-\d{6}", acc):
            continue
        base = f"https://www.sec.gov/Archives/edgar/data/{cik}/{acc.replace('-', '')}/"
        out.append({"id": acc, "form": form, "date": col("filingDate", i), "accepted": col("acceptanceDateTime", i),
                    "period": col("reportDate", i), "items": col("items", i), "title": col("primaryDocDescription", i),
                    "url": base + urllib.parse.quote(primary, safe="/") if primary else base + acc + "-index.htm"})
    return {"name": doc.get("name") or "", "cik": cik, "industry": doc.get("sicDescription") or "", "filings": out}


def merge_facts(docs):
    """One company's facts over several SEC numbers (the newest first): every tag's rows together."""
    out = docs[0]
    for d in docs[1:]:
        for tax, tags in (d.get("facts") or {}).items():
            for tag, v in tags.items():
                units = out["facts"].setdefault(tax, {}).setdefault(tag, {}).setdefault("units", {})
                for u, rows in (v.get("units") or {}).items():
                    units[u] = rows + units.get(u, [])
    return out


def merge_filings(docs):
    lists = [filings(d) for d in docs]
    seen = {f["id"]: f for x in reversed(lists) for f in x["filings"]}
    # within a day by the time the SEC took it in: a number starts with the filing agent's, so it says nothing of the order
    return {**lists[0], "filings": sorted(seen.values(), key=lambda f: (f["date"], f["accepted"], f["id"]), reverse=True)[:FILINGS_KEPT]}


# ---- the market screener ----
LTM = ".lasttwelvemonths"
SCREEN_FIELDS = {
    "mcap": "intradaymarketcap", "price": "intradayprice", "pe": "peratio" + LTM, "peg": "pegratio_5y", "pb": "pricebookratio.quarterly",
    "ps": "lastclosemarketcaptotalrevenue" + LTM, "evebitda": "lastclosetevebitda" + LTM,
    "gross": "grossprofitmargin" + LTM, "ebitda": "ebitdamargin" + LTM, "net": "netincomemargin" + LTM,
    "roe": "returnonequity" + LTM, "roa": "returnonassets" + LTM, "roic": "returnontotalcapital" + LTM,
    "revg": "totalrevenues1yrgrowth" + LTM, "epsg": "epsgrowth" + LTM, "nig": "netincome1yrgrowth" + LTM,
    "de": "totaldebtequity" + LTM, "ndebitda": "netdebtebitda" + LTM, "current": "currentratio" + LTM,
    "altman": "altmanzscoreusingtheaveragestockinformationforaperiod" + LTM,
    "yield": "forward_dividend_yield", "divyears": "consecutive_years_of_dividend_growth_count",
    "fcf": "leveredfreecashflow" + LTM, "rev": "totalrevenues" + LTM, "beta": "beta", "y1": "fiftytwowkpercentchange",
}
SECTORS = ("Basic Materials", "Communication Services", "Consumer Cyclical", "Consumer Defensive", "Energy", "Financial Services",
           "Healthcare", "Industrials", "Real Estate", "Technology", "Utilities")
EXCHANGES = ("NMS", "NGM", "NCM", "NYQ", "ASE")
SCREEN_SIZE = 100
SCREEN_MAX_FILTERS = 16
QUOTE_FIELDS = ("symbol", "shortName", "longName", "currency", "regularMarketPrice", "regularMarketChangePercent", "marketCap", "trailingPE",
                "forwardPE", "priceToBook", "dividendYield", "epsTrailingTwelveMonths", "fiftyTwoWeekChangePercent",
                "fiftyTwoWeekHighChangePercent", "averageAnalystRating")


def screen_query(q, bad):
    """The checked parameters -> Yahoo's query JSON."""
    ops = [{"operator": "EQ", "operands": ["region", "us"]},
           {"operator": "OR", "operands": [{"operator": "EQ", "operands": ["exchange", x]} for x in EXCHANGES]}]
    parts = [p for p in q.v.get("f", "").split(",") if p]
    if len(parts) > SCREEN_MAX_FILTERS:
        raise bad(f"f: at most {SCREEN_MAX_FILTERS} filters")
    for p in parts:
        m = re.fullmatch(r"([a-z0-9]{1,12}):(gt|lt):(-?\d{1,15}(?:\.\d{1,6})?)", p)
        if not m or m[1] not in SCREEN_FIELDS:
            raise bad("f: filters such as pe:lt:15 or roe:gt:20")
        ops.append({"operator": m[2].upper(), "operands": [SCREEN_FIELDS[m[1]], float(m[3])]})
    if q.v.get("sector"):
        ops.append({"operator": "EQ", "operands": ["sector", q.choice("sector", SECTORS)]})
    return {"size": SCREEN_SIZE, "offset": q.integer("offset", 0, 9900, 0), "sortField": SCREEN_FIELDS[q.choice("sort", SCREEN_FIELDS, "mcap")],
            "sortType": q.choice("dir", ("asc", "desc"), "desc").upper(), "quoteType": "EQUITY",
            "query": {"operator": "AND", "operands": ops}, "userId": "", "userIdType": "guid"}


def reduce_screen(body):
    res = (json.loads(body).get("finance") or {}).get("result")
    if not isinstance(res, list) or not res or not isinstance(res[0].get("quotes"), list):
        raise ValueError("unexpected screener shape")
    rows = [{k: x[k] for k in QUOTE_FIELDS if k in x} for x in res[0]["quotes"] if isinstance(x, dict) and x.get("symbol")]
    return json.dumps({"total": res[0].get("total") or 0, "rows": rows}).encode("utf-8")


class NotFiled(Exception):
    """Yahoo lists no SEC filings for the symbol, or the SEC has none of this kind."""


class Sec:
    def __init__(self, app, base=SEC_DATA):
        self.app, self.base = app, base

    def _inner(self, route, **params):
        """One of the app's own routes -> its JSON, or None when the source says there is none (404 only: any other error is
        no answer, and nothing is worked out or kept from it)."""
        st, body, _ = self.app.handle(route, urllib.parse.urlencode(params), perps=False)
        if st == 503:
            raise CrumbUnavailable("no crumb (crumbless mode)")
        if st == 404:
            return None
        if not 200 <= st < 300:
            raise UpstreamError(f"Yahoo answered HTTP {st}")
        return json.loads(body)

    def cik(self, sym):
        """The symbol's SEC numbers, newest first, with commas: two after a move to a new parent company (Exxon, 2026)."""
        def load():
            # the links of one share class may hang on the other's symbol (BRK-B: on BRK-A)
            for s in [sym] + ([sym[:-1] + "A"] if sym.endswith("-B") else []):
                d = self._inner("summary", symbol=s, modules="secFilings")
                rows = (((d or {}).get("modules") or {}).get("secFilings") or {}).get("filings") or []
                own, rest = [], []
                for x in rows:
                    m = CIK_RE.search(str(x.get("edgarUrl") or "")) if isinstance(x, dict) else None
                    if m:
                        (own if str(x.get("type") or "").startswith(("10-", "20-F", "40-F")) else rest).append(m[1])
                ids = list(dict.fromkeys(own or rest[:1]))[:MAX_CIKS]
                if ids:
                    return 200, ",".join(ids).encode()
            return 404, error_body("no_filings", f"{sym} files no reports with the SEC")
        return self.app.cache.fetch(("sec-cik", sym), TTL_CIK, load)

    def splits(self, sym):
        d = self._inner("chart", symbol=sym, interval="3mo", range="max")
        res = ((d or {}).get("chart") or {}).get("result") or []
        sp = ((res[0].get("events") or {}).get("splits") or {}) if res else {}
        return [(datetime.datetime.fromtimestamp(int(v["date"]), datetime.timezone.utc).date().isoformat(),
                 float(v["numerator"]) / float(v["denominator"])) for v in sp.values() if v.get("denominator") and v.get("numerator")]

    def _get(self, path):
        r = self.app._get(self.base + path, "application/json", ua=SEC_UA, timeout=SEC_TIMEOUT)
        if r.status == 404:
            raise NotFiled()
        if not 200 <= r.status < 300:
            raise UpstreamError(f"the SEC answered HTTP {r.status}")
        return json.loads(r.body)

    def _of(self, sym, kind, ttl, path, build):
        c = self.cik(sym)
        if c.status != 200:
            return c

        def load():
            docs = []
            for cik in c.body.decode().split(","):
                try:
                    docs.append(self._get(path % int(cik)))
                except NotFiled:
                    pass
            if not docs:
                return 404, error_body("no_filings", f"the SEC has no figures for {sym}")
            try:
                out = build(docs)
            except (ValueError, TypeError, AttributeError, KeyError):
                raise UpstreamError("the SEC sent a body Chartbook cannot read") from None
            return 200, json.dumps({"symbol": sym, **out}, separators=(",", ":")).encode("utf-8")
        return self.app.cache.fetch((kind, sym), ttl, load)

    def company(self, sym):
        return self._of(sym, "sec-company", TTL_FACTS, "api/xbrl/companyfacts/CIK%010d.json", lambda docs: statements(merge_facts(docs), self.splits(sym)))

    def filings(self, sym):
        return self._of(sym, "sec-filings", TTL_FILINGS, "submissions/CIK%010d.json", merge_filings)

    def screen(self, query):
        body = json.dumps(query).encode("utf-8")

        def load():
            crumb = self.app.crumbs.get()
            for again in (True, False):
                if crumb is None:
                    raise CrumbUnavailable("no crumb (crumbless mode)")
                r = self.app.client.post(self.app.bases["yahoo"] + "v1/finance/screener?formatted=false&lang=en-US&region=US&crumb="
                                         + urllib.parse.quote(crumb, safe=""), body, timeout=15)
                if r.status != 401:
                    break
                if again:
                    crumb = self.app.crumbs.refresh(crumb)
                else:
                    self.app.crumbs.rejected(crumb)
                    raise CrumbUnavailable("Yahoo refused a fresh crumb")
            if not 200 <= r.status < 300:
                return r.status, error_body("upstream_error", "Yahoo's screener answered with an error")
            try:
                return 200, reduce_screen(r.body)
            except (ValueError, TypeError, AttributeError, KeyError):
                raise UpstreamError("Yahoo sent a body Chartbook cannot read") from None
        return self.app.cache.fetch(("screen", body), TTL_SCREEN, load)


def handle(app, route, qs):
    """The three routes -> (status, body, headers), or None for any other."""
    if route not in ("company", "filings", "screen"):
        return None
    from .api import BadRequest, Query
    try:
        if route == "screen":
            s = app.sec.screen(screen_query(Query(qs, {"f", "sector", "sort", "dir", "offset"}), BadRequest))
        else:
            sym = Query(qs, {"symbol"}).symbol().upper()
            s = getattr(app.sec, route)(sym)
    except BadRequest as e:
        return 400, error_body("bad_request", str(e)), {}
    except UpstreamError as e:
        return e.status, error_body(e.code, str(e)), {}
    return s.status, s.body, {"X-CD-Cache": s.cache, "X-CD-Age": str(int(s.age))}

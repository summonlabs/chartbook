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
SEC_UA = "Chartbook/2.2 (local desktop app)"
SEC_TIMEOUT = 30            # a large bank's facts are 8 MB
TTL_CIK = 24 * 3600
TTL_FACTS = 12 * 3600
TTL_FILINGS = 15 * 60
TTL_PARTIAL = 10 * 60      # figures Yahoo could not complete just now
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
    "sga": ("flow", "SellingGeneralAndAdministrativeExpense SellingGeneralAndAdministrativeExpenseIFRS"),
    "opinc": ("flow", "OperatingIncomeLoss ProfitLossFromOperatingActivities"),
    "interest": ("flow", "InterestExpense"),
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
    "ltdebt": ("at", "LongTermDebtNoncurrent LongTermDebtAndCapitalLeaseObligations LongtermBorrowings"),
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
    # parts of a line some companies give instead of it, put together in _derive
    "_ga": ("flow", "GeneralAndAdministrativeExpense AdministrativeExpense"),
    "_selling": ("flow", "SellingAndMarketingExpense SalesAndMarketingExpense SellingExpense DistributionCosts"),
    "_intop": ("flow", "InterestExpenseOperating"),
    "_intnon": ("flow", "InterestExpenseNonoperating"),
    "_intdebt": ("flow", "InterestExpenseDebt FinanceCosts"),
    "_bonds": ("at", "NoncurrentPortionOfNoncurrentBondsIssued"),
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


def tag_facts(rows, kind, splits):
    """One tag's facts -> {(start, end): (filed, value)}. The fact filed last wins (a restatement)."""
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
    return latest


def tag_periods(rows, kind, splits, worked=None):
    """One tag's facts -> ({end: value} for years, {end: value} for quarters).
    `worked`: a dict that takes the quarters worked out by subtraction: {end: (the first day, the end before it)}."""
    latest = tag_facts(rows, kind, splits)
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
        for start, rows_ in by_start.items():
            rows_.sort()
            for (e0, v0), (e1, v1) in zip(rows_, rows_[1:]):
                if QUARTER_DAYS[0] <= _day(e1) - _day(e0) <= QUARTER_DAYS[1] and e1 not in quarters:
                    quarters[e1] = v1 - v0
                    if worked is not None:
                        worked[e1] = (start, e0)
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


def quarter_eps(start, e0, e1, eps, shares):
    """The earnings per share of the quarter between two year-to-date reports (`eps`, `shares`: {(start, end): value}), over
    that quarter's own shares; None without them. The difference of the two alone is off as soon as the share count moves:
    Figma's last quarter of 2025, after its IPO, was -0.03 that way and -0.44 in truth."""
    a0, a1, s0, s1 = eps.get((start, e0)), eps.get((start, e1)), shares.get((start, e0)), shares.get((start, e1))
    if a0 is None or a1 is None or not s0 or not s1 or not 0.2 < s0 / s1 < 5:
        return None
    d0, d1 = _day(e0) - _day(start) + 1, _day(e1) - _day(start) + 1
    own = (s1 * d1 - s0 * d0) / (d1 - d0)
    return (a1 * s1 - a0 * s0) / own if own > 0 else None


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
    if g("sga") is None and (g("_ga") is not None or g("_selling") is not None):
        p["sga"] = (g("_ga") or 0) + (g("_selling") or 0)
    if g("interest") is None:       # a maker with a finance arm gives that one's interest and its own apart
        parts = [v for v in (g("_intop"), g("_intnon")) if v is not None]
        own = sum(parts) if parts else g("_intdebt")
        if own is not None:
            p["interest"] = own
    if g("_bonds") is not None and g("_bonds") > (g("ltdebt") or 0):        # more than the borrowings: no part of them
        p["ltdebt"] = (g("ltdebt") or 0) + p["_bonds"]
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
    ends_y, ends_q, eps_worked, by_dates = set(), set(), {}, {"eps": {}, "shares": {}}
    for line, (kind, tags) in LINES.items():
        ys, qs = {}, {}
        for tag in tags.split():
            for tax in ("us-gaap", "ifrs-full"):
                rows = (((facts.get(tax) or {}).get(tag) or {}).get("units") or {}).get(_unit(kind, cur))
                if not rows:
                    continue
                worked = {}
                y, q = tag_periods(rows, kind, splits, worked)
                if line in by_dates:
                    for key, (_, v) in tag_facts(rows, kind, splits).items():
                        by_dates[line].setdefault(key, v)
                if line == "eps":
                    eps_worked.update({end: of for end, of in worked.items() if end not in qs})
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
    for end, (start, e0) in eps_worked.items():
        quarters[end]["_worked"] = True
        own = quarter_eps(start, e0, end, by_dates["eps"], by_dates["shares"])
        if own is not None:
            quarters[end]["eps"] = own

    def table(src, ends, keep):
        periods = merge_ends(src, ends)[-keep:]
        fix_shares([p for _, p in periods])
        return [{"end": e, **_derive(p)} for e, p in periods]
    return {"name": doc.get("entityName") or "", "cik": int(doc.get("cik") or 0), "currency": cur,
            "annual": table(years, ends_y, MAX_ANNUAL), "quarterly": table(quarters, ends_q, MAX_QUARTERS)}


# ---- what the SEC's figures lack, from Yahoo's statements: a report its figures never took in (Prologis's 10-Qs of June and
#      September 2026, TSMC's 20-F of 2025), and the total debt of a last period that gives none (Caterpillar's 10-Qs)
YAHOO_LINES = {
    "revenue": "OperatingRevenue", "cogs": "CostOfRevenue", "gross": "GrossProfit", "rnd": "ResearchAndDevelopment",
    "sga": "SellingGeneralAndAdministration", "opinc": "TotalOperatingIncomeAsReported", "interest": "InterestExpense",
    "pretax": "PretaxIncome", "tax": "TaxProvision", "netinc": "NetIncome", "cash": "CashAndCashEquivalents",
    "stinv": "OtherShortTermInvestments", "receivables": "AccountsReceivable", "inventory": "Inventory", "curassets": "CurrentAssets",
    "ppe": "NetPPE", "goodwill": "Goodwill", "intangibles": "OtherIntangibleAssets", "assets": "TotalAssets", "payables": "AccountsPayable",
    "curliab": "CurrentLiabilities", "stdebt": "CurrentDebt", "ltdebt": "LongTermDebt", "liabilities": "TotalLiabilitiesNetMinorityInterest",
    "retained": "RetainedEarnings", "equity": "StockholdersEquity", "debt": "TotalDebt", "_leases": "CapitalLeaseObligations", "cfo": "OperatingCashFlow",
    "da": "DepreciationAndAmortization", "sbc": "StockBasedCompensation", "capex": "CapitalExpenditure", "acquisitions": "PurchaseOfBusiness",
    "cfi": "InvestingCashFlow", "divpaid": "CashDividendsPaid", "buybacks": "RepurchaseOfCapitalStock",
    "debtissued": "LongTermDebtIssuance", "debtrepaid": "RepaymentOfDebt", "cff": "FinancingCashFlow",
}
PAID_OUT = ("capex", "acquisitions", "divpaid", "buybacks", "debtrepaid")      # Yahoo gives these below 0, the SEC above


def yahoo_periods(doc, prefix, currency):
    """Yahoo's fundamentals-timeseries answer -> {end: lines}, the ones in `currency`."""
    out, names = {}, {prefix + t: line for line, t in YAHOO_LINES.items()}
    for r in ((doc or {}).get("timeseries") or {}).get("result") or []:
        t = ((r.get("meta") or {}).get("type") or [""])[0]
        for x in (r.get(t) or []) if t in names else []:
            v = ((x or {}).get("reportedValue") or {}).get("raw")
            if isinstance(v, (int, float)) and x.get("currencyCode") == currency and x.get("asOfDate"):
                out.setdefault(x["asOfDate"], {})[names[t]] = -v if names[t] in PAID_OUT else v
    for p in out.values():
        if "cfo" in p and "capex" in p:
            p["fcf"] = p["cfo"] - p["capex"]
        # the total holds the leases too, which the SEC's figures do not: its parts, or the total less them; a total with
        # neither beside it may be rent alone
        leases, total = p.pop("_leases", None), p.pop("debt", None)
        if "ltdebt" in p and "stdebt" in p:
            p["debt"] = p["ltdebt"] + p["stdebt"]
        elif total is not None and (leases is not None or "ltdebt" in p or "stdebt" in p):
            p["debt"] = max(0, total - (leases or 0))
    return out


def missing_from(out, reports):
    """What to ask Yahoo for: the tables ("annual", "quarterly") whose last period is older than the newest report of its kind
    in `reports` ([(form, period)]), or gives no total debt."""
    want = []
    for table, forms in (("annual", ANNUAL_FORMS), ("quarterly", ("10-Q", "10-K"))):
        last = out[table][-1] if out[table] else None
        if last and (last.get("debt") is None or any(f in forms and _day(p) > _day(last["end"]) + END_SLACK for f, p in reports)):
            want.append(table)
    return want


def fill_from(out, table, periods, reports):
    """Yahoo's `periods` into out[table]: the ones after its last up to the newest report, marked {"from": "yahoo"}, and the
    last one's debt. Yahoo's revenue is the operating part alone, so it is taken only where it was the company's own in the
    period before (Exxon's 2024: 339.2 of 349.6 billion)."""
    rows, newest = out[table], max((_day(p) for f, p in reports if f in PERIODIC_FORMS), default=0)
    both = [(r["revenue"], p["revenue"]) for r in rows for e, p in periods.items()
            if r.get("revenue") and p.get("revenue") and abs(_day(e) - _day(r["end"])) <= END_SLACK]
    same = not both or abs(both[-1][1] / both[-1][0] - 1) < 0.005
    for end in sorted(periods):
        p, day = periods[end], _day(end)
        if not same:
            p = {k: v for k, v in p.items() if k != "revenue"}
        if day > _day(rows[-1]["end"]) + END_SLACK:
            if day <= newest + END_SLACK and ("revenue" in p or "netinc" in p):
                rows.append({"end": end, **p, "from": "yahoo"})
        elif abs(day - _day(rows[-1]["end"])) <= END_SLACK and rows[-1].get("debt") is None and "debt" in p:
            rows[-1]["debt"] = p["debt"]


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
            found = self.by_sister(sym)
            if found:
                return 200, found.encode()
            return 404, error_body("no_filings", f"{sym} files no reports with the SEC")
        return self.app.cache.fetch(("sec-cik", sym), TTL_CIK, load)

    def by_sister(self, sym):
        """The SEC number of a share class whose own links Yahoo lacks (GOOGL, FOXA, UAA, LEN-B), through the company's other
        class, or None. The SEC's list of the company's tickers must name `sym`: a guess is never enough."""
        row = (((self._inner("quote", symbols=sym) or {}).get("quoteResponse") or {}).get("result") or [{}])[0]
        name = str(row.get("longName") or row.get("shortName") or "")
        if row.get("quoteType") != "EQUITY" or not name:
            return None
        hits = (self._inner("search", q=name[:64], count=12) or {}).get("quotes") or []
        same = [str(x.get("symbol")) for x in hits if isinstance(x, dict) and x.get("quoteType") == "EQUITY" and "." not in str(x.get("symbol"))
                and str(x.get("longname") or x.get("shortname") or "").casefold() == name.casefold()]
        stem = re.sub(r"(-[A-Z]|(?<=..)[A-Z])$", "", sym)
        for s in list(dict.fromkeys(same + [stem, sym[:-1] + "A", sym[:-1] + "B"]))[:6]:
            if s == sym:
                continue
            d = self._inner("summary", symbol=s, modules="secFilings")
            rows = (((d or {}).get("modules") or {}).get("secFilings") or {}).get("filings") or []
            for cik in dict.fromkeys(m[1] for x in rows if isinstance(x, dict) for m in [CIK_RE.search(str(x.get("edgarUrl") or ""))] if m):
                try:
                    listed = self._get("submissions/CIK%010d.json" % int(cik)).get("tickers") or []
                except NotFiled:
                    continue
                if sym in [str(t).upper().replace(".", "-") for t in listed]:
                    return cik
        return None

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
            keep = [TTL_PARTIAL] if out.pop("partial", False) else []
            return (200, json.dumps({"symbol": sym, **out}, separators=(",", ":")).encode("utf-8"), *keep)
        return self.app.cache.fetch((kind, sym), ttl, load)

    def company(self, sym):
        return self._of(sym, "sec-company", TTL_FACTS, "api/xbrl/companyfacts/CIK%010d.json",
                        lambda docs: self.completed(sym, statements(merge_facts(docs), self.splits(sym))))

    def completed(self, sym, out):
        """`out` (statements()) with what it lacks from Yahoo; as it is, and `partial`, when Yahoo or the list of filings fails."""
        try:
            f = self.filings(sym)
            reports = [(x["form"].removesuffix("/A"), x["period"]) for x in json.loads(f.body)["filings"] if x["period"]] if f.status == 200 else []
            for table in missing_from(out, reports):
                d = self._inner("timeseries", symbol=sym, types=",".join(table + t for t in YAHOO_LINES.values()))
                fill_from(out, table, yahoo_periods(d, table, out["currency"]), reports)
        except (UpstreamError, ValueError, TypeError, AttributeError, KeyError, IndexError):
            out["partial"] = True
        return out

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

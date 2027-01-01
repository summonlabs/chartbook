"""Local addition: company statements and filings from the SEC, and the market screener (server/sec.py), through
App.handle against a fake Yahoo and a fake SEC. Nothing leaves the machine.

    python tests/sec_test.py
"""
import json
import os
import sys
import unittest
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from server import api as sapi            # noqa: E402
from server import sec                    # noqa: E402
from server import upstream as sup        # noqa: E402

NOW = 1797300000                          # 2026-12-14
SPLIT_TS = 1717200000                     # 2024-06-01: 4 for 1


def resp(status, body):
    return sup.Response(status, body if isinstance(body, bytes) else json.dumps(body).encode("utf-8"), {})


def fact(start, end, val, filed, form="10-K"):
    d = {"end": end, "val": val, "filed": filed, "form": form}
    if start:
        d["start"] = start
    return d


def usd(*rows):
    return {"units": {"USD": list(rows)}}


FACTS = {"cik": 320193, "entityName": "Apple Inc.", "facts": {"us-gaap": {
    "Revenues": usd(fact("2023-01-01", "2023-12-31", 1000, "2024-02-01"),
                    fact("2024-01-01", "2024-12-31", 1200, "2025-02-01"),
                    fact("2024-01-01", "2024-12-31", 1210, "2025-03-01", "10-K/A"),      # restated: the later filing wins
                    fact("2024-01-01", "2024-03-31", 250, "2024-05-01", "10-Q"),
                    fact("2024-01-01", "2024-06-30", 550, "2024-08-01", "10-Q")),        # year to date: the quarter is 300
    "NetIncomeLoss": usd(fact("2023-01-01", "2023-12-31", 100, "2024-02-01"), fact("2024-01-01", "2024-12-31", 130, "2025-02-01")),
    "CostOfRevenue": usd(fact("2024-01-01", "2024-12-31", 700, "2025-02-01")),
    "Assets": usd(fact(None, "2023-12-31", 5000, "2024-02-01"), fact(None, "2024-12-31", 6000, "2025-02-01")),
    "StockholdersEquity": usd(fact(None, "2024-12-31", 2000, "2025-02-01")),
    "LongTermDebtNoncurrent": usd(fact(None, "2024-12-31", 800, "2025-02-01")),
    "LongTermDebtCurrent": usd(fact(None, "2024-12-31", 100, "2025-02-01")),
    "NetCashProvidedByUsedInOperatingActivities": usd(fact("2024-01-01", "2024-12-31", 300, "2025-02-01")),
    "PaymentsToAcquirePropertyPlantAndEquipment": usd(fact("2024-01-01", "2024-12-31", 100, "2025-02-01")),
    "WeightedAverageNumberOfDilutedSharesOutstanding": {"units": {"shares": [
        fact("2023-01-01", "2023-12-31", 10, "2024-02-01"), fact("2024-01-01", "2024-12-31", 41, "2025-02-01")]}},
    "EarningsPerShareDiluted": {"units": {"USD/shares": [fact("2023-01-01", "2023-12-31", 10.0, "2024-02-01")]}},
}}}

SUBS = {"cik": 320193, "name": "Apple Inc.", "sicDescription": "Electronic Computers", "filings": {"recent": {
    "accessionNumber": ["0000320193-25-000010", "not-a-number", "0000320193-25-000005"],
    "form": ["8-K", "4", "10-K"], "filingDate": ["2025-03-01", "2025-02-15", "2025-02-01"],
    "reportDate": ["2025-03-01", "", "2024-12-31"], "items": ["2.02,9.01", "", ""],
    "primaryDocument": ["a8k.htm", "x.xml", ""], "primaryDocDescription": ["8-K", "", "10-K"]}}}

SCREEN = {"finance": {"result": [{"total": 2, "quotes": [
    {"symbol": "KO", "shortName": "Coca-Cola", "marketCap": 3e11, "trailingPE": 25.1, "secret": "dropped"},
    {"shortName": "no symbol: dropped"}]}], "error": None}}


class Fake:
    """Yahoo and the SEC by URL. `sec_down`: the SEC answers 500. The calls are counted by kind."""

    def __init__(self):
        self.calls, self.posts, self.sec_down = [], [], False
        self.ciks = {"AAPL": "320193", "BRK-A": "1067983"}
        self.quotes, self.searches, self.series, self.docs = {}, {}, {}, {}      # by symbol, name, symbol and SEC path

    def get(self, url, accept="application/json", timeout=None, ua=None):
        self.calls.append(url)
        u = urllib.parse.urlsplit(url)
        if u.netloc == "data.sec.gov":
            assert ua == sec.SEC_UA, ua
            if self.sec_down:
                return resp(500, {})
            if u.path in self.docs:
                return resp(200, self.docs[u.path])
            if u.path == "/api/xbrl/companyfacts/CIK0000320193.json":
                return resp(200, FACTS)
            if u.path == "/submissions/CIK0000320193.json":
                return resp(200, SUBS)
            return resp(404, {})
        if u.path == "/v1/test/getcrumb":
            return sup.Response(200, b"AbCd3fGh1/k", {})
        if u.path.startswith("/v10/finance/quoteSummary/"):
            sym = urllib.parse.unquote(u.path.rsplit("/", 1)[1])
            cik = self.ciks.get(sym)
            rows = [{"type": "10-K", "edgarUrl": f"https://finance.yahoo.com/sec-filing/{sym}/0000000000-25-000001_{cik}"}] if cik else []
            return resp(200, {"quoteSummary": {"result": [{"secFilings": {"filings": rows}}], "error": None}})
        ask = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        if u.path == "/v7/finance/quote" and ask["symbols"] in self.quotes:
            return resp(200, {"quoteResponse": {"result": [{"symbol": ask["symbols"], **self.quotes[ask["symbols"]]}], "error": None}})
        if u.path == "/v1/finance/search" and ask["q"] in self.searches:
            return resp(200, {"quotes": self.searches[ask["q"]]})
        if "/fundamentals-timeseries/" in u.path and ask["symbol"] in self.series:
            return resp(200, {"timeseries": {"error": None, "result": [
                {"meta": {"symbol": [ask["symbol"]], "type": [t]}, t: [{"asOfDate": e, "currencyCode": "USD", "reportedValue": {"raw": v}} for e, v in rows.items()]}
                for t, rows in self.series[ask["symbol"]].items() if t in ask["type"].split(",")]}})
        if u.path.startswith("/v8/finance/chart/"):
            sym = urllib.parse.unquote(u.path.rsplit("/", 1)[1])
            ev = {"splits": {str(SPLIT_TS): {"date": SPLIT_TS, "numerator": 4.0, "denominator": 1.0}}} if sym == "AAPL" else {}
            return resp(200, {"chart": {"result": [{"meta": {"symbol": sym}, "events": ev}], "error": None}})
        return resp(404, {})

    def post(self, url, body, accept="application/json", timeout=None, ua=None):
        self.posts.append((url, json.loads(body)))
        return resp(200, SCREEN)


def make():
    f = Fake()
    app = sapi.App(f, root=None, yahoo_base="https://yahoo.test/", cookie_url="https://fc.test/", fred_base="https://fred.test/",
                   clock=lambda: NOW, warm_crumb=False, hl_base="https://hl.test/info")
    f.name = "fake"
    return app, f


def call(app, route, qs):
    st, body, _ = app.handle(route, qs)
    return st, json.loads(body)


class Statements(unittest.TestCase):
    def test_years_quarters_restatements_and_splits(self):
        app, f = make()
        st, d = call(app, "company", "symbol=aapl")
        self.assertEqual(st, 200, d)
        self.assertEqual((d["symbol"], d["name"], d["cik"], d["currency"]), ("AAPL", "Apple Inc.", 320193, "USD"))
        y23, y24 = d["annual"]
        self.assertEqual((y23["end"], y24["end"]), ("2023-12-31", "2024-12-31"))
        self.assertEqual(y24["revenue"], 1210, "the restatement")
        self.assertEqual(y24["gross"], 510, "revenue less its cost")
        self.assertEqual(y24["fcf"], 200)
        self.assertEqual(y24["debt"], 900, "long-term debt and the part due within a year")
        self.assertEqual(y24["stdebt"], 100)
        self.assertEqual(y24["assets"], 6000)
        self.assertEqual(y23["shares"], 40, "the shares filed before the split, in today's shares")
        self.assertEqual(y23["eps"], 2.5, "and the earnings per share")
        self.assertEqual(y24["shares"], 41)
        self.assertEqual([(q["end"], q["revenue"]) for q in d["quarterly"]], [("2024-03-31", 250), ("2024-06-30", 300)])
        sec_calls = len([u for u in f.calls if "data.sec.gov" in u])
        self.assertEqual(call(app, "company", "symbol=AAPL")[0], 200)
        self.assertEqual(len([u for u in f.calls if "data.sec.gov" in u]), sec_calls, "held 12 hours")

    def test_main_currency_and_quarters_from_years_to_date(self):
        self.assertEqual(sec.main_currency({"ifrs-full": {"Assets": {"units": {"TWD": [1, 2], "USD": [1]}}}}), "TWD")
        years, quarters = sec.tag_periods([fact("2024-01-01", "2024-09-30", 900, "2024-11-01"),
                                           fact("2024-01-01", "2024-06-30", 500, "2024-08-01"),
                                           fact("2024-01-01", "2024-12-31", 1300, "2025-02-01")], "flow", ())
        self.assertEqual(years, {"2024-12-31": 1300})
        self.assertEqual(quarters, {"2024-09-30": 400, "2024-12-31": 400})

    def test_years_come_from_yearly_reports_only(self):
        """A 10-Q that gives the last 12 months (utilities do) makes no year of its own."""
        years, quarters = sec.tag_periods([fact("2024-01-01", "2024-12-31", 1000, "2025-02-01"),
                                           fact("2024-04-01", "2025-03-31", 1040, "2025-05-01", "10-Q"),
                                           fact("2025-01-01", "2025-03-31", 290, "2025-05-01", "10-Q")], "flow", ())
        self.assertEqual(years, {"2024-12-31": 1000})
        self.assertEqual(quarters, {"2025-03-31": 290})
        for form in ("10-K/A", "20-F", "40-F"):
            self.assertEqual(sec.tag_periods([fact("2024-01-01", "2024-12-31", 7, "2025-02-01", form)], "flow", ())[0], {"2024-12-31": 7}, form)

    def test_only_periodic_reports_supply_or_restate_a_line(self):
        rows = [fact("2024-01-01", "2024-12-31", 1000, "2025-02-01"), fact("2024-01-01", "2024-12-31", 1, "2025-04-10", "DEF 14A"),
                fact("2023-01-01", "2023-12-31", 2, "2025-04-10", "DEF 14A"), fact("2023-01-01", "2023-12-31", 3, "2025-06-01", "8-K")]
        self.assertEqual(sec.tag_periods(rows, "flow", ()), ({"2024-12-31": 1000}, {}))
        self.assertEqual(sec.tag_periods([fact(None, "2024-12-31", 9, "2025-04-10", "DEFA14A")], "at", ()), ({}, {}))

    def test_quarters_of_twelve_and_sixteen_weeks(self):
        """Given as such (the first quarter) and worked out (the fourth)."""
        first = sec.tag_periods([fact("2024-02-04", "2024-05-25", 450, "2024-07-01", "10-Q"),
                                 fact("2024-02-04", "2024-08-17", 790, "2024-09-20", "10-Q")], "flow", ())[1]
        self.assertEqual(first, {"2024-05-25": 450, "2024-08-17": 340})
        last = sec.tag_periods([fact("2023-09-04", "2024-05-12", 700, "2024-06-01", "10-Q"),
                                fact("2023-09-04", "2024-09-01", 1000, "2024-10-01")], "flow", ())[1]
        self.assertEqual(last, {"2024-09-01": 300})

    @staticmethod
    def doc(**tags):
        units = {"EarningsPerShareDiluted": "USD/shares", "WeightedAverageNumberOfDilutedSharesOutstanding": "shares"}
        return {"cik": 1, "entityName": "X", "facts": {"us-gaap": {t: {"units": {units.get(t, "USD"): rows}} for t, rows in tags.items()}}}

    def test_share_counts_filed_in_thousands_or_millions(self):
        def years(shares, eps=None):
            y = range(2021, 2025)
            rows = lambda vals: [fact(f"{n}-01-01", f"{n}-12-31", v, f"{n + 1}-02-01") for n, v in zip(y, vals)]
            d = sec.statements(self.doc(NetIncomeLoss=rows([2e9] * 4), EarningsPerShareDiluted=rows(eps or [2.0] * 4),
                                        WeightedAverageNumberOfDilutedSharesOutstanding=rows(shares)))
            return [p["shares"] for p in d["annual"]]
        self.assertEqual(years([1e6, 1e3, 1e9, 1.01e9]), [1e9, 1e9, 1e9, 1.01e9], "thousands, millions, shares")
        self.assertEqual(years([1e6] * 4), [1e9] * 4, "every year in thousands")
        self.assertEqual(years([1e12, 1e9, 1e9, 1e9]), [1e9] * 4, "a thousand times too many")
        self.assertEqual(years([1e9] * 4, [2000.0, 2.0, 2.0, 2.0]), [1e9] * 4, "the EPS is the one off: the count stays")
        self.assertEqual(years([1.3e9, 1e9, 1e9, 1e9]), [1.3e9, 1e9, 1e9, 1e9], "a plain difference stays")

    def test_no_share_count_from_an_eps_worked_out_by_subtraction(self):
        ytd = lambda vals: [fact("2024-01-01", e, v, "2025-02-01" if e == "2024-12-31" else e, "10-K" if e == "2024-12-31" else "10-Q")
                            for e, v in zip(("2024-03-31", "2024-06-30", "2024-09-30", "2024-12-31"), vals)]
        d = sec.statements(self.doc(NetIncomeLoss=ytd([100, 200, 300, 310]), EarningsPerShareDiluted=ytd([1.0, 2.0, 3.0, 3.01])))
        q = {p["end"]: p for p in d["quarterly"]}
        self.assertEqual(q["2024-03-31"]["shares"], 100)
        self.assertAlmostEqual(q["2024-12-31"]["eps"], 0.01)
        self.assertNotIn("shares", q["2024-12-31"], "10 / 0.01 would be 1,000 shares")
        self.assertNotIn("_worked", q["2024-12-31"])
        self.assertAlmostEqual(d["annual"][0]["shares"], 310 / 3.01)

    def test_period_ends_days_apart_are_one_period(self):
        d = sec.statements(self.doc(
            Revenues=[fact("2023-12-31", "2024-12-28", 1000, "2025-02-01")],
            NetIncomeLoss=[fact("2023-12-31", "2024-12-28", 100, "2025-02-01"), fact("2024-01-01", "2024-12-31", 101, "2026-02-01")],
            CostOfRevenue=[fact("2024-01-01", "2024-12-31", 600, "2026-02-01")],
            Assets=[fact(None, "2024-12-31", 5000, "2025-02-01")], Goodwill=[fact(None, "2025-01-02", 77, "2025-05-01", "10-Q")]))
        self.assertEqual([p["end"] for p in d["annual"]], ["2024-12-31"], "one year, not two three days apart")
        y = d["annual"][0]
        self.assertEqual((y["revenue"], y["netinc"], y["cogs"], y["assets"]), (1000, 101, 600, 5000))
        self.assertNotIn("goodwill", y, "a lone figure of another day does not join")
        self.assertEqual([e for e, _ in sec.merge_ends({"2024-03-31": {}, "2024-06-30": {}}, {"2024-03-31", "2024-06-30"})], ["2024-03-31", "2024-06-30"])

    def test_splits_only_a_404_means_none(self):
        for status, want in ((400, 502), (401, 502), (403, 502), (404, 200)):
            app, f = make()
            get = f.get
            f.get = lambda url, *a, **k: resp(status, {}) if "/v8/finance/chart/" in url else get(url, *a, **k)
            st, d = call(app, "company", "symbol=AAPL")
            self.assertEqual(st, want, (status, d))
            self.assertEqual("annual" in d, status == 404, "no figures without the splits")


    def test_selling_costs_interest_and_bonds_given_apart(self):
        """Meta gives general costs and selling apart, JPMorgan interest as an operating cost, TSMC its bonds beside its loans."""
        y = lambda v: [fact("2025-01-01", "2025-12-31", v, "2026-02-01")]
        at = lambda v: [fact(None, "2025-12-31", v, "2026-02-01")]
        d = sec.statements(self.doc(NetIncomeLoss=y(60458), GeneralAndAdministrativeExpense=y(12152), SellingAndMarketingExpense=y(11991),
                                    InterestExpenseOperating=y(26020), LongtermBorrowings=at(31824), NoncurrentPortionOfNoncurrentBondsIssued=at(926605)))["annual"][0]
        self.assertEqual(d["sga"], 24143, "was the general costs alone, 12,152")
        self.assertEqual(d["interest"], 26020)
        self.assertEqual(d["debt"], 958429, "the loans and the bonds (Yahoo: 958,429)")
        self.assertEqual([k for k in d if k.startswith("_")], [])
        d = sec.statements(self.doc(NetIncomeLoss=y(1), GeneralAndAdministrativeExpense=y(5), SellingGeneralAndAdministrativeExpense=y(9), InterestExpense=y(7),
                                    InterestExpenseOperating=y(3), LongtermBorrowings=at(50), NoncurrentPortionOfNoncurrentBondsIssued=at(20)))["annual"][0]
        self.assertEqual((d["sga"], d["interest"], d["debt"]), (9, 7, 50), "the whole line wins; bonds below the borrowings are part of them")

    def test_last_quarter_s_eps_over_its_own_shares(self):
        """Figma: -3.71 for 2025 on 337.1m shares, -3.68 for nine months on 278.0m: the last quarter is not -0.03."""
        facts = lambda end, v: fact("2025-01-01", end, v, "2026-02-18" if end == "2025-12-31" else "2025-11-04", "10-K" if end == "2025-12-31" else "10-Q")
        d = sec.statements(self.doc(NetIncomeLoss=[facts("2025-09-30", -1023.9e6), facts("2025-12-31", -1250.5e6)],
                                    EarningsPerShareDiluted=[facts("2025-09-30", -3.68), facts("2025-12-31", -3.71)],
                                    WeightedAverageNumberOfDilutedSharesOutstanding=[facts("2025-09-30", 278e6), facts("2025-12-31", 337.1e6)]))
        q = {p["end"]: p for p in d["quarterly"]}["2025-12-31"]
        self.assertAlmostEqual(q["netinc"], -226.6e6, delta=1)
        # own shares: (337.1 x 365 - 278.0 x 273) / 92 = 512.5m; (-3.71 x 337.1 + 3.68 x 278.0) / 512.5
        self.assertAlmostEqual(q["eps"], -0.444, places=3)

    def test_a_report_the_figures_lack_and_a_missing_debt_from_yahoo(self):
        app, f = make()
        facts = {"cik": 320193, "entityName": "X", "facts": {"us-gaap": {
            "Revenues": usd(fact("2026-01-01", "2026-03-31", 2297, "2026-04-30", "10-Q"), fact("2025-01-01", "2025-12-31", 8800, "2026-02-13")),
            "LongTermDebt": usd(fact(None, "2025-12-31", 35037, "2026-02-13"))}}}
        f.docs["/api/xbrl/companyfacts/CIK0000320193.json"] = facts
        f.docs["/submissions/CIK0000320193.json"] = {"cik": 320193, "name": "X", "filings": {"recent": {
            "accessionNumber": ["0000320193-26-000003", "0000320193-26-000002"], "form": ["10-Q", "10-Q"], "filingDate": ["2026-07-29", "2026-04-30"],
            "reportDate": ["2026-06-30", "2026-03-31"]}}}
        f.series["AAPL"] = {"quarterlyOperatingRevenue": {"2026-03-31": 2297, "2026-06-30": 2425, "2026-09-30": 9},
                            "quarterlyTotalDebt": {"2026-03-31": 34669, "2026-06-30": 36442}, "quarterlyLongTermDebt": {"2026-03-31": 34669, "2026-06-30": 35928}, "quarterlyCapitalExpenditure": {"2026-06-30": -100},
                            "quarterlyOperatingCashFlow": {"2026-06-30": 1346}}
        st, d = call(app, "company", "symbol=AAPL")
        self.assertEqual(st, 200, d)
        self.assertEqual([(p["end"], p["revenue"], p.get("debt"), p.get("from")) for p in d["quarterly"]],
                         [("2026-03-31", 2297, 34669, None), ("2026-06-30", 2425, 36442, "yahoo")], "up to the newest report, no further; the debt the last one lacked")
        self.assertEqual((d["quarterly"][1]["capex"], d["quarterly"][1]["fcf"]), (100, 1246), "spending above 0, as the SEC gives it")
        self.assertEqual(d["annual"][-1]["debt"], 35037)
        app, f = make()
        f.docs["/api/xbrl/companyfacts/CIK0000320193.json"] = facts
        st, d = call(app, "company", "symbol=AAPL")                  # Yahoo does not know it: what the SEC has, and no debt of 0
        self.assertEqual((st, len(d["quarterly"]), "debt" in d["quarterly"][0], "partial" in d), (200, 1, False, False))


    def test_yahoo_s_total_debt_without_the_leases(self):
        """Lululemon owes nothing but rent: its total debt at Yahoo, 1,798, is its leases."""
        day = "2026-01-31"
        def of(**lines):
            rows = [{"meta": {"type": ["annual" + t]}, "annual" + t: [{"asOfDate": day, "currencyCode": "USD", "reportedValue": {"raw": v}}]} for t, v in lines.items()]
            return sec.yahoo_periods({"timeseries": {"result": rows}}, "annual", "USD").get(day, {})
        self.assertEqual(of(TotalDebt=1798, CapitalLeaseObligations=1798).get("debt"), 0)
        self.assertEqual(of(TotalDebt=45201, CurrentDebt=13035, LongTermDebt=32166, CapitalLeaseObligations=-103).get("debt"), 45201, "Caterpillar: the two parts")
        self.assertEqual(of(TotalDebt=5882, LongTermDebt=5882).get("debt"), 5882, "Lennar: one part, no leases given")
        self.assertNotIn("debt", of(TotalDebt=1798), "no part and no leases: it may be either")
        self.assertEqual([k for k in of(TotalDebt=9, CapitalLeaseObligations=4) if k.startswith("_")], [])

    def test_yahoo_s_operating_revenue_only_where_it_is_the_company_s_revenue(self):
        """Exxon's revenue of 2024 is 349,585, Yahoo's OperatingRevenue 339,247: a year filled in from Yahoo takes none."""
        for own, want in ((349585, None), (339247, 323905)):
            out = {"annual": [{"end": "2024-12-31", "revenue": own, "debt": 1}], "quarterly": []}
            sec.fill_from(out, "annual", {"2024-12-31": {"revenue": 339247}, "2025-12-31": {"revenue": 323905, "netinc": 28844}}, [("10-K", "2025-12-31")])
            self.assertEqual((out["annual"][1].get("revenue"), out["annual"][1]["netinc"]), (want, 28844))


class Filings(unittest.TestCase):
    def test_a_share_class_without_links_of_its_own(self):
        """GOOGL: Yahoo lists its filings under GOOG alone. The SEC's own ticker list of that number must name it."""
        app, f = make()
        f.ciks["GOOG"] = "320193"
        f.quotes["GOOGL"] = {"quoteType": "EQUITY", "longName": "Alphabet Inc."}
        f.searches["Alphabet Inc."] = [{"symbol": s, "quoteType": "EQUITY", "longname": "Alphabet Inc."} for s in ("GOOGL", "GOOG", "GOOG.TO")]
        f.docs["/submissions/CIK0000320193.json"] = {**SUBS, "tickers": ["GOOGL", "GOOG"]}
        for route in ("company", "filings"):
            self.assertEqual(call(app, route, "symbol=GOOGL")[0], 200, route)
        app, f = make()
        f.ciks["LEN"] = "320193"
        f.quotes["LEN-B"] = {"quoteType": "EQUITY", "longName": "Lennar Corporation"}
        f.docs["/submissions/CIK0000320193.json"] = {**SUBS, "tickers": ["LEN", "LEN.B"]}
        self.assertEqual(call(app, "filings", "symbol=LEN-B")[0], 200, "no name match: the other class by its letters")
        f.ciks["LENX"], f.quotes["LENB"] = "320193", {"quoteType": "EQUITY", "longName": "Another"}
        self.assertEqual(call(app, "filings", "symbol=LENB")[0], 404, "the SEC's list does not name it")

    def test_list_with_links(self):
        app, _ = make()
        st, d = call(app, "filings", "symbol=AAPL")
        self.assertEqual(st, 200, d)
        self.assertEqual(d["industry"], "Electronic Computers")
        self.assertEqual([x["id"] for x in d["filings"]], ["0000320193-25-000010", "0000320193-25-000005"], "a bad number left out")
        self.assertEqual(d["filings"][0]["url"], "https://www.sec.gov/Archives/edgar/data/320193/000032019325000010/a8k.htm")
        self.assertEqual(d["filings"][1]["url"], "https://www.sec.gov/Archives/edgar/data/320193/000032019325000005/0000320193-25-000005-index.htm",
                         "no main document: the filing's index")
        self.assertEqual(d["filings"][0]["items"], "2.02,9.01")

    def test_merged_numbers_newest_first(self):
        a = {"cik": 1, "name": "New", "filings": {"recent": {"accessionNumber": ["0000000001-26-000001"], "form": ["10-K"], "filingDate": ["2026-02-01"]}}}
        b = {"cik": 2, "name": "Old", "filings": {"recent": {"accessionNumber": ["0000000002-25-000001", "0000000001-26-000001"], "form": ["10-K", "10-K"],
                                                          "filingDate": ["2025-02-01", "2026-02-01"]}}}
        m = sec.merge_filings([a, b])
        self.assertEqual(m["name"], "New")
        self.assertEqual([x["id"] for x in m["filings"]], ["0000000001-26-000001", "0000000002-25-000001"])

    def test_one_day_s_filings_by_the_time_they_were_accepted(self):
        """The number starts with the filing agent's: the later filing may have the lower one."""
        a = {"cik": 1, "name": "X", "filings": {"recent": {
            "accessionNumber": ["0000950170-26-000009", "0000320193-26-000002", "0001193125-26-000001"], "form": ["8-K", "10-Q", "8-K"],
            "filingDate": ["2026-05-01", "2026-05-01", "2026-04-30"],
            "acceptanceDateTime": ["2026-05-01T08:30:00.000Z", "2026-05-01T16:31:00.000Z", "2026-04-30T21:00:00.000Z"]}}}
        m = sec.merge_filings([a])["filings"]
        self.assertEqual([x["id"] for x in m], ["0000320193-26-000002", "0000950170-26-000009", "0001193125-26-000001"])
        self.assertEqual(m[0]["accepted"], "2026-05-01T16:31:00.000Z")

    def test_none_filed_and_the_sec_down(self):
        app, f = make()
        st, d = call(app, "company", "symbol=SPY")
        self.assertEqual((st, d["error"]), (404, "no_filings"))
        st, d = call(app, "filings", "symbol=BRK-B")             # B's links hang on A's symbol; the SEC has none of that number here
        self.assertEqual((st, d["error"]), (404, "no_filings"))
        self.assertTrue(any("quoteSummary/BRK-A" in u for u in f.calls))
        app, f = make()
        f.sec_down = True
        st, d = call(app, "company", "symbol=AAPL")
        self.assertEqual(st, 502, d)
        st, _ = call(app, "company", "symbol=AA PL")
        self.assertEqual(st, 400)


class Screener(unittest.TestCase):
    def test_query_and_rows(self):
        app, f = make()
        st, d = call(app, "screen", "f=pe:lt:15,mcap:gt:2000000000&sector=Technology&sort=pe&dir=asc&offset=100")
        self.assertEqual(st, 200, d)
        self.assertEqual(d, {"total": 2, "rows": [{"symbol": "KO", "shortName": "Coca-Cola", "marketCap": 3e11, "trailingPE": 25.1}]})
        url, q = f.posts[-1]
        self.assertTrue(url.startswith("https://yahoo.test/v1/finance/screener?") and "crumb=AbCd3fGh1%2Fk" in url, url)
        self.assertEqual((q["offset"], q["sortField"], q["sortType"], q["size"]), (100, "peratio.lasttwelvemonths", "ASC", 100))
        ops = q["query"]["operands"]
        self.assertIn({"operator": "LT", "operands": ["peratio.lasttwelvemonths", 15.0]}, ops)
        self.assertIn({"operator": "GT", "operands": ["intradaymarketcap", 2e9]}, ops)
        self.assertIn({"operator": "EQ", "operands": ["sector", "Technology"]}, ops)
        self.assertEqual(ops[0], {"operator": "EQ", "operands": ["region", "us"]})
        call(app, "screen", "f=pe:lt:15,mcap:gt:2000000000&sector=Technology&sort=pe&dir=asc&offset=100")
        self.assertEqual(len(f.posts), 1, "held 5 minutes")

    def test_refused(self):
        app, f = make()
        for qs in ("f=pe:eq:15", "f=nope:gt:1", "f=pe:lt:abc", "f=" + ",".join(["pe:lt:1"] * 17), "sector=Crypto", "sort=volume", "offset=99999", "x=1"):
            st, d = call(app, "screen", qs)
            self.assertEqual((st, d["error"]), (400, "bad_request"), qs)
        self.assertEqual(f.posts, [])


if __name__ == "__main__":
    unittest.main(verbosity=1)

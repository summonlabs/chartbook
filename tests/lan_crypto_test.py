"""Tests for Chartbook's zero-dependency encrypted LAN access (server/lan_crypto.py & server/lan.py)."""
import base64
import contextlib
import http.client
import io
import json
import os
import secrets
import struct
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from server import access, lan, lan_crypto
from server.api import App
from server.handler import ChartbookServer, Handler
from server.upstream import UrllibClient


def wait_until(cond, seconds=5):
    end = time.monotonic() + seconds
    while not cond():
        if time.monotonic() > end:
            return False
        time.sleep(0.01)
    return True


class LanCryptoTests(unittest.TestCase):
    def test_native_backend_is_python_code_byte_for_byte(self):
        if os.name == "nt":
            self.assertEqual(lan_crypto.AEAD_BACKEND, "openssl", "Python for Windows ships libcrypto-3")
        elif lan_crypto.AEAD_BACKEND != "openssl":
            self.skipTest("no usable libcrypto here")
        native = lan_crypto._native
        for size in (0, 1, 16, 63, 64, 65, 1000, 4097):
            key, nonce, plain, aad = (secrets.token_bytes(n) for n in (32, 12, size, size % 37))
            sealed = lan_crypto.py_aead_seal(key, nonce, plain, aad)
            self.assertEqual(native.seal(key, nonce, plain, aad), sealed, size)
            self.assertEqual(native.open(key, nonce, sealed, aad), plain, size)
            self.assertEqual(lan_crypto.py_aead_open(key, nonce, native.seal(key, nonce, plain, aad), aad), plain, size)
            self.assertIsNone(native.open(key, nonce, sealed[:-1] + bytes([sealed[-1] ^ 1]), aad), size)
        key, nonce, plain = secrets.token_bytes(32), secrets.token_bytes(12), secrets.token_bytes(5 * 1024 * 1024)
        took = []
        for _ in range(3):
            t0 = time.perf_counter()
            self.assertEqual(lan_crypto.aead_open(key, nonce, lan_crypto.aead_seal(key, nonce, plain)), plain)
            took.append(time.perf_counter() - t0)
        self.assertLess(min(took), 0.1, "5 MB sealed and opened")

    def test_a_native_backend_that_answers_otherwise_is_not_used(self):
        class Wrong:
            seal = staticmethod(lambda key, nonce, plain, aad: b"\0" * (len(plain) + 16))
            open = staticmethod(lambda key, nonce, sealed, aad: sealed[:-16])

        class Trusting:                       # seals right, checks no tag
            seal = staticmethod(lan_crypto.py_aead_seal)
            open = staticmethod(lambda key, nonce, sealed, aad: lan_crypto.chacha20_xor(key, 1, nonce, sealed[:-16]))

        class Right:
            seal, open = staticmethod(lan_crypto.py_aead_seal), staticmethod(lan_crypto.py_aead_open)

        self.assertEqual([lan_crypto._native_agrees(c) for c in (Wrong, Trusting, Right)], [False, False, True])
        with mock.patch.object(lan_crypto, "_libcrypto_paths", return_value=[os.path.join(ROOT, "no-such-library.dll")]):
            self.assertIsNone(lan_crypto.load_native())
        with mock.patch.object(lan_crypto, "_native", None):
            sealed = lan_crypto.aead_seal(b"k" * 32, b"n" * 12, b"text", b"a")
            self.assertEqual(lan_crypto.aead_open(b"k" * 32, b"n" * 12, sealed, b"a"), b"text")

    def test_rfc7748_x25519_vectors(self):
        a = bytes.fromhex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a")
        ap = bytes.fromhex("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a")
        b = bytes.fromhex("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb")
        bp = bytes.fromhex("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f")
        sh = bytes.fromhex("4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742")
        self.assertEqual(lan_crypto.x25519_public(a), ap)
        self.assertEqual(lan_crypto.x25519_public(b), bp)
        self.assertEqual(lan_crypto.x25519(a, bp), sh)
        self.assertEqual(lan_crypto.x25519(b, ap), sh)

    def test_low_order_point_rejected(self):
        book = lan_crypto.LineBook()
        self.assertIsNone(book.hello("00" * 32))
        self.assertIsNone(book.hello("zz" * 32))
        self.assertIsNone(book.hello("abcd"))

    def test_rfc8439_chacha20_poly1305_vector(self):
        key = bytes.fromhex("808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f")
        nonce = bytes.fromhex("070000004041424344454647")
        aad = bytes.fromhex("50515253c0c1c2c3c4c5c6c7")
        pt = b"Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it."
        sealed = lan_crypto.aead_seal(key, nonce, pt, aad)
        self.assertEqual(sealed[-16:].hex(), "1ae10b594f09e26a7e902ecbd0600691")
        self.assertEqual(lan_crypto.aead_open(key, nonce, sealed, aad), pt)
        # Tamper ciphertext, tag, aad, and nonce
        bad_ct = bytearray(sealed); bad_ct[0] ^= 1
        self.assertIsNone(lan_crypto.aead_open(key, nonce, bytes(bad_ct), aad))
        bad_tag = bytearray(sealed); bad_tag[-1] ^= 1
        self.assertIsNone(lan_crypto.aead_open(key, nonce, bytes(bad_tag), aad))
        self.assertIsNone(lan_crypto.aead_open(key, nonce, sealed, b"wrong"))
        self.assertIsNone(lan_crypto.aead_open(key, b"\x00" * 12, sealed, aad))

    def test_line_book_replay_window_and_eviction(self):
        now = [0.0]
        book = lan_crypto.LineBook(clock=lambda: now[0], most=3, behind=10)
        def mk_client():
            sec = secrets.token_bytes(32)
            pub = lan_crypto.x25519_public(sec)
            lid, spub_hex = book.hello(pub.hex())
            sh = lan_crypto.x25519(sec, bytes.fromhex(spub_hex))
            up, dn = lan_crypto.derive_keys(sh, pub, bytes.fromhex(spub_hex))
            return lid, up, dn

        lid1, up1, dn1 = mk_client()
        book.mark_known(lid1, True)
        # Replay & out-of-order inside window
        s1 = lan_crypto.aead_seal(up1, lan_crypto.seq_nonce(1), b"one", lan_crypto.seq_aad(lid1, 1))
        s5 = lan_crypto.aead_seal(up1, lan_crypto.seq_nonce(5), b"five", lan_crypto.seq_aad(lid1, 5))
        s4 = lan_crypto.aead_seal(up1, lan_crypto.seq_nonce(4), b"four", lan_crypto.seq_aad(lid1, 4))
        self.assertEqual(book.open(lid1, 1, s1), b"one")
        self.assertIsNone(book.open(lid1, 1, s1))
        self.assertEqual(book.open(lid1, 5, s5), b"five")
        self.assertEqual(book.open(lid1, 4, s4), b"four")
        s20 = lan_crypto.aead_seal(up1, lan_crypto.seq_nonce(20), b"twenty", lan_crypto.seq_aad(lid1, 20))
        s2 = lan_crypto.aead_seal(up1, lan_crypto.seq_nonce(2), b"old", lan_crypto.seq_aad(lid1, 2))
        self.assertEqual(book.open(lid1, 20, s20), b"twenty")
        self.assertIsNone(book.open(lid1, 2, s2))

        # Eviction must preserve paired line1 even if older than unlinked lines
        now[0] = 10.0; lid2, _, _ = mk_client()
        now[0] = 20.0; lid3, _, _ = mk_client()
        now[0] = 30.0; lid4, _, _ = mk_client()
        self.assertIs(book.is_known(lid1), True)
        self.assertIsNone(book.is_known(lid2))
        self.assertIs(book.is_known(lid4), False)


class LanEndToEndTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.app = App(UrllibClient(), root=ROOT, userdata_dir=self._tmp.name)
        self.lan_state = lan.LanState(self._tmp.name)
        self.mgr = lan.LanManager(self.app, ROOT, 0, Handler, ChartbookServer, lan_state=self.lan_state)
        self.mgr.start(host_override="127.0.0.1")
        self.port = self.mgr.port
        self.host = f"127.0.0.1:{self.port}"
        self.dev_key = secrets.token_hex(24)
        self.dev_id = lan.device_hash(self.dev_key)

    def tearDown(self):
        self.mgr.stop()
        self._tmp.cleanup()

    def _raw(self, method, path, body=b"", headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            h = {"Host": self.host, **(headers or {})}
            conn.request(method, path, body=body, headers=h)
            r = conn.getresponse()
            return r.status, r.read()
        finally:
            conn.close()

    def _open_line(self):
        sec = secrets.token_bytes(32)
        pub = lan_crypto.x25519_public(sec)
        st, body = self._raw("POST", lan.HELLO_PATH, pub.hex().encode("ascii"), {"X-ChartDesk": "1"})
        self.assertEqual(st, 200)
        d = json.loads(body.decode("utf-8"))
        spub = bytes.fromhex(d["open"])
        sh = lan_crypto.x25519(sec, spub)
        up, dn = lan_crypto.derive_keys(sh, pub, spub)
        return {"id": d["id"], "up": up, "down": dn, "n": 0}

    def _sealed(self, line, method, path, headers=None, body=b""):
        return self._sealed_head(line, json.dumps({"method": method, "path": path, "headers": headers or {},
                                                   "key": self.dev_key, "page": 1}).encode("utf-8"), body)

    def _sealed_head(self, line, head, body=b""):
        line["n"] += 1
        n = line["n"]
        plain = struct.pack(">I", len(head)) + head + body
        ct = lan_crypto.aead_seal(line["up"], lan_crypto.seq_nonce(n), plain, lan_crypto.seq_aad(line["id"], n))
        st, raw = self._raw("POST", lan.SEALED_PATH, ct, {
            "X-ChartDesk": "1",
            "X-Lan-Line": line["id"],
            "X-Lan-Seq": str(n),
            "Content-Type": "application/octet-stream",
            "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)",
        })
        self.assertEqual(st, 200)
        resp_plain = lan_crypto.aead_open(line["down"], lan_crypto.seq_nonce(n), raw, lan_crypto.seq_aad(line["id"], n))
        self.assertIsNotNone(resp_plain)
        hlen = struct.unpack(">I", resp_plain[:4])[0]
        rhead = json.loads(resp_plain[4:4 + hlen].decode("utf-8"))
        return rhead["status"], rhead.get("headers") or {}, resp_plain[4 + hlen:]

    def test_pairing_access_host_block_and_revocation(self):
        # 1. Static shell allowed; direct unencrypted API calls refused
        st, html = self._raw("GET", "/index.html")
        self.assertEqual(st, 200)
        self.assertIn(b"ChartBook", html)
        st, _ = self._raw("GET", "/api/health")
        self.assertEqual(st, 403)
        st, _ = self._raw("GET", "/api/userdata")
        self.assertEqual(st, 403)

        # 2. Unlinked device gets 6-digit OTP knock (OTP omitted from public_knocks!)
        line = self._open_line()
        st, _, body = self._sealed(line, "GET", "/api/health")
        self.assertEqual(st, 401)
        info = json.loads(body.decode("utf-8"))
        self.assertEqual(info["error"], "unlinked")
        self.assertRegex(info["number"], r"^\d{3} \d{3}$")

        pub_knocks = self.lan_state.public_knocks()
        self.assertEqual(len(pub_knocks), 1)
        self.assertEqual(pub_knocks[0]["name"], "iPhone")
        self.assertNotIn("code", pub_knocks[0])
        self.assertNotIn("digits", pub_knocks[0])

        # 3. Wrong OTP rejected; correct OTP admits device
        bad = "000000" if info["number"].replace(" ", "") != "000000" else "999999"
        ok, _ = self.lan_state.admit(self.dev_id, bad)
        self.assertFalse(ok)
        ok, err = self.lan_state.admit(self.dev_id, info["number"])
        self.assertTrue(ok, err)

        # 4. Admitted device reaches /api/health and /api/userdata (GET + PUT with lowercase if-match)
        st, _, body = self._sealed(line, "GET", "/api/health")
        self.assertEqual(st, 200)
        self.assertTrue(json.loads(body.decode("utf-8"))["ok"])

        st, hdrs, _ = self._sealed(line, "GET", "/api/userdata")
        self.assertIn(st, (200, 404))
        doc = {"schema": 2, "settings": {"theme": "midnight"}, "watch": ["SPY"]}
        put_hdrs = {"if-match": hdrs.get("ETag", '"none"')} if st == 200 else {"if-match": "none"}
        st, hdrs2, _ = self._sealed(line, "PUT", "/api/userdata", headers=put_hdrs, body=json.dumps(doc).encode("utf-8"))
        self.assertEqual(st, 200)
        self.assertIn("ETag", hdrs2)

        # 5. Host-only route strictly refused over LAN even when paired
        st, _, _ = self._sealed(line, "POST", "/api/shutdown")
        self.assertEqual(st, 403)

        # 6. Forgetting device immediately revokes access on the next sealed request
        self.assertTrue(self.lan_state.forget(self.dev_id))
        st, _, body = self._sealed(line, "GET", "/api/health")
        self.assertEqual(st, 401)
        self.assertEqual(json.loads(body.decode("utf-8"))["error"], "unlinked")

    def test_malformed_requests_get_an_answer_and_no_traceback(self):
        line = self._open_line()
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            for head in (b"[]", b"7", b"{", b"\xff", b'{"page": Infinity}', b'{"page": NaN}', b'{"page": "x"}',
                         b'{"page": [1]}', b"[" * 1500):
                st, _, body = self._sealed_head(line, head)
                self.assertEqual((st, json.loads(body)["error"]), (400, "bad_request"), head[:30])
            _, _, body = self._sealed(line, "GET", "/api/health")
            self.assertTrue(self.lan_state.admit("", json.loads(body)["number"])[0])
            self.assertEqual(self._sealed(line, "GET", "//[")[0], 400)
            self.assertEqual(self._raw("GET", "/%00")[0], 404)
        self.assertEqual(err.getvalue(), "")

    def test_small_requests_only_until_a_line_is_linked(self):
        line = self._open_line()
        st, _, body = self._sealed(line, "GET", "/api/health")
        self.lan_state.admit("", json.loads(body)["number"])
        doc = json.dumps({"schema": 2, "notes": {"SPY": "x" * 100000}}).encode("utf-8")
        fresh = self._open_line()
        st, _ = self._raw("POST", lan.SEALED_PATH, b"\0" * (lan.LITTLE_BODY + 1), {
            "X-ChartDesk": "1", "X-Lan-Line": fresh["id"], "X-Lan-Seq": "1"})
        self.assertEqual(st, 413)
        self.assertEqual(self._sealed(fresh, "GET", "/api/health")[0], 200, "a small one brings the device's key")
        self.assertEqual(self._sealed(fresh, "PUT", "/api/userdata", {"if-match": "none"}, doc)[0], 200)

    def test_an_unlinked_flood_is_refused_before_any_cryptography(self):
        now = [0.0]
        self.lan_state.budget = lan.Budget(clock=lambda: now[0], burst=3, per_s=1)
        line = self._open_line()
        self._sealed(line, "GET", "/api/health")
        self._sealed(line, "GET", "/api/health")
        with mock.patch.object(self.lan_state.lines, "hello") as hello, \
                mock.patch.object(self.lan_state.lines, "open") as opened:
            for _ in range(5):
                self.assertEqual(self._raw("POST", lan.HELLO_PATH, b"00" * 32, {"X-ChartDesk": "1"})[0], 429)
                self.assertEqual(self._raw("POST", lan.SEALED_PATH, b"\0" * 64, {
                    "X-ChartDesk": "1", "X-Lan-Line": line["id"], "X-Lan-Seq": "9"})[0], 429)
            self.assertFalse(hello.called or opened.called)
        now[0] = 1.0
        _, _, body = self._sealed(line, "GET", "/api/health")
        self.lan_state.admit("", json.loads(body)["number"])
        now[0] = 2.0
        self.assertEqual(self._sealed(line, "GET", "/api/health")[0], 200)
        for _ in range(5):
            self.assertEqual(self._sealed(line, "GET", "/api/health")[0], 200, "a linked device is not counted")

    def test_budget_is_per_address_and_forgets_the_idle(self):
        now = [0.0]
        b = lan.Budget(clock=lambda: now[0], burst=2, per_s=1)
        self.assertEqual([b.take("a"), b.take("a"), b.take("a"), b.take("b")], [True, True, False, True])
        now[0] = 1.0
        self.assertEqual([b.take("a"), b.take("a")], [True, False])
        for i in range(300):
            b.take(f"x{i}")
        now[0] = 10.0
        b.take("a")
        self.assertLessEqual(len(b._left), 2)

    def test_dont_link_holds_for_the_device_then_ends(self):
        now = [0.0]
        st = lan.LanState(None, clock=lambda: now[0])
        st.knock("dev_a", 1, "iPhone", "10.0.0.5")
        st.reject("")
        self.assertIsNone(st.knock("dev_a", 1, "iPhone", "10.0.0.5"))
        self.assertIsNone(st.knock("dev_a", 2, "iPhone", "10.0.0.5"), "a reload is the same device")
        self.assertEqual(st.public_knocks(), [])
        self.assertIsNotNone(st.knock("dev_b", 1, "iPad", "10.0.0.6"))
        now[0] = lan.REFUSED_FOR_S + 1
        st.public_knocks()
        self.assertEqual(st._refused, {}, "nothing is kept past its time")
        self.assertIsNotNone(st.knock("dev_a", 3, "iPhone", "10.0.0.5"))

    def test_a_refused_device_gets_403_over_the_line(self):
        line = self._open_line()
        self.assertEqual(self._sealed(line, "GET", "/api/health")[0], 401)
        self.lan_state.reject("")
        for _ in range(2):
            st, _, body = self._sealed(line, "GET", "/api/health")
            self.assertEqual((st, json.loads(body)["error"]), (403, "rejected"))
        self.assertEqual(self.lan_state.public_knocks(), [])

    def test_one_address_never_takes_the_place_of_another(self):
        now = [0.0]
        st = lan.LanState(None, clock=lambda: now[0])
        code, _ = st.knock("phone", 1, "iPhone", "10.0.0.5")
        for i in range(40):
            now[0] += 0.1
            st.knock(f"flood{i}", 1, "", "10.0.0.66")
        self.assertEqual(sum(v["ip"] == "10.0.0.66" for v in st._knocks.values()), lan.MAX_KNOCKS_PER_IP)
        self.assertEqual(st.knock("phone", 1, "iPhone", "10.0.0.5")[0], code)
        for i in range(40):
            st.knock(f"other{i}", 1, "", f"10.0.1.{i}")
        self.assertEqual(len(st._knocks), lan.MAX_KNOCKS)
        self.assertEqual(st.knock("late", 1, "", "10.0.2.1")[0], "", "every place is taken: no number yet")
        self.assertTrue(st.admit("", code)[0])
        self.assertRegex(st.knock("late", 1, "", "10.0.2.1")[0], r"\A[0-9]{3} [0-9]{3}\Z")

    def test_code_takes_ascii_digits_only(self):
        st = lan.LanState(None)
        st.knock("dev_a", 1, "iPhone")
        for bad in ("\u0661\u0662\u0663\u0664\u0665\u0666", "12345", "1234567", "", None, 5, ["123456"], "\ud800"):
            self.assertEqual(st.admit("", bad), (False, "That is not the number on the device."))

    def test_a_change_that_cannot_be_saved_is_taken_back(self):
        st = self.lan_state
        code, _ = st.knock("dev_a", 1, "iPhone")
        with mock.patch.object(lan, "atomic_write", side_effect=PermissionError("held")):
            with self.assertRaises(OSError):
                st.admit("", code)
            self.assertFalse(st.is_admitted("dev_a"))
            self.assertEqual(len(st.public_knocks()), 1, "the number is still good")
        self.assertTrue(st.admit("", code)[0])
        with mock.patch.object(lan, "atomic_write", side_effect=PermissionError("held")):
            with self.assertRaises(OSError):
                st.forget("dev_a")
            self.assertTrue(st.is_admitted("dev_a"))

    def test_off_is_off_even_when_it_cannot_be_saved(self):
        self.lan_state.set_enabled(True)
        self._open_line()
        self.assertTrue(self.mgr.status()["running"])
        with mock.patch.object(lan, "atomic_write", side_effect=PermissionError("held")):
            with self.assertRaises(OSError):
                self.mgr.configure(False)
            st = self.mgr.status()
            self.assertEqual((st["running"], st["enabled"], st["url"]), (False, False, ""))
            self.assertEqual(self.lan_state.lines.count(), 0)
            with self.assertRaises(OSError):
                self.mgr.configure(True)
            st = self.mgr.status()
            self.assertEqual((st["running"], st["enabled"]), (False, False), "on is taken back")

    def test_the_listener_follows_the_address(self):
        if sys.platform == "darwin":
            self.skipTest("macOS has only 127.0.0.1 on its loopback")
        ip = [None]
        mgr = lan.LanManager(self.app, ROOT, 0, Handler, ChartbookServer, lan_state=lan.LanState(self._tmp.name),
                             ip_fn=lambda: ip[0], watch_s=0.02)
        try:
            self.assertFalse(mgr.configure(True)["running"])
            self.assertIn("not on a private", mgr.status()["error"])
            ip[0] = "127.0.0.1"
            self.assertTrue(wait_until(lambda: mgr.status()["running"]), "it starts once there is a network")
            self.assertEqual(mgr.status()["error"], "")
            ip[0] = "127.0.0.2"
            self.assertTrue(wait_until(lambda: mgr.ip == "127.0.0.2"), "and moves with it")
            conn = http.client.HTTPConnection("127.0.0.2", mgr.port, timeout=5)
            conn.request("GET", "/index.html", headers={"Host": f"127.0.0.2:{mgr.port}"})
            self.assertEqual(conn.getresponse().status, 200)
            conn.close()
            watcher = mgr._watcher
            mgr.configure(False)
            ip[0] = "127.0.0.1"
            watcher.join(5)
            self.assertFalse(watcher.is_alive())
            self.assertFalse(mgr.status()["running"])
        finally:
            mgr.stop()

    def test_turned_off_while_the_address_is_looked_for(self):
        asked, go = threading.Event(), threading.Event()

        def slow():
            asked.set()
            go.wait(10)
            return "127.0.0.1"
        mgr = lan.LanManager(self.app, ROOT, 0, Handler, ChartbookServer, lan_state=lan.LanState(self._tmp.name), ip_fn=slow)
        t = threading.Thread(target=mgr.configure, args=(True,), daemon=True)
        t.start()
        self.assertTrue(asked.wait(5))
        t0 = time.monotonic()
        mgr.configure(False)
        self.assertLess(time.monotonic() - t0, 3, "off does not wait for the look-up")
        go.set()
        t.join(5)
        self.assertFalse(mgr.status()["running"])
        self.assertIsNone(mgr._watcher)

    def test_code_only_admit_and_reject_all(self):
        st = lan.LanState(self._tmp.name)
        code, left = st.knock("dev_a", 1, "Mozilla/5.0 (iPhone)")
        self.assertEqual(left, lan.GOOD_FOR_S)
        ok, err = st.admit("", "000000" if code.replace(" ", "") != "000000" else "999999")
        self.assertFalse(ok)
        self.assertEqual(err, "That is not the number on the device.")
        ok, err = st.admit("", code.replace(" ", ""))
        self.assertTrue(ok, err)
        self.assertTrue(st.is_admitted("dev_a"))

        c2, _ = st.knock("dev_b", 2, "Mozilla/5.0 (Android)")
        c3, _ = st.knock("dev_c", 3, "Mozilla/5.0 (Windows)")
        self.assertEqual(len(st.public_knocks()), 2)
        st.reject("")
        self.assertEqual(st.public_knocks(), [])
        self.assertEqual(set(st._refused), {"dev_b", "dev_c"})
        ok, _ = st.admit("", c2)
        self.assertFalse(ok)
        ok, _ = st.admit("", c3)
        self.assertFalse(ok)

    def test_firewall_scripts_match_tephra_contract(self):
        exe = r"C:\Python315\python.exe"
        look = lan._fw_look_ps(exe, "192.168.4.23", 8086)
        self.assertIn("Get-NetFirewallApplicationFilter -Program 'C:\\Python315\\python.exe'", look)
        self.assertIn("Action -eq 'Allow'", look)
        self.assertIn("Action -eq 'Block'", look)
        self.assertIn("NetworkCategory", look)

        open_ps = lan._fw_open_ps(exe, 8086)
        self.assertIn("Disable-NetFirewallRule", open_ps)
        self.assertIn("Chartbook phone page", open_ps)
        self.assertIn("-Profile Private", open_ps)
        self.assertIn("-RemoteAddress LocalSubnet", open_ps)
        self.assertIn(f"-Program '{exe}'", open_ps)
        self.assertNotIn('"', open_ps)

    def test_encoded_command_is_the_script(self):
        script = lan._fw_open_ps("C:\\J\u00fcrgen''s\\python.exe", 8086)
        self.assertEqual(base64.b64decode(lan._ps_encoded(script), validate=True).decode("utf-16-le"), script)

    @unittest.skipUnless(os.name == "nt", "python.exe and pythonw.exe")
    def test_firewall_opens_for_the_sibling_python_too(self):
        folder = os.path.join(self._tmp.name, "it's")
        os.mkdir(folder)
        con, win = (os.path.join(folder, n) for n in ("python.exe", "pythonw.exe"))
        quoted = lambda p: p.replace("'", "''")
        open(con, "wb").close()
        self.assertEqual(lan._fw_sibling_exes(quoted(con)), [quoted(con)], "no pythonw.exe there")
        self.assertEqual(lan._fw_open_ps(quoted(con), 8086).count("New-NetFirewallRule"), 1)
        open(win, "wb").close()
        self.assertEqual(lan._fw_sibling_exes(quoted(con)), [quoted(con), quoted(win)])
        self.assertEqual(lan._fw_sibling_exes(quoted(win)), [quoted(win), quoted(con)])
        for exe in (con, win):
            script = lan._fw_open_ps(quoted(exe), 8086)
            self.assertEqual(script.count("New-NetFirewallRule -DisplayName 'Chartbook phone page'"), 2)
            self.assertEqual(script.count("Disable-NetFirewallRule"), 2)
            self.assertLess(script.index("Remove-NetFirewallRule"), script.index("New-NetFirewallRule"))
            for p in (con, win):
                self.assertIn(f"-LocalPort 8086-8095 -RemoteAddress LocalSubnet -Profile Private -Program '{quoted(p)}'", script)
        self.assertEqual(lan._fw_open_ps(quoted(con), 8086, extras=[]).count("New-NetFirewallRule"), 1)

    @unittest.skipUnless(os.name == "nt", "Windows Firewall")
    def test_allow_asks_for_elevation_with_an_encoded_command(self):
        """Nothing here reaches Windows: the look, the elevation and the wait are stand-ins."""
        def allow(looks, elevated=True):
            with mock.patch.object(lan, "_fw_look", side_effect=looks) as look, \
                    mock.patch.object(lan, "_is_windows_admin", return_value=False), \
                    mock.patch.object(lan, "_ps", side_effect=AssertionError("PowerShell was started")), \
                    mock.patch.object(lan.time, "sleep"), \
                    mock.patch.object(lan, "_run_as_admin", return_value=elevated) as admin:
                return lan.allow_windows_firewall("192.168.4.23", 8086), admin, look

        no, yes = (False, "Private", False), (True, "Private", True)
        got, admin, look = allow([no, no, yes])
        self.assertTrue(got["ok"])
        self.assertEqual(look.call_count, 3, "it stops at the first look that finds the rule")
        program, args = admin.call_args.args
        self.assertEqual(program, "powershell.exe")
        head, _, b64 = args.rpartition(" ")
        self.assertEqual(head, "-NoProfile -WindowStyle Hidden -EncodedCommand")
        self.assertEqual(base64.b64decode(b64).decode("utf-16-le"), lan._fw_open_ps(lan._fw_exe(), 8086))

        got, admin, _ = allow([yes])
        self.assertTrue(got["ok"])
        admin.assert_not_called()

        got, _, _ = allow([no, no], elevated=False)
        self.assertFalse(got["ok"] or got["firewall"]["allowed"])
        self.assertIn("was told not to", got["error"])

        got, _, look = allow([no] * 14)
        self.assertEqual(look.call_count, 14, "before, 12 times after, and once for the answer")
        self.assertIn("allow ChartBook there.", got["error"])

        slow = lan.subprocess.TimeoutExpired(["powershell.exe", "a long script"], 6)
        got, _, _ = allow([slow, slow])
        self.assertNotIn("script", got["error"] + got["firewall"]["detail"])

    @unittest.skipUnless(os.name == "nt", "Windows PowerShell")
    def test_firewall_look_counts_only_rules_for_this_port_and_network(self):
        """The script against made-up rules: functions stand in for the firewall's own commands."""
        def rule(action="Allow", profile="Private", protocol="TCP", port="'8086-8095'"):
            return (f"[pscustomobject]@{{Direction='Inbound'; Enabled='True'; Action='{action}'; Profile='{profile}'; "
                    f"Port=[pscustomobject]@{{Protocol='{protocol}'; LocalPort={port}}}}}")

        def look(*rules, net="Private"):
            fakes = (f"$rules = @({', '.join(rules)}); "
                     "function Get-NetFirewallApplicationFilter { 1 }; function Get-NetFirewallRule { $rules }; "
                     "function Get-NetFirewallPortFilter { process { $_.Port } }; function Get-NetIPAddress { 1 }; "
                     f"function Get-NetConnectionProfile {{ [pscustomobject]@{{NetworkCategory='{net}'}} }}; ")
            return lan._ps(fakes + lan._fw_look_ps(r"C:\p\python.exe", "192.168.4.23", 8090), timeout=60)

        self.assertEqual(look(rule()), "True Private True")
        self.assertEqual(look(rule(profile="Any", protocol="Any", port="'Any'")), "True Private True")
        self.assertEqual(look(rule(port="@('80', '8090')")), "True Private True")
        self.assertEqual(look(), "False Private False")
        self.assertEqual(look(rule(protocol="UDP", port="'Any'")), "False Private False")
        self.assertEqual(look(rule(port="'9000'")), "False Private False")
        self.assertEqual(look(rule(profile="Domain, Public")), "False Private False")
        self.assertEqual(look(rule(), rule(action="Block", port="'Any'")), "False Private False")
        self.assertEqual(look(rule(), rule(action="Block", protocol="UDP", port="'Any'")), "True Private True")
        self.assertEqual(look(rule(), net="Public"), "False Public True")

    def test_firewall_program_path(self):
        self.assertEqual(lan._plain_path("\\\\?\\C:\\p\\python.exe"), "C:\\p\\python.exe")
        self.assertEqual(lan._plain_path("\\\\?\\UNC\\nas\\p\\python.exe"), "\\\\nas\\p\\python.exe")
        self.assertEqual(lan._plain_path("\\\\nas\\p\\python.exe"), "\\\\nas\\p\\python.exe", "a UNC path keeps its slashes")
        if os.name == "nt":
            self.assertTrue(os.path.isfile(lan._process_image()))
            with mock.patch.object(lan, "_process_image", return_value="\\\\nas\\it's\\python.exe"):
                self.assertEqual(lan._fw_exe(), "\\\\nas\\it''s\\python.exe")


if __name__ == "__main__":
    unittest.main()

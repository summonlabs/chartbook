"""Tests for Chartbook's zero-dependency encrypted LAN access (server/lan_crypto.py & server/lan.py)."""
import http.client
import json
import os
import secrets
import struct
import sys
import tempfile
import threading
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from server import access, lan, lan_crypto
from server.api import App
from server.handler import ChartbookServer, Handler
from server.upstream import UrllibClient


class LanCryptoTests(unittest.TestCase):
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
        line["n"] += 1
        n = line["n"]
        head = json.dumps({"method": method, "path": path, "headers": headers or {}, "key": self.dev_key, "page": 1}).encode("utf-8")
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
        self.assertIn(b"Chartbook", html)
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
        self.assertIn(("dev_b", c2.replace(" ", "")), st._refused)
        self.assertIn(("dev_c", c3.replace(" ", "")), st._refused)
        ok, _ = st.admit("", c2)
        self.assertFalse(ok)
        ok, _ = st.admit("", c3)
        self.assertFalse(ok)

    def test_firewall_scripts_match_tephra_contract(self):
        exe = r"C:\Python315\python.exe"
        look = lan._fw_look_ps(exe, "192.168.4.23")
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


if __name__ == "__main__":
    unittest.main()

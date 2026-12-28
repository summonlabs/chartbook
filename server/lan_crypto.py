# Zero-dependency LAN E2E cryptography (Tephra-style sealed transport over plain LAN HTTP).
#
# Implements:
# - RFC 7748 X25519 Diffie-Hellman key agreement (rejects all-zero low-order shared secrets)
# - RFC 8439 ChaCha20-Poly1305 AEAD: Python's own OpenSSL when it passes a self-test, else pure
#   Python (constant-time tag verification via hmac.compare_digest)
# - Tephra session derivation: SHA-256("chartdesk-lan 1 up|down" || shared || client_pub || server_pub)
# - LineBook: ephemeral per-page sessions, max MOST=64 lines (evicts oldest unlinked first),
#   sliding replay window BEHIND=1024 with strict nonce uniqueness.
import ctypes
import ctypes.util
import glob
import hashlib
import hmac
import os
import secrets
import struct
import sys
import threading
import time

MOST = 64
BEHIND = 1024

_P = (1 << 255) - 19
_A24 = 121665
_BASE_U = 9
_POLY_P = (1 << 130) - 5


# ---------------- RFC 7748 X25519 ----------------

def _clamp_scalar(k):
    b = bytearray(k)
    b[0] &= 248
    b[31] &= 127
    b[31] |= 64
    return int.from_bytes(b, "little")


def _cswap(swap, x2, x3):
    mask = -swap
    dummy = mask & (x2 ^ x3)
    return x2 ^ dummy, x3 ^ dummy


def x25519(k_bytes, u_bytes):
    """RFC 7748 X25519 scalar multiplication on Curve25519. Both inputs are 32 bytes."""
    if len(k_bytes) != 32 or len(u_bytes) != 32:
        raise ValueError("x25519 requires 32-byte scalar and coordinate")
    k = _clamp_scalar(k_bytes)
    u_raw = bytearray(u_bytes)
    u_raw[31] &= 127
    x1 = int.from_bytes(u_raw, "little") % _P
    x2, z2 = 1, 0
    x3, z3 = x1, 1
    swap = 0
    for t in range(254, -1, -1):
        kt = (k >> t) & 1
        swap ^= kt
        x2, x3 = _cswap(swap, x2, x3)
        z2, z3 = _cswap(swap, z2, z3)
        swap = kt

        A = (x2 + z2) % _P
        AA = (A * A) % _P
        B = (x2 - z2) % _P
        BB = (B * B) % _P
        E = (AA - BB) % _P
        C = (x3 + z3) % _P
        D = (x3 - z3) % _P
        DA = (D * A) % _P
        CB = (C * B) % _P
        x3 = pow(DA + CB, 2, _P)
        z3 = (x1 * pow(DA - CB, 2, _P)) % _P
        x2 = (AA * BB) % _P
        z2 = (E * (AA + _A24 * E)) % _P

    x2, x3 = _cswap(swap, x2, x3)
    z2, z3 = _cswap(swap, z2, z3)
    res = (x2 * pow(z2, _P - 2, _P)) % _P
    return res.to_bytes(32, "little")


def x25519_public(secret_bytes):
    return x25519(secret_bytes, _BASE_U.to_bytes(32, "little"))


# ---------------- RFC 8439 ChaCha20-Poly1305 ----------------

def _rotl32(v, n):
    v &= 0xFFFFFFFF
    return ((v << n) | (v >> (32 - n))) & 0xFFFFFFFF


def _quarter(s, a, b, c, d):
    s[a] = (s[a] + s[b]) & 0xFFFFFFFF; s[d] = _rotl32(s[d] ^ s[a], 16)
    s[c] = (s[c] + s[d]) & 0xFFFFFFFF; s[b] = _rotl32(s[b] ^ s[c], 12)
    s[a] = (s[a] + s[b]) & 0xFFFFFFFF; s[d] = _rotl32(s[d] ^ s[a], 8)
    s[c] = (s[c] + s[d]) & 0xFFFFFFFF; s[b] = _rotl32(s[b] ^ s[c], 7)


def chacha20_block(key, counter, nonce):
    st = [
        0x61707865, 0x3320646E, 0x79622D32, 0x6B206574,
        *struct.unpack("<8I", key),
        counter & 0xFFFFFFFF,
        *struct.unpack("<3I", nonce),
    ]
    w = list(st)
    for _ in range(10):
        _quarter(w, 0, 4, 8, 12)
        _quarter(w, 1, 5, 9, 13)
        _quarter(w, 2, 6, 10, 14)
        _quarter(w, 3, 7, 11, 15)
        _quarter(w, 0, 5, 10, 15)
        _quarter(w, 1, 6, 11, 12)
        _quarter(w, 2, 7, 8, 13)
        _quarter(w, 3, 4, 9, 14)
    return struct.pack("<16I", *((w[i] + st[i]) & 0xFFFFFFFF for i in range(16)))


def chacha20_xor(key, counter, nonce, data):
    out = bytearray(len(data))
    for off in range(0, len(data), 64):
        blk = chacha20_block(key, counter + (off // 64), nonce)
        chunk = data[off:off + 64]
        for i, b in enumerate(chunk):
            out[off + i] = b ^ blk[i]
    return bytes(out)


def _poly1305_tag(one_time_key, msg):
    r = int.from_bytes(one_time_key[:16], "little") & 0x0FFFFFFC0FFFFFFC0FFFFFFC0FFFFFFF
    s = int.from_bytes(one_time_key[16:32], "little")
    acc = 0
    for off in range(0, len(msg), 16):
        n = int.from_bytes(msg[off:off + 16] + b"\x01", "little")
        acc = ((acc + n) * r) % _POLY_P
    return ((acc + s) & ((1 << 128) - 1)).to_bytes(16, "little")


def _pad16(data):
    rem = len(data) & 15
    return b"" if rem == 0 else b"\x00" * (16 - rem)


def _aead_mac_data(aad, ct):
    return aad + _pad16(aad) + ct + _pad16(ct) + struct.pack("<QQ", len(aad), len(ct))


def py_aead_seal(key, nonce, plaintext, aad=b""):
    """The pure-Python aead_seal: the fallback, and what the native one is checked against."""
    otk = chacha20_block(key, 0, nonce)[:32]
    ct = chacha20_xor(key, 1, nonce, plaintext)
    tag = _poly1305_tag(otk, _aead_mac_data(aad, ct))
    return ct + tag


def py_aead_open(key, nonce, sealed, aad=b""):
    """The pure-Python aead_open."""
    ct, tag = sealed[:-16], sealed[-16:]
    otk = chacha20_block(key, 0, nonce)[:32]
    exp = _poly1305_tag(otk, _aead_mac_data(aad, ct))
    if not hmac.compare_digest(tag, exp):
        return None
    return chacha20_xor(key, 1, nonce, ct)


# ---------------- the same AEAD in Python's own OpenSSL ----------------
# The pure-Python cipher takes seconds for a few MB and holds the GIL all along, so one large sealed
# request stalled every other one. Python ships OpenSSL's libcrypto for its ssl module: called through
# ctypes.CDLL, which releases the GIL. Used only after it answered exactly as the code above does
# (_native_agrees); otherwise the pure-Python cipher stays.

class NativeAead:
    """ChaCha20-Poly1305 from a libcrypto (EVP_chacha20_poly1305)."""
    SET_TAG, GET_TAG = 0x11, 0x10            # EVP_CTRL_AEAD_SET_TAG / _GET_TAG

    def __init__(self, path):
        """OSError when `path` does not load, AttributeError when it lacks a function."""
        lib = ctypes.CDLL(path)
        ptr, num, out_len = ctypes.c_void_p, ctypes.c_int, ctypes.POINTER(ctypes.c_int)

        def fn(name, res, *args):
            f = getattr(lib, name)
            f.restype, f.argtypes = res, args
            return f

        self._new = fn("EVP_CIPHER_CTX_new", ptr)
        self._free = fn("EVP_CIPHER_CTX_free", None, ptr)
        self._ctrl = fn("EVP_CIPHER_CTX_ctrl", num, ptr, num, num, ptr)
        self._clear_errors = fn("ERR_clear_error", None)
        self._seal = tuple(fn(f"EVP_Encrypt{step}", num, *args) for step, args in (
            ("Init_ex", (ptr, ptr, ptr, ctypes.c_char_p, ctypes.c_char_p)),
            ("Update", (ptr, ptr, out_len, ctypes.c_char_p, num)),
            ("Final_ex", (ptr, ptr, out_len))))
        self._open = tuple(fn(f"EVP_Decrypt{step}", num, *args) for step, args in (
            ("Init_ex", (ptr, ptr, ptr, ctypes.c_char_p, ctypes.c_char_p)),
            ("Update", (ptr, ptr, out_len, ctypes.c_char_p, num)),
            ("Final_ex", (ptr, ptr, out_len))))
        self._cipher = fn("EVP_chacha20_poly1305", ptr)()
        if not self._cipher:
            raise OSError("libcrypto has no ChaCha20-Poly1305")
        self._lib = lib                      # keeps the library loaded

    def _run(self, steps, key, nonce, data, aad, out, tag=None):
        """One message through a context of its own into `out`. True when every step succeeded;
        with `tag` (opening) that includes the tag check."""
        init, update, final = steps
        ctx = self._new()
        if not ctx:
            raise MemoryError("EVP_CIPHER_CTX_new")
        n, rest = ctypes.c_int(0), ctypes.create_string_buffer(32)
        try:
            ok = init(ctx, self._cipher, None, key, nonce) == 1
            if ok and tag is not None:
                ok = self._ctrl(ctx, self.SET_TAG, 16, tag) == 1
            if ok and aad:
                ok = update(ctx, None, ctypes.byref(n), aad, len(aad)) == 1
            if ok and data:
                ok = update(ctx, out, ctypes.byref(n), data, len(data)) == 1 and n.value == len(data)
            ok = ok and final(ctx, rest, ctypes.byref(n)) == 1
            if ok and tag is None:
                ok = self._ctrl(ctx, self.GET_TAG, 16, ctypes.byref(out, len(data))) == 1
            if not ok:
                self._clear_errors()         # this thread's OpenSSL error queue is the ssl module's too
            return ok
        finally:
            self._free(ctx)

    def seal(self, key, nonce, plaintext, aad=b""):
        data = bytes(plaintext)
        out = ctypes.create_string_buffer(len(data) + 16)
        if not self._run(self._seal, bytes(key), bytes(nonce), data, bytes(aad), out):
            raise OSError("libcrypto could not encrypt")
        return out.raw

    def open(self, key, nonce, sealed, aad=b""):
        data, tag = bytes(sealed[:-16]), bytes(sealed[-16:])
        out = ctypes.create_string_buffer(max(1, len(data)))
        if not self._run(self._open, bytes(key), bytes(nonce), data, bytes(aad), out, tag):
            return None
        return out.raw[:len(data)]


def _libcrypto_paths():
    """Where the libcrypto of this Python may be, best first."""
    try:
        import ssl
        ext = getattr(ssl._ssl, "__file__", None)
    except (ImportError, AttributeError):
        ext = None
    if os.name == "nt":                      # beside _ssl.pyd, in a virtual environment too
        return sorted(glob.glob(os.path.join(glob.escape(os.path.dirname(ext)), "libcrypto-3*.dll"))) if ext else []
    paths = [ext] if ext else []             # a look-up in _ssl also searches the libcrypto it is linked to
    found = ctypes.util.find_library("crypto")
    # macOS ends a process that loads the system's own unversioned libcrypto
    if found and not (sys.platform == "darwin" and found.startswith("/usr/lib/")):
        paths.append(found)
    return paths


def _native_agrees(native):
    """True when `native` seals byte for byte as the pure-Python code, opens that, and refuses a
    changed message, tag or aad."""
    key, nonce = bytes(range(32)), bytes(range(12))
    for size, aad in ((0, b""), (0, b"a"), (1, b""), (15, b"line 1"), (16, b"x" * 16), (64, b"x" * 17), (321, b"line 2")):
        plain = bytes((i * 7 + size) & 255 for i in range(size))
        sealed = py_aead_seal(key, nonce, plain, aad)
        if native.seal(key, nonce, plain, aad) != sealed or native.open(key, nonce, sealed, aad) != plain:
            return False
        for bad in (bytes([sealed[0] ^ 1]) + sealed[1:], sealed[:-1] + bytes([sealed[-1] ^ 1])):
            if native.open(key, nonce, bad, aad) is not None:
                return False
        if native.open(key, nonce, sealed, aad + b"!") is not None:
            return False
    return True


def load_native():
    """The first libcrypto that passes _native_agrees, or None (the pure-Python cipher is used)."""
    for path in _libcrypto_paths():
        try:
            native = NativeAead(path)
            if _native_agrees(native):
                return native
        except (OSError, AttributeError, MemoryError, ctypes.ArgumentError):
            pass
    return None


_native = load_native()
AEAD_BACKEND = "openssl" if _native is not None else "python"


def aead_seal(key, nonce, plaintext, aad=b""):
    """RFC 8439 ChaCha20-Poly1305 encrypt. Returns ciphertext || 16-byte tag."""
    if len(key) != 32 or len(nonce) != 12:
        raise ValueError("invalid key or nonce size")
    return (_native.seal if _native is not None else py_aead_seal)(key, nonce, plaintext, aad)


def aead_open(key, nonce, sealed, aad=b""):
    """RFC 8439 ChaCha20-Poly1305 decrypt. Returns plaintext bytes or None if invalid."""
    if len(key) != 32 or len(nonce) != 12 or len(sealed) < 16:
        return None
    return (_native.open if _native is not None else py_aead_open)(key, nonce, sealed, aad)


# ---------------- Session framing & LineBook ----------------

def derive_keys(shared, client_pub, server_pub):
    """Derive independent up (client->server) and down (server->client) 32-byte keys."""
    def k(way):
        return hashlib.sha256(b"chartdesk-lan 1 " + way + shared + client_pub + server_pub).digest()
    return k(b"up"), k(b"down")


def seq_nonce(n):
    return b"\x00\x00\x00\x00" + struct.pack(">Q", n)


def seq_aad(line_id, n):
    return f"{line_id} {n}".encode("utf-8")


def _unhex32(s):
    if not isinstance(s, str) or len(s) != 64:
        return None
    try:
        raw = bytes.fromhex(s)
    except ValueError:
        return None
    return raw if len(raw) == 32 else None


class _Line:
    __slots__ = ("up", "down", "used", "newest", "last", "known")

    def __init__(self, up, down, now):
        self.up = up
        self.down = down
        self.used = set()
        self.newest = 0
        self.last = now
        self.known = False


class LineBook:
    """Thread-safe table of active encrypted LAN sessions with replay protection."""

    def __init__(self, clock=time.monotonic, most=MOST, behind=BEHIND):
        self._lock = threading.Lock()
        self._lines = {}
        self._clock = clock
        self._most = most
        self._behind = behind

    def hello(self, client_pub_hex):
        client_pub = _unhex32(client_pub_hex)
        if client_pub is None:
            return None
        server_secret = secrets.token_bytes(32)
        server_pub = x25519_public(server_secret)
        shared = x25519(server_secret, client_pub)
        # Reject non-contributory low-order points (all-zero shared secret)
        if shared == b"\x00" * 32:
            return None
        up, down = derive_keys(shared, client_pub, server_pub)
        line_id = secrets.token_hex(16)
        now = self._clock()
        with self._lock:
            while len(self._lines) >= self._most:
                # Evict oldest UNLINKED line first so floods can never kick a paired phone
                victim = min(self._lines.items(), key=lambda kv: (kv[1].known, kv[1].last))[0]
                del self._lines[victim]
            self._lines[line_id] = _Line(up, down, now)
        return line_id, server_pub.hex()

    def is_known(self, line_id):
        with self._lock:
            line = self._lines.get(line_id)
            return None if line is None else line.known

    def mark_known(self, line_id, known):
        with self._lock:
            line = self._lines.get(line_id)
            if line is not None:
                line.known = bool(known)

    def open(self, line_id, n, sealed):
        if not isinstance(line_id, str) or not isinstance(n, int) or n <= 0 or n >= (1 << 64) - 1:
            return None
        with self._lock:
            line = self._lines.get(line_id)
            if line is None:
                return None
            if n in line.used or (line.newest > self._behind and n + self._behind < line.newest):
                return None
            up = line.up
        plain = aead_open(up, seq_nonce(n), sealed, seq_aad(line_id, n))
        if plain is None:
            return None
        now = self._clock()
        with self._lock:
            line = self._lines.get(line_id)
            if line is None:
                return None
            if n in line.used or (line.newest > self._behind and n + self._behind < line.newest):
                return None
            line.used.add(n)
            if n > line.newest:
                line.newest = n
            floor = line.newest - self._behind
            if floor > 0 and len(line.used) > self._behind:
                line.used = {x for x in line.used if x >= floor}
            line.last = now
        return plain

    def seal(self, line_id, n, plain):
        if not isinstance(line_id, str) or not isinstance(n, int) or n <= 0 or n >= (1 << 64) - 1:
            return None
        with self._lock:
            line = self._lines.get(line_id)
            if line is None:
                return None
            down = line.down
        return aead_seal(down, seq_nonce(n), plain, seq_aad(line_id, n))

    def hang_up(self):
        with self._lock:
            self._lines.clear()

    def count(self):
        with self._lock:
            return len(self._lines)

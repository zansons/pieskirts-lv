"""Shared helpers for the portal box scripts (stdlib only).

Config: /home/box/secrets/portal_<brand>.json (chmod 600):
    {"url": "https://<ref>.supabase.co/functions/v1/bot-api", "key": "<bot key>"}
Env overrides (tests): PORTAL_SECRETS_DIR, PORTAL_STATE_DIR, PORTAL_CLIENTS_ROOT_<BRAND>.
"""
import json, os, re, ssl, tempfile, time, unicodedata, urllib.error, urllib.parse, urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

RIGA = ZoneInfo("Europe/Riga")
BRANDS = {
    "pieskirts": {"clients_root": "/workspace/granti/clients", "mailbox": "pieskirts", "actor": "bot:pieskirts", "from": "portal@pieskirts.lv"},
    "iesniegts": {"clients_root": "/workspace/iepirkumi/clients", "mailbox": "iesniegts", "actor": "bot:iesniegts", "from": "portal@iesniegts.lv"},
}
SECRETS_DIR = Path(os.environ.get("PORTAL_SECRETS_DIR", "/home/box/secrets"))
STATE_DIR = Path(os.environ.get("PORTAL_STATE_DIR", "/workspace/portal/state"))
EVENTS_LOG = STATE_DIR.parent / "events.log"
DASHES = ("\u2013", "\u2014")


class ApiError(Exception):
    def __init__(self, status, code):
        super().__init__(f"{status} {code}")
        self.status, self.code = status, code


def clients_root(brand):
    return Path(os.environ.get("PORTAL_CLIENTS_ROOT_" + brand.upper(), BRANDS[brand]["clients_root"]))


def load_config(brand):
    p = SECRETS_DIR / f"portal_{brand}.json"
    cfg = json.loads(p.read_text())
    if not cfg.get("url") or not cfg.get("key"):
        raise SystemExit(f"{p}: url and key are required")
    return cfg


class Api:
    def __init__(self, brand, timeout=30):
        self.brand, self.cfg, self.timeout = brand, load_config(brand), timeout
        self.ctx = ssl.create_default_context()

    def call(self, method, path, body=None, params=None):
        url = self.cfg["url"].rstrip("/") + path
        if params:
            url += "?" + urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method, headers={
            "Authorization": "Bearer " + self.cfg["key"], "Content-Type": "application/json", "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=self.timeout, context=self.ctx if url.startswith("https") else None) as r:
                out = json.loads(r.read().decode() or "{}")
        except urllib.error.HTTPError as e:
            try:
                out = json.loads(e.read().decode() or "{}")
            except ValueError:
                out = {}
            raise ApiError(e.code, out.get("error", "http_error")) from None
        if not out.get("ok"):
            raise ApiError(200, out.get("error", "not_ok"))
        return out.get("data")

    def download(self, url, dest, max_bytes=26 * 1024 * 1024):
        dest = Path(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=dest.parent, prefix=".part-")
        size = 0
        try:
            with os.fdopen(fd, "wb") as f, urllib.request.urlopen(url, timeout=self.timeout, context=self.ctx if url.startswith("https") else None) as r:
                while True:
                    chunk = r.read(65536)
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > max_bytes:
                        raise ApiError(413, "file_too_large")
                    f.write(chunk)
            os.chmod(tmp, 0o600)
            os.replace(tmp, dest)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)
        return dest

    def put_file(self, signed_url, path, content_type="application/octet-stream"):
        data = Path(path).read_bytes()
        req = urllib.request.Request(signed_url, data=data, method="PUT", headers={"Content-Type": content_type, "x-upsert": "false"})
        with urllib.request.urlopen(req, timeout=max(self.timeout, 120), context=self.ctx if signed_url.startswith("https") else None) as r:
            return r.status


def atomic_write_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".tmp-")
    with os.fdopen(fd, "w") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def load_json(path, default):
    try:
        return json.loads(Path(path).read_text())
    except (FileNotFoundError, ValueError):
        return default


def safe_name(name, limit=120):
    n = unicodedata.normalize("NFKD", name or "fails")
    n = "".join(c for c in n if not unicodedata.combining(c))
    n = re.sub(r"[^A-Za-z0-9._-]+", "_", n).lstrip("._")
    return (n or "fails")[-limit:]


def riga_now():
    from datetime import datetime
    return datetime.now(RIGA)


def is_quiet(now=None):
    if os.environ.get("PORTAL_TEST_NOT_QUIET") == "1":  # tests only
        return False
    h = (now or riga_now()).hour
    return h >= 22 or h < 7


def check_client_text(text, field):
    """Client-visible text: Latvian, max 500 chars, no em or en dashes."""
    if text is None:
        return None
    t = text.strip()
    if len(t) > 500:
        raise SystemExit(f"{field}: max 500 characters")
    if any(d in t for d in DASHES):
        raise SystemExit(f"{field}: no em or en dashes in client text")
    return t


def log_event(rec):
    EVENTS_LOG.parent.mkdir(parents=True, exist_ok=True)
    rec = dict(rec, logged_at=riga_now().isoformat(timespec="seconds"))
    with open(EVENTS_LOG, "a") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")

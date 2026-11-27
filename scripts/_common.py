"""upload_dataset.py ve export_results.py için ortak yardımcılar.

Supabase'e doğrudan REST ile konuşur (supabase-py sürüm farklarına takılmamak için):
  * PostgREST:  {SUPABASE_URL}/rest/v1/...
  * Storage:    {SUPABASE_URL}/storage/v1/object/{bucket}/{path}
"""

from __future__ import annotations

import json
import os
import random
import sys
import time
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import quote

import requests
from requests.adapters import HTTPAdapter

REPO_ROOT = Path(__file__).resolve().parent.parent


def load_env(env_file: str | None) -> None:
    """Basit .env okuyucu: KEY=VALUE satırları. Zaten tanımlı değişkenlere dokunmaz."""
    candidates = [Path(env_file)] if env_file else [REPO_ROOT / ".env.local", REPO_ROOT / ".env"]
    for p in candidates:
        if not p.is_file():
            continue
        for line in p.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            v = v.strip().strip('"').strip("'")
            os.environ.setdefault(k.strip(), v)
        return
    if env_file:
        sys.exit(f"env dosyası bulunamadı: {env_file}")


def require_env(name: str) -> str:
    v = os.environ.get(name, "").strip()
    if not v:
        sys.exit(f"Eksik environment değişkeni: {name} (bkz. .env.example)")
    return v


def load_classes() -> list[dict[str, Any]]:
    cfg = json.loads((REPO_ROOT / "config" / "classes.json").read_text(encoding="utf-8"))
    return cfg["classes"]


class Supabase:
    def __init__(self, url: str, key: str, bucket: str, pool: int = 16):
        self.url = url.rstrip("/")
        self.bucket = bucket
        self.headers = {"apikey": key}
        # Eski service_role anahtarı bir JWT'dir ve Authorization'da da gönderilir.
        # Yeni sb_secret_... anahtarları sadece apikey başlığıyla gönderilir.
        if key.startswith("eyJ"):
            self.headers["Authorization"] = f"Bearer {key}"
        self.http = requests.Session()
        adapter = HTTPAdapter(pool_connections=pool, pool_maxsize=pool)
        self.http.mount("http://", adapter)
        self.http.mount("https://", adapter)

    # ---------- helpers ----------
    def _req(self, method: str, url: str, retries: int = 8, **kw) -> requests.Response:
        headers = {**self.headers, **kw.pop("headers", {})}
        for attempt in range(retries):
            try:
                r = self.http.request(method, url, headers=headers, timeout=60, **kw)
                if r.status_code < 500 and r.status_code != 429:
                    return r
                err = f"HTTP {r.status_code}: {r.text[:300]}"
            except requests.RequestException as e:
                err = str(e)
            if attempt + 1 < retries:
                # 429 (ücretsiz planda "too many connections") ve 5xx: artan bekleme + rastgele kaydırma
                time.sleep(min(30.0, 1.5 * 2**attempt) * (0.7 + 0.6 * random.random()))
        raise RuntimeError(f"{method} {url} başarısız: {err}")

    @staticmethod
    def _check(r: requests.Response, what: str) -> requests.Response:
        if r.status_code >= 300:
            raise RuntimeError(f"{what}: HTTP {r.status_code}: {r.text[:500]}")
        return r

    # ---------- storage ----------
    def upload(self, path: str, data: bytes, content_type: str) -> None:
        url = f"{self.url}/storage/v1/object/{self.bucket}/{quote(path)}"
        r = self._req(
            "POST",
            url,
            data=data,
            headers={"Content-Type": content_type, "x-upsert": "true", "cache-control": "max-age=3600"},
        )
        self._check(r, f"upload {path}")

    # ---------- postgrest ----------
    def select_all(self, table: str, select: str, page: int = 1000) -> Iterator[dict]:
        start = 0
        while True:
            r = self._req(
                "GET",
                f"{self.url}/rest/v1/{table}",
                params={"select": select, "order": "id"},
                headers={"Range-Unit": "items", "Range": f"{start}-{start + page - 1}"},
            )
            self._check(r, f"select {table}")
            rows = r.json()
            yield from rows
            if len(rows) < page:
                return
            start += page

    def upsert(self, table: str, rows: list[dict], on_conflict: str) -> None:
        if not rows:
            return
        r = self._req(
            "POST",
            f"{self.url}/rest/v1/{table}",
            params={"on_conflict": on_conflict},
            json=rows,
            headers={"Prefer": "resolution=merge-duplicates,return=minimal", "Content-Type": "application/json"},
        )
        self._check(r, f"upsert {table}")

    def rpc_all(self, fn: str, args: dict, page: int = 1000) -> Iterator[dict]:
        start = 0
        while True:
            # Not: POST /rpc çağrılarında Range başlığı yok sayılıyor → limit/offset parametresi kullan
            r = self._req(
                "POST",
                f"{self.url}/rest/v1/rpc/{fn}",
                params={"limit": page, "offset": start},
                json=args,
                headers={"Content-Type": "application/json"},
            )
            self._check(r, f"rpc {fn}")
            rows = r.json()
            yield from rows
            if len(rows) < page:
                return
            start += page


def connect() -> Supabase:
    return Supabase(
        require_env("SUPABASE_URL"),
        require_env("SUPABASE_SERVICE_ROLE_KEY"),
        os.environ.get("SUPABASE_BUCKET", "dataset").strip() or "dataset",
    )


def parse_data_yaml(data_dir: Path) -> dict[str, Path]:
    """data.yaml'dan train/val liste dosyalarını oku (PyYAML gerektirmeyen basit okuyucu)."""
    y = data_dir / "data.yaml"
    out: dict[str, Path] = {}
    if not y.is_file():
        return out
    base = data_dir
    for line in y.read_text(encoding="utf-8").splitlines():
        s = line.split("#", 1)[0].strip()
        if ":" not in s:
            continue
        k, v = (x.strip().strip("'\"") for x in s.split(":", 1))
        if k == "path" and v:
            base = Path(v)
        elif k in ("train", "val", "test") and v:
            p = Path(v)
            out[k] = p if p.is_absolute() else (base / p)
    # path: farklı bir makineye aitse, liste dosyalarını data_dir içinde ara
    return {k: (p if p.is_file() else data_dir / p.name) for k, p in out.items()}


def rel_from_list_line(line: str, data_dir: Path) -> str | None:
    """Liste satırından 'images/' altındaki göreli yolu (uzantısız) çıkar.

    /.../sam3_cikti_v4/images/1017_0040/camera_front/frames/0000.jpg → 1017_0040/camera_front/frames/0000
    """
    s = line.strip()
    if not s:
        return None
    p = Path(s)
    # Not: resolve() KULLANMA — images/ içindeki dosyalar symlink, hedefe giderdi.
    images = Path(os.path.abspath(data_dir / "images"))
    try:
        rel = Path(os.path.normpath(p)).relative_to(images) if p.is_absolute() else None
    except ValueError:
        rel = None
    if rel is None:
        parts = p.parts
        if "images" in parts:
            idx = len(parts) - 1 - parts[::-1].index("images")
            rel = Path(*parts[idx + 1 :])
        elif not p.is_absolute():
            rel = p
        else:
            return None
    return str(rel.with_suffix("")).replace(os.sep, "/")


def fmt_eta(seconds: float) -> str:
    seconds = int(max(0, seconds))
    h, rem = divmod(seconds, 3600)
    m, s = divmod(rem, 60)
    return f"{h}sa {m:02d}dk" if h else f"{m}dk {s:02d}sn"

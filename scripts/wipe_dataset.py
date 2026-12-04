#!/usr/bin/env python3
"""Supabase'deki veri setini tamamen siler: tüm örnekler, oylar, kilitler ve Storage'daki görüntü/maske dosyaları.

Yeni bir veri setine geçmeden önce kullanılır. Geri alınamaz: önce export_results.py ile sonuçları yedekle.
Şema, fonksiyonlar ve site ayarları (şifreler vb.) olduğu gibi kalır.

Silmeden önce şu anki setin sıralaması datasets tablosuna dondurulur (sitede "Veri seti" seçicisinden
geçmiş liderler görüntülenir) ve --yeni-ad ile yeni set için kayıt açılır.

  python scripts/export_results.py --out yedek_<tarih>        # önce yedek
  python scripts/wipe_dataset.py --evet --yeni-ad "Set 3 — ..."
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import connect, load_env  # noqa: E402


def storage_list(sb, prefix: str) -> list[str]:
    """Storage'da prefix altındaki tüm dosyaların yolları (klasörlere iner)."""
    out, offset = [], 0
    while True:
        r = sb._check(sb._req("POST", f"{sb.url}/storage/v1/object/list/{sb.bucket}", headers=sb.headers,
                              json={"prefix": prefix, "limit": 1000, "offset": offset}), "storage list")
        items = r.json()
        for it in items:
            path = f"{prefix}/{it['name']}" if prefix else it["name"]
            if it.get("id") is None:  # klasör
                out += storage_list(sb, path)
            else:
                out.append(path)
        if len(items) < 1000:
            return out
        offset += 1000


def storage_delete(sb, paths: list[str]) -> None:
    for i in range(0, len(paths), 500):
        sb._check(sb._req("DELETE", f"{sb.url}/storage/v1/object/{sb.bucket}", headers=sb.headers,
                          json={"prefixes": paths[i:i + 500]}), "storage delete")
        print(f"  Storage: {min(i + 500, len(paths))}/{len(paths)} dosya silindi", end="\r", flush=True)
    print()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--evet", action="store_true", help="Silmeyi onayla (verilmezse yalnızca sayar)")
    ap.add_argument("--yeni-ad", help='Sıradaki veri setinin sıralamada görünecek adı, ör. "Set 3 — Aralık kapısı"')
    ap.add_argument("--arsivleme", action="store_true", help="Sıralamayı arşivlemeden sil (önerilmez)")
    ap.add_argument("--env-file")
    a = ap.parse_args()
    load_env(a.env_file)
    sb = connect()

    n_samples = len(list(sb.select_all("samples", "id")))
    n_votes = len(list(sb.select_all("votes", "id")))
    files = storage_list(sb, "")
    print(f"Supabase'de: {n_samples} örnek, {n_votes} oy, Storage'da {len(files)} dosya (bucket {sb.bucket})")
    if not a.evet:
        print("Silmek için --evet ile tekrar çalıştır.")
        return
    if not a.arsivleme and not a.yeni_ad:
        sys.exit('Sıralama geçmişi için yeni setin adını ver: --yeni-ad "Set N — ..." '
                 "(arşivlemeden silmek için --arsivleme)")

    if not a.arsivleme:
        import os
        required = int(os.environ.get("REQUIRED_VOTES", "2") or 2)
        r = sb._check(sb._req("POST", f"{sb.url}/rest/v1/rpc/archive_current_dataset",
                              json={"p_required": required}), "archive_current_dataset")
        arsiv = r.json()
        if arsiv is None:
            print("  Uyarı: datasets'te açık (şu anki) set yok, sıralama arşivlenmedi")
        else:
            print(f"  Sıralama arşivlendi: veri seti {arsiv}")

    # samples silinince votes ve assignments da cascade ile silinir; yine de sırayla temizle
    for table, col in (("assignments", "sample_id"), ("votes", "id"), ("samples", "id")):
        sb._check(sb._req("DELETE", f"{sb.url}/rest/v1/{table}", headers={**sb.headers, "Prefer": "return=minimal"},
                          params={col: "gte.0"}), f"{table} delete")
        print(f"  {table}: silindi")
    storage_delete(sb, files)
    if not a.arsivleme:
        ids = [int(d["id"]) for d in sb.select_all("datasets", "id")]
        yeni = max(ids, default=0) + 1
        sb.upsert("datasets", [{"id": yeni, "name": a.yeni_ad}], on_conflict="id")
        print(f"  Yeni set açıldı: {yeni} — {a.yeni_ad} (sıralaması bu andan itibaren canlı)")
    kalan = len(storage_list(sb, ""))
    print(f"Bitti. Kalan: {len(list(sb.select_all('samples', 'id')))} örnek, {kalan} dosya")


if __name__ == "__main__":
    main()

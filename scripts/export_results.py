#!/usr/bin/env python3
"""Oylama sonuçlarını Supabase'den çeker ve veri setini ayırır.

Her zaman üretilenler (--out klasörüne):
  results.csv                 sample_id, image_path, mask_path, split, sequence, votes, good, bad, unsure, status, final_decision
  lists/good.txt, bad.txt, unsure.txt, disputed.txt, pending.txt
                              her satırda görüntünün images/ altındaki yolu (ör. 1017_0040/camera_front/frames/0124.jpg)

--data-dir verilirse ayrıca:
  egitim.txt, dogrulama.txt   orijinal YOLO listeleri, --drop'taki kararlar ÇIKARILMIŞ halde
  data.yaml                   bu temiz listeleri gösteren YOLO veri tanımı (doğrudan eğitimde kullanılabilir)

--mode symlink|copy ile ayrıca:
  good/ bad/ unsure/ disputed/  her birinin altında images/, labels/, masks/ (YOLO düzeninde)

Nihai karar:
  admin kararı varsa o; yoksa yeterli oy (REQUIRED_VOTES) varsa ve hepsi aynıysa o etiket;
  oylar çelişiyorsa 'disputed'; hiç oy yoksa 'pending'.
  Tek oyu olan (2 oylu modda eksik) örnekler varsayılan olarak o oyun kararını alır;
  --strict verilirse 'pending' sayılır.

Örnekler:
    python scripts/export_results.py --out results
    python scripts/export_results.py --out results --data-dir ~/Desktop/sam3_cikti_v4
    python scripts/export_results.py --out results --data-dir ~/Desktop/sam3_cikti_v4 --mode symlink --drop bad,disputed
"""

from __future__ import annotations

import argparse
import csv
import os
import shutil
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import connect, load_env, parse_data_yaml, rel_from_list_line  # noqa: E402

BUCKETS = ("good", "bad", "unsure", "disputed", "pending")


def bucket_of(row: dict, strict: bool) -> str:
    status = row["status"]
    if status == "disputed":
        return "disputed"
    if status == "pending" or (strict and status == "partial"):
        return "pending"
    return row["decision"] or "pending"


def rel_of(image_path: str) -> str:
    """images/1017_0040/.../0124.jpg → 1017_0040/.../0124"""
    p = image_path[len("images/") :] if image_path.startswith("images/") else image_path
    return os.path.splitext(p)[0]


def place(src: Path, dst: Path, mode: str) -> None:
    if not src.exists():
        return
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists() or dst.is_symlink():
        dst.unlink()
    if mode == "symlink":
        dst.symlink_to(src.resolve())
    else:
        shutil.copy2(src, dst)  # symlink'i takip eder, gerçek dosyayı kopyalar


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, default=Path("results"))
    ap.add_argument("--data-dir", type=Path, help="Yerel veri klasörü (temiz listeler ve dosya ayırma için)")
    ap.add_argument("--mode", choices=["list", "symlink", "copy"], default="list")
    ap.add_argument(
        "--drop",
        default="bad",
        help="Temiz listelerden çıkarılacak kararlar, virgülle (varsayılan: bad). ör. bad,disputed,unsure",
    )
    ap.add_argument("--strict", action="store_true", help="Eksik oylu örnekleri karar verilmemiş say")
    ap.add_argument("--required-votes", type=int, help="Varsayılan: REQUIRED_VOTES env ya da 2")
    ap.add_argument("--env-file")
    args = ap.parse_args()

    load_env(args.env_file)
    required = args.required_votes or int(os.environ.get("REQUIRED_VOTES", "2") or 2)
    drop = {d.strip() for d in args.drop.split(",") if d.strip()}
    bad_drop = drop - set(BUCKETS)
    if bad_drop:
        sys.exit(f"--drop içinde bilinmeyen değer: {bad_drop}")

    sb = connect()
    print(f"Sonuçlar çekiliyor (gereken oy: {required})…")
    rows = list(sb.rpc_all("sample_results", {"p_required": required, "p_status": None}))
    print(f"{len(rows)} örnek")

    out: Path = args.out
    out.mkdir(parents=True, exist_ok=True)

    # results.csv
    with open(out / "results.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(
            ["sample_id", "image_path", "mask_path", "split", "sequence", "votes", "good", "bad", "unsure", "status", "final_decision"]
        )
        for r in rows:
            votes = "|".join(f"{k}:{v}" for k, v in sorted((r.get("votes") or {}).items()))
            w.writerow(
                [r["sample_id"], r["image_path"], r["mask_path"], r["split"], r["sequence"], votes,
                 r["good"], r["bad"], r["unsure"], r["status"], r["decision"] or ""]
            )

    # lists/
    by_bucket: dict[str, list[str]] = {b: [] for b in BUCKETS}
    bucket_by_rel: dict[str, str] = {}
    for r in rows:
        b = bucket_of(r, args.strict)
        rel = rel_of(r["image_path"])
        by_bucket[b].append(rel + ".jpg")
        bucket_by_rel[rel] = b
    (out / "lists").mkdir(exist_ok=True)
    for b, items in by_bucket.items():
        (out / "lists" / f"{b}.txt").write_text("".join(x + "\n" for x in sorted(items)), encoding="utf-8")

    counts = Counter(bucket_by_rel.values())
    print("Dağılım: " + ", ".join(f"{b}={counts.get(b, 0)}" for b in BUCKETS))

    if args.data_dir:
        data_dir = args.data_dir.expanduser()
        lists = parse_data_yaml(data_dir)
        if not lists:
            print("UYARI: data.yaml bulunamadı; temiz listeler üretilmedi")
        written = {}
        for split, src in lists.items():
            if not src.is_file():
                print(f"UYARI: {src} yok, atlanıyor")
                continue
            kept, removed, unknown = [], 0, 0
            for line in src.read_text(encoding="utf-8").splitlines():
                rel = rel_from_list_line(line, data_dir)
                if rel is None:
                    continue
                b = bucket_by_rel.get(rel)
                if b is None:
                    unknown += 1  # veritabanında yok (yüklenmemiş) → olduğu gibi tut
                if b in drop:
                    removed += 1
                    continue
                kept.append(line.strip())
            dst = out / src.name
            dst.write_text("".join(x + "\n" for x in kept), encoding="utf-8")
            written[split] = dst.resolve()
            note = f", {unknown} tanesi veritabanında yok (tutuldu)" if unknown else ""
            print(f"{src.name}: {len(kept)} tutuldu, {removed} çıkarıldı ({', '.join(sorted(drop))}){note}")
        if written:
            names = (data_dir / "classes.txt").read_text().split() if (data_dir / "classes.txt").is_file() else []
            yaml = [f"# export_results.py tarafından üretildi — {', '.join(sorted(drop))} çıkarıldı", f"path: {data_dir.resolve()}"]
            yaml += [f"{k}: {v}" for k, v in written.items()]
            if names:
                yaml.append("names:")
                yaml += [f"  {i}: {n}" for i, n in enumerate(names)]
            (out / "data.yaml").write_text("\n".join(yaml) + "\n", encoding="utf-8")
            print(f"Temiz data.yaml: {out / 'data.yaml'}")

        if args.mode in ("symlink", "copy"):
            # masks/<klasör> içeriğini klasör başına bir kez tara (her kare için glob çok yavaş)
            mask_index: dict[str, dict[str, list[Path]]] = {}

            def masks_for(rel_dir: str, stem: str) -> list[Path]:
                if rel_dir not in mask_index:
                    idx: dict[str, list[Path]] = {}
                    d = data_dir / "masks" / rel_dir
                    if d.is_dir():
                        for f in d.iterdir():
                            if f.suffix == ".png":
                                idx.setdefault(f.name.split("_", 1)[0], []).append(f)
                    mask_index[rel_dir] = idx
                return mask_index[rel_dir].get(stem, [])

            n = 0
            for rel, b in bucket_by_rel.items():
                if b == "pending":
                    continue
                base = out / b
                place(data_dir / "images" / f"{rel}.jpg", base / "images" / f"{rel}.jpg", args.mode)
                place(data_dir / "labels" / f"{rel}.txt", base / "labels" / f"{rel}.txt", args.mode)
                rel_dir, stem = rel.rsplit("/", 1) if "/" in rel else ("", rel)
                for m in masks_for(rel_dir, stem):
                    place(m, base / "masks" / rel_dir / m.name, args.mode)
                n += 1
            print(f"{n} örnek {args.mode} ile {', '.join(b for b in BUCKETS if b != 'pending')} klasörlerine ayrıldı")
    elif args.mode != "list":
        sys.exit("--mode symlink/copy için --data-dir gerekli")

    print(f"Çıktılar: {out.resolve()}")


if __name__ == "__main__":
    main()

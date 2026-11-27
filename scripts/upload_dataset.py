#!/usr/bin/env python3
"""Yerel segmentasyon veri setini Supabase Storage'a yükler ve `samples` tablosuna ekler.

Beklenen klasör yapısı (sam3_cikti_v4 düzeni):

    <data-dir>/
      data.yaml                      train: egitim.txt / val: dogrulama.txt
      egitim.txt, dogrulama.txt      her satırda bir görüntü yolu (.../images/<rel>.jpg)
      images/<rel>.jpg               (symlink olabilir)
      masks/<rel_dir>/<stem>_<idx>_<sınıf>.png   nesne başına ikili maske (0/255)
      labels/<rel>.txt               YOLO-seg (maske PNG'si yoksa buradan çizilir)
      json/<rel>.json                (varsa genişlik/yükseklik buradan okunur)

Her örnek için:
  * görüntü → Storage: images/<rel>.jpg (olduğu gibi)
  * nesne maskeleri → tek bir renkli, saydam PNG → Storage: masks/<rel>.png
    (sınıf renkleri config/classes.json'dan; nesne sınırları beyaz kontur)
  * samples satırı: image_path, mask_path, split, sequence, meta

Yarıda kesilirse tekrar çalıştır: tabloda zaten olanlar atlanır.

Örnekler:
    python scripts/upload_dataset.py --data-dir ~/Desktop/sam3_cikti_v4
    python scripts/upload_dataset.py --data-dir fake_dataset --limit 50
    python scripts/upload_dataset.py --data-dir ~/Desktop/sam3_cikti_v4 --dry-run --preview-dir /tmp/maskeler --limit 20
"""

from __future__ import annotations

import argparse
import io
import json
import signal
import sys
import threading
import time
from collections import Counter
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import connect, fmt_eta, load_classes, load_env, parse_data_yaml, rel_from_list_line  # noqa: E402

CONTOUR_RGBA = (255, 255, 255, 235)


def hex_rgb(h: str) -> tuple[int, int, int]:
    h = h.lstrip("#")
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


class MaskBuilder:
    """Nesne maskelerini palet tabanlı (küçük) tek bir RGBA PNG'ye birleştirir."""

    def __init__(self, classes: list[dict]):
        self.classes = classes
        self.by_name = {c["name"]: c for c in classes}
        self.by_id = {int(c["id"]): c for c in classes}
        # palet: 0 = saydam, 1..N = sınıflar, N+1 = kontur
        self.index = {c["name"]: i + 1 for i, c in enumerate(classes)}
        self.contour_idx = len(classes) + 1
        palette = [0, 0, 0]
        for c in classes:
            palette += list(hex_rgb(c["color"]))
        palette += list(CONTOUR_RGBA[:3])
        self.palette = palette + [0] * (768 - len(palette))
        self.alpha = bytes([0] + [255] * len(classes) + [CONTOUR_RGBA[3]])

    @staticmethod
    def edge(m: np.ndarray) -> np.ndarray:
        """1 px iç kontur: maskede olup 4-komşusundan biri maskede olmayan pikseller."""
        p = np.pad(m, 1, constant_values=False)
        inner = p[:-2, 1:-1] & p[2:, 1:-1] & p[1:-1, :-2] & p[1:-1, 2:]
        return m & ~inner

    def build(self, instances: list[tuple[str, np.ndarray]], w: int, h: int) -> bytes:
        idx = np.zeros((h, w), dtype=np.uint8)
        order = {c["name"]: i for i, c in enumerate(self.classes)}
        # Sınıf sırasıyla çiz (config'teki sıra; sonraki üstte kalır)
        inst = sorted(instances, key=lambda t: order.get(t[0], 99))
        for name, m in inst:
            if name in self.index:
                idx[m] = self.index[name]
        for _, m in inst:
            idx[self.edge(m)] = self.contour_idx
        img = Image.fromarray(idx, mode="P")
        img.putpalette(self.palette)
        buf = io.BytesIO()
        img.save(buf, format="PNG", optimize=True, transparency=self.alpha)
        return buf.getvalue()


class MaskIndex:
    """masks/<dir> klasörlerini bir kez tarar: stem → [(sıra, sınıf adı, dosya)].

    (Her örnek için glob yapmak, binlerce dosyalı klasörlerde çok yavaş olur.)
    """

    def __init__(self, root: Path):
        self.root = root
        self.cache: dict[str, dict[str, list[tuple[int, str, Path]]]] = {}
        self.lock = threading.Lock()

    def get(self, rel_dir: str, stem: str) -> list[tuple[int, str, Path]]:
        with self.lock:
            idx = self.cache.get(rel_dir)
            if idx is None:
                idx = {}
                d = self.root / rel_dir
                if d.is_dir():
                    for f in d.iterdir():
                        if f.suffix != ".png":
                            continue
                        # <stem>_<sıra>_<sınıf adı>.png  (sınıf adında '_' olabilir: gate_leg)
                        parts = f.stem.split("_", 2)
                        if len(parts) == 3 and parts[1].isdigit():
                            idx.setdefault(parts[0], []).append((int(parts[1]), parts[2], f))
                for v in idx.values():
                    v.sort()
                self.cache[rel_dir] = idx
        return idx.get(stem, [])


def load_instances(
    data_dir: Path, rel: str, classes: MaskBuilder, masks: MaskIndex, w: int, h: int
) -> tuple[list, str]:
    """(sınıf_adı, bool maske) listesi ve kaynak türü ('png' | 'yolo' | 'none')."""
    rel_dir, stem = rel.rsplit("/", 1) if "/" in rel else ("", rel)
    out: list[tuple[str, np.ndarray]] = []
    files = masks.get(rel_dir, stem)
    for _, name, f in files:
        with Image.open(f) as im:
            a = np.array(im.convert("L"))
        if a.shape != (h, w):
            a = np.array(Image.fromarray(a).resize((w, h), Image.NEAREST))
        out.append((name, a > 127))
    if files:
        return out, "png"

    # Yedek: YOLO-seg poligonlarından maske çiz (format dönüşümü)
    lab = data_dir / "labels" / f"{rel}.txt"
    if lab.is_file():
        for line in lab.read_text().splitlines():
            vals = line.split()
            if len(vals) < 7:
                continue
            cls = classes.by_id.get(int(float(vals[0])))
            if not cls:
                continue
            xy = [float(v) for v in vals[1:]]
            pts = [(xy[i] * w, xy[i + 1] * h) for i in range(0, len(xy) - 1, 2)]
            canvas = Image.new("L", (w, h), 0)
            ImageDraw.Draw(canvas).polygon(pts, fill=255)
            out.append((cls["name"], np.array(canvas) > 127))
        return out, "yolo"
    return out, "none"


def image_size(data_dir: Path, rel: str, img_path: Path) -> tuple[int, int]:
    js = data_dir / "json" / f"{rel}.json"
    if js.is_file():
        try:
            d = json.loads(js.read_text())
            if d.get("width") and d.get("height"):
                return int(d["width"]), int(d["height"])
        except (ValueError, OSError):
            pass
    with Image.open(img_path) as im:
        return im.size


def collect(data_dir: Path, lists: list[tuple[Path, str]]) -> list[tuple[str, str]]:
    seen: dict[str, str] = {}
    for path, split in lists:
        if not path.is_file():
            sys.exit(f"Liste dosyası bulunamadı: {path}")
        n = 0
        for line in path.read_text(encoding="utf-8").splitlines():
            rel = rel_from_list_line(line, data_dir)
            if rel and rel not in seen:
                seen[rel] = split
                n += 1
        print(f"  {path.name}: {n} örnek → split={split}")
    return list(seen.items())


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-dir", required=True, type=Path)
    ap.add_argument(
        "--list",
        action="append",
        default=[],
        metavar="DOSYA:SPLIT",
        help="Hangi listeler yüklensin (ör. egitim.txt:train). Verilmezse data.yaml'daki train/val kullanılır.",
    )
    ap.add_argument("--workers", type=int, default=4, help="Paralel yükleme sayısı (varsayılan 4; Supabase ücretsiz planda 4'ü geçme)")
    ap.add_argument("--limit", type=int, default=0, help="Sadece ilk N örnek (deneme için)")
    ap.add_argument("--force", action="store_true", help="Tabloda olanları da yeniden yükle (maskeleri yeniden üretir)")
    ap.add_argument("--dry-run", action="store_true", help="Hiçbir şey yükleme; sadece kontrol et")
    ap.add_argument("--preview-dir", type=Path, help="--dry-run ile: üretilen maske PNG'lerini buraya yaz")
    ap.add_argument("--env-file", help="Varsayılan: proje kökündeki .env.local veya .env")
    ap.add_argument("--batch", type=int, default=200, help="Tabloya kaç satırda bir yazılsın")
    args = ap.parse_args()

    data_dir: Path = args.data_dir.expanduser()
    if not (data_dir / "images").is_dir():
        sys.exit(f"{data_dir}/images bulunamadı")
    load_env(args.env_file)
    builder = MaskBuilder(load_classes())
    mask_index = MaskIndex(data_dir / "masks")

    if args.list:
        lists = []
        for spec in args.list:
            f, _, split = spec.partition(":")
            p = Path(f).expanduser()
            lists.append((p if p.is_absolute() else data_dir / p, split or p.stem))
    else:
        y = parse_data_yaml(data_dir)
        if not y:
            sys.exit("data.yaml bulunamadı ya da train/val yok; --list DOSYA:SPLIT ver")
        lists = [(p, k) for k, p in y.items()]

    print("Listeler okunuyor:")
    items = collect(data_dir, lists)
    print(f"Toplam {len(items)} benzersiz örnek")

    sb = None if args.dry_run else connect()
    if sb and not args.force:
        existing = {r["image_path"] for r in sb.select_all("samples", "id,image_path")}
        before = len(items)
        items = [(rel, s) for rel, s in items if f"images/{rel}.jpg" not in existing]
        print(f"Tabloda zaten {before - len(items)} örnek var → atlanıyor")
    if args.limit:
        items = items[: args.limit]
    if not items:
        print("Yüklenecek bir şey yok ✔")
        return
    if args.preview_dir:
        args.preview_dir.mkdir(parents=True, exist_ok=True)

    stop = threading.Event()

    def on_sigint(*_):
        if stop.is_set():
            sys.exit(130)
        print("\nDurduruluyor… (devam eden yüklemeler bitince kaydedilecek; zorla çıkmak için tekrar Ctrl+C)")
        stop.set()

    signal.signal(signal.SIGINT, on_sigint)

    sources: Counter = Counter()
    missing: list[str] = []

    def work(rel: str, split: str) -> dict | None:
        if stop.is_set():
            return None
        img_path = data_dir / "images" / f"{rel}.jpg"
        if not img_path.exists():  # bozuk symlink dahil
            missing.append(rel)
            return None
        w, h = image_size(data_dir, rel, img_path)
        inst, source = load_instances(data_dir, rel, builder, mask_index, w, h)
        sources[source] += 1
        mask_png = builder.build(inst, w, h)
        image_key, mask_key = f"images/{rel}.jpg", f"masks/{rel}.png"
        if args.dry_run:
            if args.preview_dir:
                (args.preview_dir / (rel.replace("/", "__") + ".png")).write_bytes(mask_png)
        else:
            sb.upload(image_key, img_path.read_bytes(), "image/jpeg")
            sb.upload(mask_key, mask_png, "image/png")
        counts = Counter(name for name, _ in inst)
        return {
            "image_path": image_key,
            "mask_path": mask_key,
            "split": split,
            "sequence": rel.split("/", 1)[0],
            "meta": {"w": w, "h": h, "n": len(inst), "classes": dict(counts), "rel": rel, "source": source},
        }

    pending_rows: list[dict] = []
    done = failed = 0
    t0 = time.time()
    last_print = 0.0
    total = len(items)

    def flush():
        nonlocal pending_rows
        if pending_rows and sb:
            sb.upsert("samples", pending_rows, on_conflict="image_path")
        pending_rows = []

    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        it = iter(items)
        futures = set()
        # Sınırlı sayıda iş kuyrukta tut (bellek + Ctrl+C sonrası hızlı duruş)
        for _ in range(args.workers * 2):
            nxt = next(it, None)
            if nxt:
                futures.add(pool.submit(work, *nxt))
        while futures:
            finished, futures = wait(futures, return_when=FIRST_COMPLETED)
            for f in finished:
                try:
                    row = f.result()
                    if row:
                        pending_rows.append(row)
                        done += 1
                except Exception as e:  # noqa: BLE001
                    failed += 1
                    print(f"\n  HATA: {e}", file=sys.stderr)
                if not stop.is_set():
                    nxt = next(it, None)
                    if nxt:
                        futures.add(pool.submit(work, *nxt))
            if len(pending_rows) >= args.batch:
                flush()
            now = time.time()
            if now - last_print < 0.5 and futures:
                continue
            last_print = now
            el = now - t0
            rate = done / el if el > 0 else 0
            eta = (total - done - failed) / rate if rate > 0 else 0
            print(
                f"\r  {done}/{total} yüklendi · {failed} hata · {rate:.1f} örnek/sn · kalan ~{fmt_eta(eta)}   ",
                end="",
                flush=True,
            )
    flush()
    print()
    print(f"Bitti: {done} örnek {'kontrol edildi' if args.dry_run else 'yüklendi'}, {failed} hata.")
    print(f"Maske kaynakları: {dict(sources)}")
    if missing:
        print(f"Görüntüsü bulunamayan {len(missing)} örnek atlandı (ör. {missing[:3]})")
    if failed or stop.is_set():
        print("Eksikleri tamamlamak için komutu aynen tekrar çalıştır.")
        sys.exit(1)


if __name__ == "__main__":
    main()

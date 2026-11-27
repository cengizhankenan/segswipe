#!/usr/bin/env python3
"""Deneme için küçük sahte bir veri seti üretir (sam3_cikti_v4 ile aynı klasör düzeninde).

    python scripts/make_fake_dataset.py --out fake_dataset --frames 20

Üretilen: raw/ (gerçek jpg'ler), images/ (raw'a symlink — gerçek veri gibi), masks/ (nesne başına
ikili PNG), labels/ (YOLO-seg), json/, egitim.txt, dogrulama.txt, data.yaml, classes.txt.
Karelerin ~%30'unda maske bilerek bozuk (kaymış, eksik bacak, taşan maske) — ayıklamayı denemek için.
"""

from __future__ import annotations

import argparse
import json
import os
import random
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

W, H = 640, 480
CLASSES = ["gate", "gate_leg", "divider"]


def background(rng: random.Random) -> Image.Image:
    y = np.linspace(0, 1, H)[:, None]
    x = np.linspace(0, 1, W)[None, :]
    ones = np.ones((H, W))
    base = np.stack(
        [ones * (20 + 30 * y + 10 * x), ones * (70 + 60 * (1 - y) + 20 * x), ones * (90 + 70 * (1 - y))], axis=-1
    ) + np.random.default_rng(rng.randint(0, 10**6)).normal(0, 6, (H, W, 3))
    return Image.fromarray(np.clip(base, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.8))


def rect_mask(box) -> np.ndarray:
    m = Image.new("L", (W, H), 0)
    ImageDraw.Draw(m).rectangle(box, fill=255)
    return np.array(m)


def polygon_from_mask(m: np.ndarray) -> list[float]:
    ys, xs = np.nonzero(m)
    if len(xs) == 0:
        return []
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    pts = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
    return [v for x, y in pts for v in (x / W, y / H)]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=Path("fake_dataset"))
    ap.add_argument("--sequences", type=int, default=2)
    ap.add_argument("--frames", type=int, default=20, help="Sekans başına kare")
    ap.add_argument("--seed", type=int, default=7)
    args = ap.parse_args()
    rng = random.Random(args.seed)
    out = args.out.resolve()

    train_lines, val_lines = [], []
    for s in range(args.sequences):
        seq = f"9000_{s:04d}"
        rel_dir = f"{seq}/camera_front/frames"
        for d in ("raw", "images", "masks", "labels", "json"):
            (out / d / rel_dir).mkdir(parents=True, exist_ok=True)
        cx, cy, gw = rng.randint(220, 420), rng.randint(140, 260), rng.randint(220, 320)
        for i in range(args.frames):
            stem = f"{i:04d}"
            # Kapı yavaşça hareket etsin
            x0 = int(cx - gw / 2 + 4 * i)
            x1 = x0 + gw
            top = cy - 60 + 2 * i
            bottom = top + 170
            im = background(rng)
            dr = ImageDraw.Draw(im)
            bar = (x0, top, x1, top + 14)
            leg_l = (x0, top, x0 + 14, bottom)
            leg_r = (x1 - 14, top, x1, bottom)
            div = ((x0 + x1) // 2 - 6, top, (x0 + x1) // 2 + 6, top + 90)
            for b, col in ((bar, (235, 235, 230)), (leg_l, (30, 30, 30)), (leg_r, (30, 30, 30)), (div, (220, 60, 40))):
                dr.rectangle(b, fill=col)

            gate = np.maximum.reduce([rect_mask(bar), rect_mask(leg_l), rect_mask(leg_r)])
            instances = [("gate", gate), ("gate_leg", rect_mask(leg_l)), ("gate_leg", rect_mask(leg_r)), ("divider", rect_mask(div))]

            corrupt = rng.random() < 0.3
            if corrupt:
                kind = rng.choice(["shift", "drop", "spill"])
                if kind == "shift":
                    instances[0] = ("gate", np.roll(gate, rng.choice([-25, 25]), axis=1))
                elif kind == "drop":
                    instances.pop(rng.choice([1, 2]))
                else:
                    instances[3] = ("divider", rect_mask((div[0] - 40, div[1], div[2] + 40, div[3] + 120)))

            raw = out / "raw" / rel_dir / f"{stem}.jpg"
            im.save(raw, quality=88)
            link = out / "images" / rel_dir / f"{stem}.jpg"
            if link.exists() or link.is_symlink():
                link.unlink()
            os.symlink(raw, link)

            label_lines, dets = [], []
            for k, (name, m) in enumerate(instances):
                Image.fromarray(m).save(out / "masks" / rel_dir / f"{stem}_{k:02d}_{name}.png")
                poly = polygon_from_mask(m)
                cid = CLASSES.index(name)
                label_lines.append(" ".join([str(cid)] + [f"{v:.6f}" for v in poly]))
                ys, xs = np.nonzero(m)
                dets.append({"class_id": cid, "name": name, "score": round(rng.uniform(0.6, 0.95), 4),
                             "box": [float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max())]})
            (out / "labels" / rel_dir / f"{stem}.txt").write_text("\n".join(label_lines) + "\n")
            (out / "json" / rel_dir / f"{stem}.json").write_text(
                json.dumps({"image": str(raw), "width": W, "height": H, "detections": dets, "fake_corrupt": corrupt}, indent=1)
            )
            (val_lines if s == args.sequences - 1 and args.sequences > 1 else train_lines).append(str(link))

    (out / "egitim.txt").write_text("\n".join(train_lines) + "\n")
    (out / "dogrulama.txt").write_text("\n".join(val_lines) + "\n")
    (out / "classes.txt").write_text("\n".join(CLASSES) + "\n")
    (out / "data.yaml").write_text(
        f"path: {out}\ntrain: egitim.txt\nval: dogrulama.txt\nnames:\n" + "".join(f"  {i}: {n}\n" for i, n in enumerate(CLASSES))
    )
    print(f"{len(train_lines) + len(val_lines)} sahte kare üretildi → {out}")


if __name__ == "__main__":
    main()

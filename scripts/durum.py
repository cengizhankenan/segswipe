#!/usr/bin/env python3
"""Ayıklamanın ilerlemesi: kaç örnek oylandı, etiket dağılımı, kişi başı oy, anlaşmazlıklar.
  python3 scripts/durum.py
"""
import collections
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import connect, load_env  # noqa: E402

load_env(None)
sb = connect()
s = list(sb.select_all("samples", "id,vote_count,final_label"))
v = list(sb.select_all("votes", "id,sample_id,reviewer,label"))
n = len(s)
oy = collections.Counter(x["vote_count"] for x in s)
tamam = sum(c for k, c in oy.items() if k >= 2)
print(f"örnek {n} | oy {len(v)} | 2 oyu tamamlanan {tamam} (%{100 * tamam / max(n, 1):.1f}) | "
      f"1 oylu {oy.get(1, 0)} | hiç oylanmamış {oy.get(0, 0)}")
print("etiketler:", dict(collections.Counter(x["label"] for x in v)))
by = collections.defaultdict(list)
for x in v:
    by[x["sample_id"]].append(x["label"])
iki = [l for l in by.values() if len(l) >= 2]
print(f"uyuşan {sum(len(set(l)) == 1 for l in iki)} | anlaşmazlık {sum(len(set(l)) > 1 for l in iki)} | "
      f"admin kararı {sum(1 for x in s if x['final_label'])}")
print("kişi başı:", ", ".join(f"{k} {c}" for k, c in collections.Counter(x["reviewer"] for x in v).most_common()))

import { isAdmin, jsonError } from "@/lib/auth";
import { db } from "@/lib/supabase";
import { env } from "@/lib/env";
import { CSV_HEADER, resultToCsvRow } from "@/lib/csv";
import type { SampleResult } from "@/lib/types";

export const maxDuration = 60;

const PAGE = 1000; // Supabase API'nin tek istekte döndürdüğü üst sınır

/** Tüm sonuçları CSV olarak indir (sayfa sayfa çekip akış halinde yazar). */
export async function GET() {
  if (!(await isAdmin())) return jsonError("Yetkisiz", 401);

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        controller.enqueue(encoder.encode("﻿" + CSV_HEADER.join(",") + "\n"));
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await db()
            .rpc("sample_results", { p_required: env.requiredVotes, p_status: null })
            .range(from, from + PAGE - 1);
          if (error) throw new Error(error.message);
          const rows = (data ?? []) as SampleResult[];
          if (rows.length) controller.enqueue(encoder.encode(rows.map(resultToCsvRow).join("\n") + "\n"));
          if (rows.length < PAGE) break;
        }
        controller.close();
      } catch (e) {
        controller.error(e);
      }
    },
  });

  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="segswipe-sonuclar-${stamp}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}

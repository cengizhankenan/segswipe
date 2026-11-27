import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Açık sekmelerin yeni yayını fark etmesi için derleme kimliği. */
export function GET() {
  return NextResponse.json(
    { build: process.env.NEXT_PUBLIC_BUILD_ID ?? "dev" },
    { headers: { "Cache-Control": "no-store" } },
  );
}

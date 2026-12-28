import { NextRequest, NextResponse } from "next/server";
import { authorized } from "@/src/web/auth";
import { errorResponse } from "@/src/web/http";
import { getNarratorSample } from "@/src/web/narrators";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, context: Context) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return new Response(new Uint8Array(getNarratorSample((await context.params).id)), {
      headers: { "Content-Type": "audio/wav", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch (error) { return errorResponse(error, "Unable to read the voice sample."); }
}

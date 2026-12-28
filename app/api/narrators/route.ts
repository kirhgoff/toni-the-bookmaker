import { NextRequest, NextResponse } from "next/server";
import { authorized } from "@/src/web/auth";
import { errorResponse, readForm } from "@/src/web/http";
import { createNarrator, listNarrators } from "@/src/web/narrators";
import { MAX_NARRATOR_REQUEST_BYTES } from "@/src/web/options";

export const runtime = "nodejs";

export function GET(request: NextRequest) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try { return NextResponse.json({ narrators: listNarrators() }); }
  catch (error) { return errorResponse(error, "Unable to list narrators."); }
}

export async function POST(request: NextRequest) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const narrator = await createNarrator(await readForm(request, MAX_NARRATOR_REQUEST_BYTES));
    return NextResponse.json({ narrator }, { status: 201 });
  } catch (error) { return errorResponse(error, "Unable to save the narrator."); }
}

import { NextRequest, NextResponse } from "next/server";
import { authorized } from "@/src/web/auth";
import { errorResponse, readForm } from "@/src/web/http";
import { getNarrator, updateNarrator } from "@/src/web/narrators";
import { MAX_NARRATOR_REQUEST_BYTES } from "@/src/web/options";
import { removeNarrator } from "@/src/web/previews";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, context: Context) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try { return NextResponse.json({ narrator: getNarrator((await context.params).id) }); }
  catch (error) { return errorResponse(error, "Unable to read the narrator."); }
}

export async function PATCH(request: NextRequest, context: Context) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const { id } = await context.params;
    const narrator = await updateNarrator(id, await readForm(request, MAX_NARRATOR_REQUEST_BYTES));
    return NextResponse.json({ narrator });
  } catch (error) { return errorResponse(error, "Unable to save the narrator."); }
}

export async function DELETE(request: NextRequest, context: Context) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    removeNarrator((await context.params).id, request.headers.get("X-Narrator-Version"));
    return new NextResponse(null, { status: 204 });
  } catch (error) { return errorResponse(error, "Unable to delete the narrator."); }
}

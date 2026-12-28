import { NextRequest, NextResponse } from "next/server";
import { authorized } from "@/src/web/auth";
import { errorResponse, readForm } from "@/src/web/http";
import { createPreview } from "@/src/web/previews";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: Context) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const { id } = await context.params;
    const job = await createPreview(id, await readForm(request, 64 * 1024));
    return NextResponse.json({ job }, { status: 202 });
  } catch (error) { return errorResponse(error, "Unable to start the narrator preview."); }
}

import { type NextRequest, NextResponse } from "next/server";
import { RequestError } from "./errors.ts";

export async function readForm(request: NextRequest, maxBytes: number): Promise<FormData> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) {
    throw new RequestError("Upload exceeds the server request limit.", 413);
  }
  if (!request.headers.get("content-type")) return new FormData();
  try { return await request.formData(); }
  catch { throw new RequestError("Send the request as multipart form data."); }
}

export function errorResponse(error: unknown, fallback: string) {
  if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
  console.error(fallback, error);
  return NextResponse.json({ error: fallback }, { status: 500 });
}

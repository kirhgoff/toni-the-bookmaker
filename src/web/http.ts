import { type NextRequest, NextResponse } from "next/server";
import { RequestError } from "./errors.ts";

export async function readForm(request: NextRequest, maxBytes: number): Promise<FormData> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) {
    throw new RequestError("Upload exceeds the server request limit.", 413);
  }
  if (!request.headers.get("content-type")) return new FormData();
  // Content-Length is optional, so count the bytes that actually arrive too.
  let received = 0;
  const limited = request.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > maxBytes) controller.error(new Error("Request body is too large"));
      else controller.enqueue(chunk);
    },
  }));
  try { return await new Response(limited, { headers: { "content-type": request.headers.get("content-type")! } }).formData(); }
  catch {
    if (received > maxBytes) throw new RequestError("Upload exceeds the server request limit.", 413);
    throw new RequestError("Send the request as multipart form data.");
  }
}

export function errorResponse(error: unknown, fallback: string) {
  if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
  console.error(fallback, error);
  return NextResponse.json({ error: fallback }, { status: 500 });
}

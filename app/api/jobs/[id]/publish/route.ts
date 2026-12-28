import { NextRequest, NextResponse } from "next/server";
import { authorized } from "@/src/web/auth";
import { publication } from "@/src/web/publish";

export const runtime = "nodejs";

async function handle(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  if (!process.env.WEB_AUTH_TOKEN || !authorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await context.params;
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) {
    return NextResponse.json({ error: "Invalid job ID." }, { status: 400 });
  }
  let metadata;
  if (request.method === "POST") {
    try {
      if (request.headers.get("content-type")?.split(";")[0] !== "application/json") throw Error();
      const reader = request.body?.getReader();
      if (!reader) throw Error();
      const chunks = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 4096) {
          await reader.cancel();
          throw Error();
        }
        chunks.push(value);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      metadata = { title: body.title, author: body.author };
    } catch {
      return NextResponse.json({ error: "Send JSON metadata up to 4 KiB." }, { status: 400 });
    }
  }
  const result = await publication(id, metadata);
  return NextResponse.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
}

export { handle as GET, handle as POST };

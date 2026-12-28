import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { GET, POST } from "../../app/api/jobs/[id]/publish/route";

test("publish through authenticated routes in isolated storage", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "publish-")));
  const shelf = join(root, "shelf");
  const data = join(root, "data");
  const library = join(root, "library");
  const settings = { AUDIOBOOK_WEB_DATA: data, AUDIOBOOK_LIBRARY: library,
    AUDIOBOOKSHELF_DIR: shelf, WEB_AUTH_TOKEN: crypto.randomUUID() };
  const saved = Object.keys(settings).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, settings);
  try {
    const id = crypto.randomUUID();
    const outputName = "Book-" + id.slice(0, 8);
    const outputDir = join(library, outputName);
    const run = join(outputDir, "run");
    const source = join(run, outputName + ".m4b");
    const record = join(data, "jobs", id + ".json");
    mkdirSync(join(data, "jobs", id), { recursive: true });
    mkdirSync(run, { recursive: true });
    const save = (state: string, exitCode?: number) => writeFileSync(record, JSON.stringify({
      id, title: "Book.pdf", outputName, outputDir, format: "m4b", state, exitCode,
    }));
    const book = { title: "One", author: "Alice" };
    function request(body?: object, auth = true) {
      const req = new NextRequest("http://localhost/api", {
        method: body ? "POST" : "GET", body: JSON.stringify(body),
        headers: { "Content-Type": "application/json", Authorization: auth ? "Bearer " + settings.WEB_AUTH_TOKEN : "" },
      });
      return (body ? POST : GET)(req, { params: Promise.resolve({ id }) });
    }
    expect((await request(book, false)).status).toBe(401);
    expect((await request(undefined, false)).status).toBe(401);
    delete process.env.WEB_AUTH_TOKEN;
    expect((await request(book)).status).toBe(401);
    process.env.WEB_AUTH_TOKEN = settings.WEB_AUTH_TOKEN;
    save("running");
    writeFileSync(source, "audio");
    writeFileSync(join(run, "render.log"), "secret");
    expect((await request(book)).status).toBe(409);
    mkdirSync(shelf);
    // Restart recovery can infer success from a file left during verification.
    save("succeeded");
    expect((await request(book)).status).toBe(409);
    save("succeeded", 1);
    expect((await request(book)).status).toBe(409);
    expect(readdirSync(shelf)).toEqual([]);
    rmSync(shelf, { recursive: true });
    save("succeeded", 0);
    expect(await (await request()).json()).toMatchObject({ available: false });
    expect((await request(book)).status).toBe(503);
    mkdirSync(shelf);
    for (const path of [library, "/" + library, "/" + data, "/" + run, "/" + root]) {
      const before = readdirSync(path);
      process.env.AUDIOBOOKSHELF_DIR = path;
      expect((await request(book)).status).toBe(503);
      expect(await (await request()).json()).toEqual({ available: false, published: false });
      expect(readdirSync(path)).toEqual(before);
    }
    process.env.AUDIOBOOKSHELF_DIR = shelf;
    expect((await request({ title: "../escape" })).status).toBe(400);
    symlinkSync(root, join(shelf, "Alice"));
    expect((await request(book)).status).toBe(409);
    rmSync(join(shelf, "Alice"));
    rmSync(source);
    symlinkSync(record, source);
    expect((await request(book)).status).toBe(409);
    rmSync(source);
    writeFileSync(source, "audio");
    const dest = join(shelf, "Alice", "One");
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, "One.m4b"), "existing");
    expect((await request(book)).status).toBe(409);
    expect(readFileSync(join(dest, "One.m4b"), "utf8")).toBe("existing");
    rmSync(dest, { recursive: true });
    expect(await (await request()).json()).toEqual({ available: true, published: false });
    const results = await Promise.all([request(book), request(book), request(book)]);
    expect(results.map(r => r.status)).toEqual([200, 200, 200]);
    expect(await (await request()).json()).toEqual({ available: true, published: true });
    expect((await request({ title: "Other" })).status).toBe(409);
    expect(readdirSync(dest)).toEqual(["One.m4b"]);
    expect(readFileSync(join(dest, "One.m4b"), "utf8")).toBe("audio");
    expect(readFileSync(source, "utf8")).toBe("audio");
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true });
  }
});

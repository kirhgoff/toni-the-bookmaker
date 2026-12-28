import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NextRequest } from "next/server";
import { GET as configRoute } from "../../app/api/config/route.ts";
import { GET as downloadRoute } from "../../app/api/jobs/[id]/download/route.ts";
import { GET as jobRoute } from "../../app/api/jobs/[id]/route.ts";
import { GET as jobsRoute, POST as submitRoute } from "../../app/api/jobs/route.ts";
import { POST as previewRoute } from "../../app/api/narrators/[id]/preview/route.ts";
import { DELETE as deleteRoute, GET as getRoute, PATCH as patchRoute } from "../../app/api/narrators/[id]/route.ts";
import { GET as sampleRoute } from "../../app/api/narrators/[id]/sample/route.ts";
import { GET as listRoute, POST as createRoute } from "../../app/api/narrators/route.ts";

const TOKEN = "test-secret-token";
const ENV_KEYS = ["AUDIOBOOK_WEB_DATA", "AUDIOBOOK_LIBRARY", "TONI_HOSTS_FILE", "TONI_RECORD_SCRIPT", "WEB_AUTH_TOKEN", "WEB_DEFAULT_HOST", "TONI_OMNI_INSTRUCT", "CAPTURE"];
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
let root: string;

type Fields = Record<string, string | File>;
type Body = any;

function wav(seconds: number): Uint8Array<ArrayBuffer> {
  const samples = Math.round(24000 * seconds);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write("RIFF", 0); buffer.writeUInt32LE(36 + samples * 2, 4); buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(24000, 24); buffer.writeUInt32LE(48000, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36); buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) buffer.writeInt16LE(Math.round(8000 * Math.sin(i / 20)), 44 + i * 2);
  return new Uint8Array(buffer);
}
const voice = (name = "me.wav", seconds = 2) => new File([wav(seconds)], name);

function request(method = "GET", fields?: Fields, token = TOKEN) {
  const body = fields && new FormData();
  for (const [key, value] of Object.entries(fields ?? {})) body!.set(key, value);
  return new NextRequest("http://localhost/api", { method, headers: { authorization: `Bearer ${token}` }, ...(body ? { body } : {}) });
}
const context = (id: string) => ({ params: Promise.resolve({ id }) });
async function read(response: Response): Promise<{ status: number; body: Body }> {
  const text = await response.text();
  expect(text).not.toContain(root);
  expect(text).not.toContain(TOKEN);
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
const create = async (fields: Fields) => read(await createRoute(request("POST", fields)));
const patch = async (id: string, fields: Fields) => read(await patchRoute(request("PATCH", fields), context(id)));
const submit = async (fields: Fields) => read(await submitRoute(request("POST", { book: new File(["Chapter 1\nHello."], "book.txt"), ...fields })));
const preview = async (id: string, fields?: Fields) => read(await previewRoute(request("POST", fields), context(id)));
const remove = async (id: string) => read(await deleteRoute(request("DELETE"), context(id)));

async function finished(id: string) {
  for (let i = 0; i < 200; i++) {
    const { body } = await read(await jobRoute(request(), context(id)));
    if (body.job.state !== "running") return body.job;
    await Bun.sleep(20);
  }
  throw new Error("job did not finish");
}
/** What the fake driver was started with. */
function captured() {
  const [instruct, ...args] = readFileSync(join(root, "capture"), "utf8").trimEnd().split("\n");
  return { instruct, args, option: (name: string) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined };
}

const SAMPLE = { name: "Me", source: "sample", model: "qwen", language: "en" };
const DESIGNED = { name: "Granny", source: "description", model: "omni", language: "en", description: "Female,  elderly, British accent", voiceSeed: "7" };
const BUILT_IN = { name: "Alba", source: "builtin", model: "pocket", language: "en" };

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "toni-narrators-"));
  const driver = join(root, "driver.sh");
  writeFileSync(driver, `#!/bin/sh
printf '%s\\n' "$TONI_OMNI_INSTRUCT" "$@" > "$CAPTURE.tmp"
while [ $# -gt 0 ]; do case "$1" in
  --name) name=$2;; --output-dir) out=$2;; --format) format=$2;; --voice) voice=$2;; esac; shift; done
while [ -e "$CAPTURE.hold" ]; do sleep 0.02; done
mkdir -p "$out/$name/run"
if [ -n "$voice" ]; then cp "$voice" "$out/$name/run/$name.$format" || exit 1; else echo audio > "$out/$name/run/$name.$format"; fi
mv "$CAPTURE.tmp" "$CAPTURE"
`);
  chmodSync(driver, 0o755);
  writeFileSync(join(root, "hosts.json"), JSON.stringify({ "render-node": { ssh: "secret-user@node" } }));
});
beforeEach(() => {
  rmSync(join(root, "data"), { recursive: true, force: true });
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, {
    AUDIOBOOK_WEB_DATA: join(root, "data"), TONI_HOSTS_FILE: join(root, "hosts.json"),
    TONI_RECORD_SCRIPT: join(root, "driver.sh"), WEB_AUTH_TOKEN: TOKEN, CAPTURE: join(root, "capture"),
  });
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe("narrator authorization", () => {
  test("every endpoint refuses a wrong token", async () => {
    const { body } = await create(BUILT_IN);
    const at = context(body.narrator.id);
    const bad = (method: string) => request(method, undefined, "wrong");
    const responses = [
      await listRoute(bad("GET")), await createRoute(bad("POST")), await getRoute(bad("GET"), at), await patchRoute(bad("PATCH"), at),
      await deleteRoute(bad("DELETE"), at), await previewRoute(bad("POST"), at), await sampleRoute(bad("GET"), at),
    ];
    expect(responses.map((response) => response.status)).toEqual(Array(7).fill(401));
    expect((await getRoute(request(), at)).status).toBe(200);
  });
});

describe("narrator presets", () => {
  test("stores each source with its settings", async () => {
    const sample = await create({ ...SAMPLE, voice: voice(), format: "mp3", workers: "3" });
    expect(sample.status).toBe(201);
    expect(sample.body.narrator).toMatchObject({ source: "sample", sample: { seconds: 2 }, description: null, voiceSeed: null, defaults: { format: "mp3", workers: 3 } });
    expect((await create(DESIGNED)).body.narrator).toMatchObject({ description: "female, elderly, british accent", voiceSeed: 7, sample: null });
    expect((await create(BUILT_IN)).body.narrator).toMatchObject({ source: "builtin", defaults: { format: "m4b", workers: 1 } });
    const { body } = await read(await listRoute(request()));
    expect(body.narrators.map((item: Body) => item.name)).toEqual(["Alba", "Granny", "Me"]);
  });

  test("a stale deletion preserves the replacement sample until confirmed again", async () => {
    const { body: { narrator: first } } = await create({ ...SAMPLE, voice: voice() });
    const { body: { narrator: second } } = await patch(first.id, { name: "Updated", voice: voice("new.wav", 3) });
    const at = context(first.id);
    const confirmed = (version: string) => {
      const req = request("DELETE");
      req.headers.set("X-Narrator-Version", version);
      return deleteRoute(req, at);
    };
    const replacement = await (await sampleRoute(request(), at)).arrayBuffer();
    expect((await confirmed(first.updatedAt)).status).toBe(409);
    expect((await read(await getRoute(request(), at))).body.narrator).toEqual(second);
    const sample = await sampleRoute(request(), at);
    expect(sample.status).toBe(200);
    expect(await sample.arrayBuffer()).toEqual(replacement);
    expect((await confirmed(second.updatedAt)).status).toBe(204);
  });

  test("keeps samples private and playable", async () => {
    const { body } = await create({ ...SAMPLE, voice: voice() });
    const response = await sampleRoute(request(), context(body.narrator.id));
    expect(response.headers.get("content-type")).toBe("audio/wav");
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(90_000);
    const directory = join(root, "data/narrators", body.narrator.id);
    expect(statSync(directory).mode & 0o077).toBe(0);
    expect(statSync(join(directory, "narrator.json")).mode & 0o077).toBe(0);
    const builtIn = await create(BUILT_IN);
    expect((await sampleRoute(request(), context(builtIn.body.narrator.id))).status).toBe(404);
  });

  test("accepts every documented container", async () => {
    writeFileSync(join(root, "in.wav"), wav(2));
    for (const extension of ["mp3", "m4a", "flac", "ogg"]) {
      const path = join(root, `in.${extension}`);
      expect(Bun.spawnSync(["ffmpeg", "-v", "error", "-y", "-i", join(root, "in.wav"), ...(extension === "ogg" ? ["-c:a", "flac"] : []), path]).exitCode).toBe(0);
      const result = await create({ ...SAMPLE, voice: new File([readFileSync(path)], `me.${extension}`) });
      expect([extension, result.status]).toEqual([extension, 201]);
    }
  });

  test("saves the base language for models that match exact codes", async () => {
    const saved: [string, string, string][] = [["qwen", "pt-BR", "pt"], ["qwen", "zh-CN", "zh"], ["espeech", "ru-RU", "ru"], ["espeech", "RU", "ru"], ["omni", "pt-BR", "pt-BR"]];
    for (const [model, language, expected] of saved) {
      const { body } = await create({ ...SAMPLE, model, language, voice: voice() });
      expect([model, language, body.narrator.language]).toEqual([model, language, expected]);
    }
    const { body } = await create({ ...SAMPLE, language: "pt-BR", voice: voice() });
    await finished((await submit({ narratorId: body.narrator.id })).body.job.id);
    expect(captured().option("--language")).toBe("pt");
  });

  test("survives a server restart", async () => {
    const { body } = await create({ ...SAMPLE, voice: voice() });
    const script = `import { listNarrators, snapshotNarrator } from ${JSON.stringify(resolve(import.meta.dir, "narrators.ts"))};
      const [narrator] = listNarrators(); console.log(JSON.stringify([narrator, snapshotNarrator(narrator.id).sample.length]));`;
    const fresh = Bun.spawnSync(["bun", "-e", script], { env: process.env as Record<string, string> });
    const [narrator, bytes] = JSON.parse(fresh.stdout.toString());
    expect(narrator).toEqual(body.narrator);
    expect(bytes).toBeGreaterThan(90_000);
  });

  test("clears uploads abandoned by a stopped server, but not live ones", async () => {
    const directory = join(root, "data/narrators");
    for (const name of [".upload-stale", ".upload-live"]) mkdirSync(join(directory, name), { recursive: true });
    const hourAgo = new Date(Date.now() - 3_600_000);
    utimesSync(join(directory, ".upload-stale"), hourAgo, hourAgo);
    await create(BUILT_IN);
    expect(readdirSync(directory).filter((name) => name.startsWith("."))).toEqual([".upload-live"]);
  });

  test("updates only the given fields, and drops the old source's data", async () => {
    const { body: { narrator } } = await create({ ...SAMPLE, model: "omni", voice: voice() });
    const renamed = await patch(narrator.id, { name: "Renamed" });
    expect(renamed.body.narrator).toMatchObject({ name: "Renamed", sample: { seconds: 2 }, createdAt: narrator.createdAt });
    expect((await patch(narrator.id, { voice: voice("new.wav", 3) })).body.narrator.sample.seconds).toBe(3);
    const files = () => readdirSync(join(root, "data/narrators", narrator.id));
    expect(files()).toHaveLength(2);
    expect((await patch(narrator.id, { source: "description" })).status).toBe(400);
    const designed = await patch(narrator.id, { source: "description", description: "male" });
    expect(designed.body.narrator).toMatchObject({ source: "description", sample: null, voiceSeed: 0 });
    expect(files()).toEqual(["narrator.json"]);
    expect((await patch(narrator.id, { source: "sample" })).body.error).toContain("Upload a voice sample");
    expect((await patch(narrator.id, { language: "fr" })).body.narrator.voiceSeed).toBeNull();
  });
});

describe("narrator validation", () => {
  const rejected: [string, Fields, string][] = [
    ["blank name", { ...BUILT_IN, name: " " }, "narrator name"],
    ["unknown source", { ...BUILT_IN, source: "path" }, "narrator source"],
    ["unknown model", { ...BUILT_IN, model: "nope" }, "supported model"],
    ["language as a path", { ...DESIGNED, language: "../etc" }, "language code"],
    ["bad format", { ...BUILT_IN, format: "exe" }, "M4B or MP3"],
    ["too many workers", { ...BUILT_IN, workers: "9" }, "between 1 and 4"],
    ["missing sample", SAMPLE, "Upload a voice sample"],
    ["sample with description", { ...SAMPLE, model: "omni", voice: voice(), description: "male" }, "only with the description source"],
    ["description with sample", { ...DESIGNED, voice: voice() }, "only with the sample source"],
    ["built-in with sample", { ...BUILT_IN, voice: voice() }, "only with the sample source"],
    ["built-in with seed", { ...BUILT_IN, voiceSeed: "0" }, "only with the description source"],
    ["built-in on a cloning model", { ...BUILT_IN, model: "qwen" }, "requires an uploaded voice"],
    ["built-in on omni", { ...BUILT_IN, model: "omni" }, "no built-in voice"],
    ["description off omni", { ...DESIGNED, model: "pocket" }, "only by OmniVoice"],
    ["free-text description", { ...DESIGNED, description: "warm and measured" }, "Unsupported voice tag"],
    ["contradicting tags", { ...DESIGNED, description: "male, female" }, "at most one voice tag"],
    ["empty description", { ...DESIGNED, description: "" }, "at least one voice tag"],
    ["bad seed", { ...DESIGNED, voiceSeed: "-1" }, "whole number"],
    ["seed without support", { ...DESIGNED, language: "fr" }, "supported only for these languages"],
    ["language the model lacks", { ...BUILT_IN, language: "ru" }, "supports only these languages: en"],
    ["wrong extension", { ...SAMPLE, voice: voice("me.exe") }, "must be WAV"],
    ["not audio", { ...SAMPLE, voice: new File(["#!/bin/sh"], "me.wav") }, "not readable audio"],
    ["a playlist naming a server file", { ...SAMPLE, voice: new File(["#EXTM3U\n#EXTINF:1,\n/etc/passwd\n"], "me.mp3") }, "not readable audio"],
    ["too short", { ...SAMPLE, voice: voice("me.wav", 0.3) }, "Voice samples must be between"],
    ["too long", { ...SAMPLE, voice: voice("me.wav", 601) }, "Voice samples must be between"],
  ];
  test.each(rejected)("rejects %s", async (_name, fields, message) => {
    const { status, body } = await create(fields);
    expect(status).toBe(400);
    expect(body.error).toContain(message);
    expect((await read(await listRoute(request()))).body.narrators).toEqual([]);
    const directory = join(root, "data/narrators");
    expect(existsSync(directory) ? readdirSync(directory) : []).toEqual([]);
  });

  test("rejects oversized uploads", async () => {
    const declared = new NextRequest("http://localhost/api", { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-length": String(200 * 1024 * 1024) } });
    expect((await createRoute(declared)).status).toBe(413);
    const undeclared = await create({ ...SAMPLE, voice: new File([new Uint8Array(100 * 1024 * 1024 + 1)], "me.wav") });
    expect(undeclared.body.error).toContain("smaller than 100 MB");
  });

  test("stops reading an oversized body that declares no length", async () => {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 16 * 1024;
        if (sent > 10 * 1024 * 1024) controller.close();
        else controller.enqueue(new Uint8Array(16 * 1024));
      },
    });
    const chunked = new NextRequest("http://localhost/api", {
      method: "POST", body, duplex: "half", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "multipart/form-data; boundary=x" },
    });
    const { body: { narrator } } = await create(BUILT_IN);
    expect((await previewRoute(chunked, context(narrator.id))).status).toBe(413);
    expect(sent).toBeLessThan(1024 * 1024);
  });

  test("treats IDs as opaque and upload names as untrusted", async () => {
    mkdirSync(join(root, "data/narrators"), { recursive: true });
    for (const id of ["..", "../jobs", "../../hosts.json", "0".repeat(36)]) {
      expect((await getRoute(request(), context(id))).status).toBe(404);
      expect((await patch(id, { name: "x" })).status).toBe(404);
      expect((await remove(id)).status).toBe(404);
      expect((await preview(id)).status).toBe(404);
      expect((await submit({ narratorId: id })).status).toBe(404);
    }
    const { body } = await create({ ...SAMPLE, voice: voice("../../../escape.wav") });
    expect(readdirSync(join(root, "data/narrators", body.narrator.id)).sort()).toEqual(["narrator.json", expect.stringMatching(/^sample-[0-9a-f-]{36}\.wav$/)]);
  });
});

describe("rendering with a narrator", () => {
  test("reuses a sample across books with the preset's defaults", async () => {
    const { body: { narrator } } = await create({ ...SAMPLE, voice: voice(), format: "mp3", workers: "2" });
    for (let book = 0; book < 2; book++) {
      const { status, body } = await submit({ narratorId: narrator.id });
      expect(status).toBe(202);
      expect(body.job).toMatchObject({ narrator: { id: narrator.id, name: "Me" }, model: "qwen", format: "mp3", host: "render-node", voice: "Me" });
      expect((await finished(body.job.id)).state).toBe("succeeded");
      expect(captured().option("--voice")).toEndWith(`${body.job.id}/voice.wav`);
      expect(captured().option("--workers")).toBe("2");
    }
    expect((await submit({ narratorId: narrator.id, narratorVersion: "stale" })).status).toBe(409);
    const { body } = await submit({ narratorId: narrator.id, narratorVersion: narrator.updatedAt, format: "m4b", workers: "1", host: "render-node", model: "qwen", language: "en" });
    expect(body.job.format).toBe("m4b");
    await finished(body.job.id);
  });

  test("gives the driver the description and seed it designs from", async () => {
    const { body: { narrator } } = await create(DESIGNED);
    await finished((await submit({ narratorId: narrator.id })).body.job.id);
    expect(captured().instruct).toBe("female, elderly, british accent");
    expect(captured().option("--voice-instruction")).toBe("female, elderly, british accent");
    expect(captured().option("--voice-seed")).toBe("7");
    expect(captured().option("--voice")).toBeUndefined();
  });

  test("deleting or editing a narrator does not affect a running job", async () => {
    const { body: { narrator } } = await create({ ...SAMPLE, voice: voice(), format: "mp3" });
    const hold = join(root, "capture.hold");
    writeFileSync(hold, "");
    try {
      const { body: { job } } = await submit({ narratorId: narrator.id });
      expect((await patch(narrator.id, { name: "Changed", voice: voice("other.wav", 4) })).status).toBe(200);
      expect((await remove(narrator.id)).status).toBe(204);
      rmSync(hold);
      expect(await finished(job.id)).toMatchObject({ state: "succeeded", narrator: { name: "Me" } });
      const audio = await (await downloadRoute(request(), context(job.id))).arrayBuffer();
      expect(Math.round(audio.byteLength / 48_000)).toBe(2);
    } finally { rmSync(hold, { force: true }); }
    expect((await getRoute(request(), context(narrator.id))).status).toBe(404);
    expect(readdirSync(join(root, "data/narrators"))).toEqual([]);
    expect((await submit({ narratorId: narrator.id })).status).toBe(404);
  });

  test("rejects conflicting job fields", async () => {
    const { body: { narrator } } = await create(DESIGNED);
    for (const fields of [{ voice: voice() }, { voiceInstruction: "male" }, { model: "pocket" }, { language: "ru" }, { host: "elsewhere" }] as Fields[]) {
      expect((await submit({ narratorId: narrator.id, ...fields })).status).toBe(400);
    }
  });
});

describe("narrator previews", () => {
  test("renders a short passage outside the book list and keeps only the newest", async () => {
    const { body: { narrator } } = await create(BUILT_IN);
    const first = await preview(narrator.id);
    expect(first.status).toBe(202);
    expect((await finished(first.body.job.id)).downloadable).toBe(true);
    const audio = await downloadRoute(request(), context(first.body.job.id));
    expect(audio.headers.get("content-type")).toBe("audio/mpeg");
    expect(await audio.text()).toBe("audio\n");
    expect((await read(await jobsRoute(request()))).body.jobs).toEqual([]);

    const second = await preview(narrator.id, { text: "Hello there.", host: "render-node" });
    expect(second.body.job.preview).toBe("Hello there.");
    await finished(second.body.job.id);
    expect((await jobRoute(request(), context(first.body.job.id))).status).toBe(404);
    expect(readdirSync(join(root, "data/previews"))).toHaveLength(1);
    await remove(narrator.id);
    expect(readdirSync(join(root, "data/previews"))).toEqual([]);
    expect(readdirSync(join(root, "data/jobs"))).toEqual([]);
  });

  test("needs text for languages without a stock passage", async () => {
    const { body: { narrator } } = await create({ ...DESIGNED, language: "fr", voiceSeed: "" });
    expect((await preview(narrator.id)).body.error).toContain("Enter preview text");
    expect((await preview(narrator.id, { text: "x".repeat(501) })).body.error).toContain("500 characters");
  });
});

describe("clients that predate narrators", () => {
  const OLD = { model: "omni", host: "render-node", language: "en", format: "m4b", workers: "1" };
  test("still submit inline settings", async () => {
    const plain = await submit({ ...OLD, voiceInstruction: "Warm and unhurried." });
    expect(plain.status).toBe(202);
    expect(plain.body.job).toMatchObject({ voice: "Model default", narrator: null });
    await finished(plain.body.job.id);
    expect(captured().instruct).toBe("");
    expect(captured().option("--voice-instruction")).toBe("Warm and unhurried.");
    expect(captured().option("--voice-seed")).toBeUndefined();

    const cloned = await submit({ ...OLD, voice: voice("mine.wav") });
    expect(cloned.body.job.voice).toBe("mine.wav");
    await finished(cloned.body.job.id);
    expect(captured().option("--voice")).toEndWith("voice.wav");
    expect((await read(await jobsRoute(request()))).body.jobs).toHaveLength(2);
    expect((await submit({ ...OLD, host: "" })).body.error).toContain("configured remote");
  });
  test("still read jobs saved before this version, and the same config fields", async () => {
    const id = crypto.randomUUID();
    mkdirSync(join(root, "data/jobs"), { recursive: true });
    writeFileSync(join(root, "data/jobs", `${id}.json`), JSON.stringify({
      id, title: "old.txt", state: "failed", createdAt: "2026-01-01T00:00:00.000Z", model: "pocket", voice: "Model default",
      format: "m4b", host: "render-node", outputDir: join(root, "data/library/old"), outputName: "old",
    }));
    expect((await read(await jobsRoute(request()))).body.jobs).toMatchObject([{ id, narrator: null }]);
    const { body } = await read(await configRoute(request()));
    expect(body).toMatchObject({ hosts: ["render-node"], defaultHost: "render-node", maxUploadMb: 100, samplePreview: expect.any(String) });
    expect(JSON.stringify(body)).not.toContain("secret-user");
    expect(body.narratorOptions.voiceTags.gender).toEqual(["male", "female"]);
  });
});

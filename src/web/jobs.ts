import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, relative } from "node:path";
import { randomUUID } from "node:crypto";
import { RequestError } from "./errors.ts";
import { narratorOptions, snapshotNarrator } from "./narrators.ts";
import { MODELS, validateOptions, validateVoiceInstruction, voiceUpload } from "./options.ts";
import { run } from "./process.ts";
import { dataPath, ensurePrivateDir, isOpaqueId, jobsRoot, libraryRoot, previewsRoot, webDataRoot, writeJsonAtomic } from "./storage.ts";

const configuredUploadMb = Number(process.env.WEB_MAX_UPLOAD_MB ?? 100);
const MAX_UPLOAD = (Number.isFinite(configuredUploadMb) && configuredUploadMb >= 1 && configuredUploadMb <= 500 ? configuredUploadMb : 100) * 1024 * 1024;
const POCKET_SAMPLE = "https://huggingface.co/kyutai/tts-voices/resolve/main/alba-mackenna/casual.wav";

type Job = {
  id: string;
  title: string;
  state: "queued" | "running" | "succeeded" | "failed";
  createdAt: string;
  model: string;
  voice: string;
  voiceInstruction?: string;
  voiceSeed?: number;
  narrator?: { id: string; name: string };
  kind?: "preview";
  format: string;
  host: string;
  outputDir: string;
  outputName: string;
  error?: string;
  exitCode?: number;
  pid?: number;
};

function ensureDirs() {
  for (const directory of [webDataRoot(), jobsRoot(), libraryRoot(), previewsRoot()]) ensurePrivateDir(directory);
}

function jobPath(id: string) {
  if (!isOpaqueId(id)) throw new Error("Invalid job id");
  return dataPath(jobsRoot(), `${id}.json`);
}

function persist(job: Job) {
  writeJsonAtomic(jobPath(job.id), job);
}

function outputRoot(job: Pick<Job, "kind">) {
  return job.kind === "preview" ? previewsRoot() : libraryRoot();
}

function loadJob(id: string): Job | null {
  ensureDirs();
  try { return JSON.parse(readFileSync(jobPath(id), "utf8")) as Job; }
  catch { return null; }
}

function hosts(): Record<string, { ssh?: string }> {
  const path = dataPath(process.env.TONI_HOSTS_FILE ?? "hosts.local.json");
  try { return JSON.parse(readFileSync(path, "utf8")) as Record<string, { ssh?: string }>; }
  catch { return {}; }
}

function readLog(id: string): string {
  try {
    return readFileSync(dataPath(jobsRoot(), id, "render.log"), "utf8")
      .replaceAll(dataPath("."), ".")
      .replaceAll(webDataRoot(), "[job-data]")
      .replaceAll(libraryRoot(), "[library]")
      .slice(-8000);
  } catch { return ""; }
}

function outputPath(job: Job): string {
  try {
    const runs = readdirSync(job.outputDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse();
    for (const run of runs) {
      const candidate = dataPath(job.outputDir, run, `${job.outputName}.${job.format}`);
      if (existsSync(candidate)) return candidate;
    }
  } catch { /* No output folder yet. */ }
  return dataPath(job.outputDir, "missing-output");
}

function status(job: Job) {
  return {
    id: job.id, title: job.title, state: job.state, createdAt: job.createdAt,
    model: job.model, voice: job.voice, format: job.format, host: job.host,
    narrator: job.narrator ? { id: job.narrator.id, name: job.narrator.name } : null,
    error: job.error,
    log: job.state === "running" || job.state === "failed" ? readLog(job.id) : "",
    downloadable: job.state === "succeeded",
  };
}

export function isWithinRoot(root: string, target: string) {
  const relativePath = relative(root, target);
  return relativePath !== "" && relativePath !== ".." && !relativePath.startsWith(`..${process.platform === "win32" ? "\\\\" : "/"}`);
}

export function safeTitle(filename: string) {
  const stem = basename(filename, extname(filename)).normalize("NFKD").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 70);
  return stem || "audiobook";
}

export function getMaxRequestBytes() {
  return MAX_UPLOAD + 100 * 1024 * 1024 + 1024 * 1024;
}

function renderHosts() {
  const available = hosts();
  return Object.keys(available).filter((name) => available[name]?.ssh);
}

export function defaultHost() {
  const names = renderHosts();
  const preferred = process.env.WEB_DEFAULT_HOST;
  return preferred && names.includes(preferred) ? preferred : names[0] ?? "";
}

export function getConfig() {
  const hostNames = renderHosts();
  return {
    models: MODELS,
    hosts: hostNames,
    defaultHost: defaultHost(),
    maxUploadMb: Math.floor(MAX_UPLOAD / (1024 * 1024)),
    samplePreview: POCKET_SAMPLE,
    narratorOptions,
  };
}

/** Settle a job whose render process is gone, for example after a server restart. */
function reconcile(job: Job): Job {
  if (job.state !== "running" && job.state !== "queued") return job;
  let alive = false;
  if (job.pid) {
    try { process.kill(job.pid, 0); alive = true; } catch { alive = false; }
  }
  if (!alive) {
    job.state = existsSync(outputPath(job)) ? "succeeded" : "failed";
    if (job.state === "failed") job.error = "The render process stopped before completing.";
    persist(job);
  }
  return job;
}

function allJobs(): Job[] {
  ensureDirs();
  return readdirSync(jobsRoot()).filter((name) => name.endsWith(".json")).flatMap((name) => {
    try { return [reconcile(JSON.parse(readFileSync(dataPath(jobsRoot(), name), "utf8")) as Job)]; }
    catch { return []; }
  });
}

export function listJobs() {
  return allJobs().filter((job) => job.kind !== "preview").map(status).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getJob(id: string) {
  const job = loadJob(id);
  return job ? status(reconcile(job)) : null;
}

/** Drop finished previews, except the newest one of each narrator listed. */
export function prunePreviews(liveNarratorIds: string[]) {
  const seen = new Set<string>();
  const previews = allJobs().filter((job) => job.kind === "preview").sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const job of previews) {
    const narratorId = job.narrator?.id ?? "";
    const newest = !seen.has(narratorId);
    seen.add(narratorId);
    if (job.state === "running" || job.state === "queued" || (newest && liveNarratorIds.includes(narratorId))) continue;
    rmSync(jobPath(job.id), { force: true });
    rmSync(dataPath(jobsRoot(), job.id), { recursive: true, force: true });
    if (isWithinRoot(previewsRoot(), job.outputDir)) rmSync(job.outputDir, { recursive: true, force: true });
  }
}

// Route bundles may each load this module, so the lock lives on the process.
const submission = globalThis as typeof globalThis & { toniSubmissionInProgress?: boolean };

export async function createJob(form: FormData, kind?: "preview") {
  ensureDirs();
  if (submission.toniSubmissionInProgress || allJobs().some((job) => job.state === "running" || job.state === "queued")) {
    throw new RequestError("A render is already in progress. Wait for it to finish before starting another.");
  }
  submission.toniSubmissionInProgress = true;
  try { return await createJobInternal(form, kind); }
  finally { submission.toniSubmissionInProgress = false; }
}

async function createJobInternal(form: FormData, kind?: "preview") {
  const file = form.get("book");
  if (!(file instanceof File) || file.size === 0) throw new RequestError("Choose a TXT or PDF book file.");
  if (file.size > MAX_UPLOAD) throw new RequestError(`Book exceeds the upload limit (${Math.floor(MAX_UPLOAD / (1024 * 1024))} MB).`);
  const extension = extname(file.name).toLowerCase();
  if (![".txt", ".pdf"].includes(extension)) throw new RequestError("Only .txt and .pdf book files are supported.");
  const voiceFile = voiceUpload(form);
  const narratorId = String(form.get("narratorId") ?? "");
  const narrator = narratorId ? snapshotNarrator(narratorId, form.get("narratorVersion")) : undefined;
  if (narrator) {
    if (voiceFile || form.get("voiceInstruction")) throw new RequestError("Use either a saved narrator or a voice sample or description, not both.");
    for (const key of ["model", "language"] as const) {
      const value = form.get(key);
      if (value && String(value).trim() !== narrator[key]) throw new RequestError(`The ${key} is set by the saved narrator. Leave it out or edit the narrator.`);
    }
  }
  const model = narrator?.model ?? String(form.get("model") ?? "pocket");
  const format = String(form.get("format") ?? narrator?.format ?? "m4b");
  const host = String(form.get("host") ?? (narrator ? defaultHost() : ""));
  const workers = Number(form.get("workers") ?? narrator?.workers ?? 1);
  const language = narrator?.language ?? String(form.get("language") ?? "en").trim();
  const voiceInstruction = narrator ? narrator.description ?? "" : String(form.get("voiceInstruction") ?? "").trim();
  validateVoiceInstruction(model, voiceInstruction);
  validateOptions({ model, format, host, workers, language, hasVoice: voiceFile !== undefined || narrator?.sample !== undefined }, renderHosts());

  const id = randomUUID();
  const title = safeTitle(file.name);
  const outputName = `${title}-${id.slice(0, 8)}`;
  const storageDir = dataPath(jobsRoot(), id);
  const outputBase = outputRoot({ kind });
  const outputDir = dataPath(outputBase, outputName);
  mkdirSync(storageDir, { recursive: true, mode: 0o700 });
  mkdirSync(outputDir, { recursive: true, mode: 0o700 });
  let text: string;
  try {
    if (extension === ".txt") {
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); }
      catch { throw new RequestError("The text file is not valid UTF-8. Convert it to UTF-8 and try again."); }
      if (!text.trim()) throw new RequestError("The text file is empty.");
      writeFileSync(dataPath(storageDir, "source.txt"), text, { mode: 0o600 });
    } else {
      const pdfPath = dataPath(storageDir, "upload.pdf");
      const textPath = dataPath(storageDir, "source.txt");
      writeFileSync(pdfPath, Buffer.from(await file.arrayBuffer()), { mode: 0o600 });
      const extracted = await run("pdftotext", ["-layout", "-enc", "UTF-8", pdfPath, textPath]);
      if (extracted.code !== 0) throw new RequestError("Could not extract this PDF. Make sure it is a valid, text-based PDF; scanned books need OCR first.");
      text = readFileSync(textPath, "utf8");
      if (!text.trim()) throw new RequestError("No selectable text was found. This PDF may be scanned; run OCR before uploading.");
    }
    if (narrator?.sample) {
      writeFileSync(dataPath(storageDir, "voice.wav"), narrator.sample, { mode: 0o600 });
    } else if (voiceFile) {
      const voiceExt = extname(voiceFile.name).toLowerCase();
      writeFileSync(dataPath(storageDir, `voice${voiceExt}`), Buffer.from(await voiceFile.arrayBuffer()), { mode: 0o600 });
    }
  } catch (error) {
    rmSync(storageDir, { recursive: true, force: true });
    rmSync(outputDir, { recursive: true, force: true });
    throw error;
  }
  const job: Job = {
    id, title: file.name, state: "running", createdAt: new Date().toISOString(), model,
    voice: narrator?.name ?? voiceFile?.name ?? "Model default",
    format, host, outputDir, outputName,
    ...(voiceInstruction ? { voiceInstruction } : {}),
    ...(narrator ? { narrator: { id: narrator.id, name: narrator.name } } : {}),
    ...(narrator?.voiceSeed !== undefined ? { voiceSeed: narrator.voiceSeed } : {}),
    ...(kind ? { kind } : {}),
  };
  persist(job);
  const logPath = dataPath(storageDir, "render.log");
  const fd = openSync(logPath, "a", 0o600);
  const runner = dataPath(process.env.TONI_RECORD_SCRIPT ?? "scripts/record_audiobook.sh");
  const args = ["--input", dataPath(storageDir, "source.txt"), "--name", outputName,
    "--output-dir", outputBase, "--model", model, "--host", host, "--format", format,
    "--workers", String(workers), "--language", language];
  if (voiceInstruction) args.push("--voice-instruction", voiceInstruction);
  if (job.voiceSeed !== undefined) args.push("--voice-seed", String(job.voiceSeed));
  const voicePath = readdirSync(storageDir).find((name) => name.startsWith("voice."));
  if (voicePath) args.push("--voice", dataPath(storageDir, voicePath));
  const child = spawn(runner, args, {
    cwd: dataPath("."), env: { ...process.env, AUDIOBOOK_LIBRARY: libraryRoot(), TONI_LANGUAGE: language,
      // The driver designs en/ru voices from this variable; it applies --voice-instruction only to other languages.
      ...(narrator?.description ? { TONI_OMNI_INSTRUCT: narrator.description } : {}),
    },
    detached: true, stdio: ["ignore", fd, fd],
  });
  closeSync(fd);
  child.unref();
  if (child.pid) { job.pid = child.pid; persist(job); }
  child.once("error", (error) => {
    job.state = "failed"; job.error = "Could not start the render process. Check the server configuration."; persist(job);
  });
  child.once("close", (code) => {
    job.exitCode = code ?? 1;
    job.state = code === 0 ? "succeeded" : "failed";
    if (code !== 0) job.error = `Render exited with status ${code ?? "unknown"}. Check the log for details.`;
    persist(job);
  });
  return { ...status(job), preview: text.slice(0, 600) };
}

export function getDownload(id: string) {
  const job = loadJob(id);
  if (!job || job.state !== "succeeded") return null;
  const path = outputPath(job);
  if (!isWithinRoot(outputRoot(job), path) || !existsSync(path)) return null;
  return { path, filename: `${safeTitle(job.title)}.${job.format}` };
}

import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname } from "node:path";
import { RequestError } from "./errors.ts";
import { validateRenderSettings, validateVoiceInstruction, voiceUpload } from "./options.ts";
import { run } from "./process.ts";
import { dataPath, ensurePrivateDir, isOpaqueId, narratorsRoot, writeJsonAtomic } from "./storage.ts";

const MAX_NARRATORS = 100;
const MAX_NAME_CHARS = 80;
const MIN_SAMPLE_SECONDS = 1;
const MAX_SAMPLE_SECONDS = 600;
const SAMPLE_BYTES_PER_SECOND = 24_000 * 2;
const STALE_UPLOAD_MS = 10 * 60 * 1000;
const MAX_SEED = 2 ** 32 - 1;

const BUILT_IN_MODELS = ["pocket", "kani"];
/** Models missing here accept any language. */
const MODEL_LANGUAGES: Record<string, string[]> = {
  pocket: ["en"],
  kani: ["en"],
  espeech: ["ru"],
  qwen: ["zh", "en", "ja", "ko", "de", "fr", "ru", "pt", "es", "it"],
};
/** The driver designs one seeded reference voice only for these languages. */
const SEED_LANGUAGES = ["en", "ru"];
/** OmniVoice rejects any other wording, and more than one tag from the same group. */
const VOICE_TAGS = {
  gender: ["male", "female"],
  age: ["child", "teenager", "young adult", "middle-aged", "elderly"],
  pitch: ["very low pitch", "low pitch", "moderate pitch", "high pitch", "very high pitch"],
  style: ["whisper"],
  accent: [
    "american accent", "british accent", "australian accent", "chinese accent", "canadian accent",
    "indian accent", "korean accent", "portuguese accent", "russian accent", "japanese accent",
  ],
};

export const narratorOptions = {
  builtInModels: BUILT_IN_MODELS,
  modelLanguages: MODEL_LANGUAGES,
  seedLanguages: SEED_LANGUAGES,
  voiceTags: VOICE_TAGS,
};

type Settings = {
  name: string;
  source: "sample" | "description" | "builtin";
  model: string;
  language: string;
  description?: string;
  voiceSeed?: number;
  format: string;
  workers: number;
};
type Narrator = Settings & {
  id: string;
  createdAt: string;
  updatedAt: string;
  sample?: { file: string; seconds: number };
};
export type NarratorSnapshot = Settings & { id: string; sample?: Buffer };

const baseLanguage = (language: string) => language.toLowerCase().split("-")[0]!;

function narratorDir(id: string) {
  if (!isOpaqueId(id)) throw new RequestError("Narrator not found.", 404);
  return dataPath(narratorsRoot(), id);
}

function load(id: string): Narrator {
  const path = dataPath(narratorDir(id), "narrator.json");
  let text: string;
  try { text = readFileSync(path, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new RequestError("Narrator not found.", 404);
    throw error;
  }
  return JSON.parse(text) as Narrator;
}

function publicView(narrator: Narrator) {
  return {
    id: narrator.id, name: narrator.name, source: narrator.source,
    model: narrator.model, language: narrator.language,
    description: narrator.description ?? null,
    voiceSeed: narrator.voiceSeed ?? null,
    sample: narrator.sample ? { seconds: narrator.sample.seconds } : null,
    defaults: { format: narrator.format, workers: narrator.workers },
    createdAt: narrator.createdAt, updatedAt: narrator.updatedAt,
  };
}

function normalizeDescription(description: string) {
  const tags = description.split(",").map((tag) => tag.trim().toLowerCase()).filter(Boolean);
  if (tags.length === 0) throw new RequestError("Describe the narrator with at least one voice tag.");
  const groups = tags.map((tag) => {
    const group = Object.entries(VOICE_TAGS).find(([, values]) => values.includes(tag))?.[0];
    if (!group) throw new RequestError(`Unsupported voice tag "${tag.slice(0, 40)}". Use comma-separated tags such as: female, elderly, british accent.`);
    return group;
  });
  if (new Set(groups).size !== groups.length) throw new RequestError("Use at most one voice tag each for gender, age, pitch, style and accent.");
  return tags.join(", ");
}

function checkVersion(existing: Narrator, version: FormDataEntryValue | null) {
  if (version !== null && version !== existing.updatedAt) {
    throw new RequestError("This narrator changed. Reload and select the narrator again.", 409);
  }
}

/** Merge the form over an existing narrator (if any) and validate the result as a whole. */
function readSettings(form: FormData, hasUpload: boolean, existing?: Narrator): Settings {
  if (existing) checkVersion(existing, form.get("narratorVersion"));
  const field = (key: string) => {
    const value = form.get(key);
    return typeof value === "string" ? value.trim() : undefined;
  };
  const name = field("name") ?? existing?.name ?? "";
  if (!name || name.length > MAX_NAME_CHARS || /\p{Cc}/u.test(name)) throw new RequestError(`Enter a narrator name of 1 to ${MAX_NAME_CHARS} characters.`);

  const source = field("source") ?? existing?.source;
  if (source !== "sample" && source !== "description" && source !== "builtin") {
    throw new RequestError("Choose a narrator source: sample, description or builtin.");
  }
  const kept = existing?.source === source ? existing : undefined;
  if (source !== "sample" && hasUpload) throw new RequestError("A voice sample can be used only with the sample source.");
  if (source !== "description" && (field("description") || field("voiceSeed"))) {
    throw new RequestError("A description or voice seed can be used only with the description source.");
  }
  if (source === "sample" && !hasUpload && !kept) throw new RequestError("Upload a voice sample for this narrator.");

  const model = field("model") ?? existing?.model ?? "";
  const language = field("language") ?? existing?.language ?? "en";
  const format = field("format") ?? existing?.format ?? "m4b";
  const workers = Number(field("workers") ?? existing?.workers ?? 1);
  validateRenderSettings({ model, format, workers, language, hasVoice: source === "sample" });
  const languages = MODEL_LANGUAGES[model];
  if (languages && !languages.includes(baseLanguage(language))) {
    throw new RequestError(`${model} supports only these languages: ${languages.join(", ")}.`);
  }
  // These engines match exact base codes and would quietly misread a regional one such as pt-BR.
  const settings: Settings = { name, source, model, language: languages ? baseLanguage(language) : language, format, workers };
  if (source === "builtin" && !BUILT_IN_MODELS.includes(model)) {
    throw new RequestError(`${model} has no built-in voice. Use a voice sample${model === "omni" ? " or a description" : ""}.`);
  }
  if (source === "description") {
    const description = field("description") ?? kept?.description ?? "";
    validateVoiceInstruction(model, description);
    settings.description = normalizeDescription(description);
    const seed = field("voiceSeed") || undefined;
    if (SEED_LANGUAGES.includes(baseLanguage(language))) {
      if (seed !== undefined && (!/^\d{1,10}$/.test(seed) || Number(seed) > MAX_SEED)) {
        throw new RequestError(`Voice seed must be a whole number from 0 to ${MAX_SEED}.`);
      }
      settings.voiceSeed = seed !== undefined ? Number(seed) : kept?.voiceSeed ?? 0;
    } else if (seed !== undefined) {
      throw new RequestError(`Voice seeds are supported only for these languages: ${SEED_LANGUAGES.join(", ")}.`);
    }
  }
  return settings;
}

/** Decode an untrusted upload to a plain WAV; proves it is audio and drops its metadata. */
async function decodeSample(file: File, directory: string) {
  const input = dataPath(directory, `upload${extname(file.name).toLowerCase()}`);
  const output = dataPath(directory, "sample.wav");
  writeFileSync(input, Buffer.from(await file.arrayBuffer()), { mode: 0o600 });
  const { code } = await run("ffmpeg", [
    "-v", "error", "-nostdin", "-protocol_whitelist", "file", "-format_whitelist", "wav,mp3,mov,flac,ogg",
    "-i", input, "-map", "0:a:0", "-map_metadata", "-1", "-t", String(MAX_SAMPLE_SECONDS + 1),
    "-ar", "24000", "-ac", "1", "-c:a", "pcm_s16le", output,
  ], { timeoutMs: 60_000 });
  if (code !== 0) throw new RequestError("The voice sample is not readable audio. Upload a valid WAV, MP3, M4A, FLAC, or OGG file.");
  const seconds = Math.round(statSync(output).size / SAMPLE_BYTES_PER_SECOND * 10) / 10;
  if (seconds < MIN_SAMPLE_SECONDS || seconds > MAX_SAMPLE_SECONDS) {
    throw new RequestError(`Voice samples must be between ${MIN_SAMPLE_SECONDS} second and ${MAX_SAMPLE_SECONDS / 60} minutes long.`);
  }
  return { path: output, seconds };
}

async function save(form: FormData, id?: string) {
  const upload = voiceUpload(form);
  readSettings(form, upload !== undefined, id ? load(id) : undefined);
  ensurePrivateDir(narratorsRoot());
  removeStaleUploads();
  const staging = mkdtempSync(dataPath(narratorsRoot(), ".upload-"));
  try {
    const decoded = upload ? await decodeSample(upload, staging) : undefined;
    // Decoding yields to other requests, so merge again over the current record; from here on everything is synchronous.
    const existing = id ? load(id) : undefined;
    const settings = readSettings(form, upload !== undefined, existing);
    if (!existing && narratorIds().length >= MAX_NARRATORS) throw new RequestError(`Delete a narrator first; at most ${MAX_NARRATORS} can be saved.`, 409);

    const now = new Date().toISOString();
    const narrator: Narrator = { ...settings, id: existing?.id ?? randomUUID(), createdAt: existing?.createdAt ?? now, updatedAt: now };
    const directory = narratorDir(narrator.id);
    ensurePrivateDir(directory);
    if (decoded) {
      narrator.sample = { file: `sample-${randomUUID()}.wav`, seconds: decoded.seconds };
      renameSync(decoded.path, dataPath(directory, narrator.sample.file));
    } else if (settings.source === "sample" && existing?.sample) {
      narrator.sample = existing.sample;
    }
    writeJsonAtomic(dataPath(directory, "narrator.json"), narrator);
    if (existing?.sample && existing.sample.file !== narrator.sample?.file) {
      rmSync(dataPath(directory, existing.sample.file), { force: true });
    }
    return publicView(narrator);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Uploads left by a server that stopped while decoding; live ones finish well within the cutoff. */
function removeStaleUploads() {
  for (const name of readdirSync(narratorsRoot())) {
    if (!name.startsWith(".upload-")) continue;
    const path = dataPath(narratorsRoot(), name);
    const modified = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
    if (modified !== undefined && Date.now() - modified > STALE_UPLOAD_MS) rmSync(path, { recursive: true, force: true });
  }
}

function narratorIds() {
  ensurePrivateDir(narratorsRoot());
  return readdirSync(narratorsRoot()).filter(isOpaqueId);
}

export const createNarrator = (form: FormData) => save(form);
export const updateNarrator = (id: string, form: FormData) => save(form, id);
export const getNarrator = (id: string) => publicView(load(id));

export function listNarrators() {
  return narratorIds().flatMap((id) => {
    try { return [getNarrator(id)]; }
    catch (error) {
      console.error(`Skipping unreadable narrator ${id}`, error);
      return [];
    }
  }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function deleteNarrator(id: string, version: string | null = null) {
  const directory = narratorDir(id);
  if (!existsSync(directory)) throw new RequestError("Narrator not found.", 404);
  if (version !== null) checkVersion(load(id), version);
  // The record goes first, so an interrupted delete never leaves a narrator without its sample.
  rmSync(dataPath(directory, "narrator.json"), { force: true });
  rmSync(directory, { recursive: true, force: true });
}

/** Everything a job needs, read in one step so later edits or deletion cannot affect it. */
export function snapshotNarrator(id: string, version: FormDataEntryValue | null = null): NarratorSnapshot {
  const current = load(id);
  checkVersion(current, version);
  const { sample, createdAt: _created, updatedAt: _updated, ...settings } = current;
  return { ...settings, ...(sample ? { sample: readFileSync(dataPath(narratorDir(id), sample.file)) } : {}) };
}

export function getNarratorSample(id: string): Buffer {
  const { sample } = snapshotNarrator(id);
  if (!sample) throw new RequestError("This narrator has no voice sample.", 404);
  return sample;
}

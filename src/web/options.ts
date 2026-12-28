import { extname } from "node:path";
import { RequestError } from "./errors.ts";

export const MODELS = [
  { id: "omni", name: "OmniVoice", languages: "600+ languages", voice: "Voice design or uploaded voice sample" },
  { id: "pocket", name: "Pocket TTS", languages: "English", voice: "Built-in Alba voice or uploaded voice sample" },
  { id: "kani", name: "Kani TTS", languages: "English", voice: "Built-in voice or uploaded voice sample" },
  { id: "espeech", name: "ESpeech", languages: "Russian", voice: "Uploaded voice sample required" },
  { id: "qwen", name: "Qwen3-TTS", languages: "Multilingual", voice: "Uploaded voice sample required" },
] as const;

const MAX_VOICE_BYTES = 100 * 1024 * 1024;
/** One voice sample plus the form fields around it. */
export const MAX_NARRATOR_REQUEST_BYTES = MAX_VOICE_BYTES + 1024 * 1024;
const VOICE_EXTENSIONS = [".wav", ".mp3", ".m4a", ".flac", ".ogg"];

/** Returns the uploaded voice sample, or undefined when the field is absent or an empty file input. */
export function voiceUpload(form: FormData): File | undefined {
  const file = form.get("voice");
  if (!file) return undefined;
  if (!(file instanceof File) || file.size > MAX_VOICE_BYTES) throw new RequestError("Voice sample must be an audio file smaller than 100 MB.");
  if (file.size === 0) return undefined;
  if (!VOICE_EXTENSIONS.includes(extname(file.name).toLowerCase())) {
    throw new RequestError("Voice samples must be WAV, MP3, M4A, FLAC, or OGG audio.");
  }
  return file;
}

export function validateVoiceInstruction(model: string, instruction: string) {
  if (instruction.length > 300) throw new RequestError("Voice description must be 300 characters or fewer.");
  if (instruction && model !== "omni") throw new RequestError("Voice descriptions are supported only by OmniVoice.");
}

export function validateRenderSettings(options: { model: string; format: string; workers: number; language: string; hasVoice: boolean }) {
  if (!MODELS.some((item) => item.id === options.model)) throw new RequestError("Select a supported model.");
  if (options.format !== "m4b" && options.format !== "mp3") throw new RequestError("Choose M4B or MP3 output.");
  if (!Number.isInteger(options.workers) || options.workers < 1 || options.workers > 4) throw new RequestError("Workers must be between 1 and 4.");
  if (!/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/.test(options.language)) throw new RequestError("Enter a valid language code, such as en or ru.");
  if (["qwen", "espeech"].includes(options.model) && !options.hasVoice) throw new RequestError(`${options.model} requires an uploaded voice sample.`);
}

export function validateOptions(options: Parameters<typeof validateRenderSettings>[0] & { host: string }, allowedHosts: string[]) {
  validateRenderSettings(options);
  if (!allowedHosts.includes(options.host)) throw new RequestError("Select a configured remote render host.");
}

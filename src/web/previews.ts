import { RequestError } from "./errors.ts";
import { createJob, defaultHost, prunePreviews } from "./jobs.ts";
import { deleteNarrator, listNarrators, snapshotNarrator } from "./narrators.ts";

const MAX_PREVIEW_CHARS = 500;
const PREVIEW_TEXT: Record<string, string> = {
  en: "The old lighthouse keeper climbed the winding stairs every evening, and the quiet sea answered with a slow, steady rhythm of waves.",
  ru: "Старый смотритель маяка каждый вечер поднимался по винтовой лестнице, а тихое море отвечало ему мерным, спокойным шумом волн.",
};

/** Read a short passage with the narrator, through the same pipeline as a book. */
export async function createPreview(narratorId: string, options: FormData) {
  const { language } = snapshotNarrator(narratorId);
  const text = String(options.get("text") ?? "").trim() || PREVIEW_TEXT[language.toLowerCase().split("-")[0]!];
  if (!text) throw new RequestError("Enter preview text in the narrator's language.");
  if (text.length > MAX_PREVIEW_CHARS) throw new RequestError(`Preview text must be ${MAX_PREVIEW_CHARS} characters or fewer.`);
  const form = new FormData();
  form.set("book", new File([text], "narrator-preview.txt"));
  form.set("narratorId", narratorId);
  form.set("host", String(options.get("host") ?? "") || defaultHost());
  form.set("format", "mp3");
  form.set("workers", "1");
  const job = await createJob(form, "preview");
  prune();
  return job;
}

export function removeNarrator(id: string, version: string | null = null) {
  deleteNarrator(id, version);
  prune();
}

function prune() {
  prunePreviews(listNarrators().map((narrator) => narrator.id));
}

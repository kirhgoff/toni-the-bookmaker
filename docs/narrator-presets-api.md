# Narrator presets API

Save a narrator once and reuse it across books by ID. Presets live in `AUDIOBOOK_WEB_DATA/narrators`, independent of jobs, and survive restarts.

- Every endpoint uses the same `Authorization: Bearer <WEB_AUTH_TOKEN>` as the rest of the API and returns `401` without it. As elsewhere, an unset `WEB_AUTH_TOKEN` leaves the API open.
- Request bodies are `multipart/form-data`. Errors are `{ "error": "message" }`, and the message can be shown to the user.
- Status codes: `400` invalid input, `404` unknown narrator, `409` limit of 100 narrators reached, `413` request too large, `500` server fault.

## Endpoints

| Request | Success |
|---|---|
| `GET /api/narrators` | `200 { narrators: Narrator[] }`, sorted by name |
| `POST /api/narrators` | `201 { narrator }` |
| `GET /api/narrators/:id` | `200 { narrator }` |
| `PATCH /api/narrators/:id` | `200 { narrator }`; send only the fields to change |
| `DELETE /api/narrators/:id` | `204`; also removes its finished previews |
| `GET /api/narrators/:id/sample` | `200 audio/wav`, the stored sample; `404` for other sources |
| `POST /api/narrators/:id/preview` | `202 { job }` |
| `POST /api/jobs` with `narratorId` | `202 { job }` |

```ts
type Narrator = {
  id: string;
  name: string;
  source: "sample" | "description" | "builtin";
  model: string;
  language: string;
  description: string | null;
  voiceSeed: number | null;           // null when the source or language has no seed
  sample: { seconds: number } | null;
  defaults: { format: "m4b" | "mp3"; workers: number };
  createdAt: string;
  updatedAt: string;
};
```

## Create and update fields

| Field | Notes |
|---|---|
| `name` | Required, 1 to 80 characters. Names need not be unique |
| `source` | Required: `sample`, `description` or `builtin` |
| `model` | Required, an ID from `GET /api/config` |
| `language` | Default `en` |
| `format`, `workers` | Render defaults: `m4b` or `mp3` (default `m4b`), 1 to 4 (default 1) |
| `voice` | `sample` only, required: WAV, MP3, M4A, FLAC or OGG, at most 100 MB, 1 second to 10 minutes |
| `description` | `description` only, required: comma-separated voice tags |
| `voiceSeed` | `description` only, 0 to 4294967295 (default 0). Same seed, description and language give the same voice |

A field that belongs to another source is rejected, not ignored. On `PATCH`, changing `source` drops the old source's data, so send the new source's required fields with it.

Supported combinations:

| Model | Sources | Languages |
|---|---|---|
| `omni` | `sample`, `description` | any; `voiceSeed` only for `en` and `ru` |
| `pocket`, `kani` | `sample`, `builtin` | `en` |
| `espeech` | `sample` | `ru` |
| `qwen` | `sample` | `zh en ja ko de fr ru pt es it` |

`GET /api/config` returns the same rules as `narratorOptions: { builtInModels, modelLanguages, seedLanguages, voiceTags }`. A model missing from `modelLanguages` accepts any language. For the others a regional code is saved as its base language, so `pt-BR` comes back as `pt`; use the returned value.

**Descriptions are tags, not prose.** OmniVoice understands only the tags in `narratorOptions.voiceTags`, at most one from each group, for example `female, elderly, british accent`. Offer them as pickers instead of a text box.

## Preview

- **Stored sample:** fetch `/sample`. An `<audio src>` cannot send the token, so fetch it as a blob and use an object URL.
- **The narrator reading:** `POST /preview` with optional `text` (at most 500 characters) and `host`. English and Russian have a stock passage; other languages need `text`. Poll `GET /api/jobs/:id` until `state` is `succeeded` or `failed`, then fetch `/api/jobs/:id/download` (MP3).

A preview is a real render on the render host, so it takes a while and counts as the one active render: starting anything else meanwhile returns `400`. Previews are not in `GET /api/jobs`. Starting a new preview discards that narrator's previous finished one.

## Detect stale selections

On PATCH or book submission, optionally send `narratorVersion` with the selected narrator’s `updatedAt`. For DELETE, pass the same revision in the `X-Narrator-Version` header. A mismatch returns 409. Reload and select the updated voice before trying again.

## Render a book

Send `book` and `narratorId` to `POST /api/jobs`. Optional `format`, `workers` and `host` override the preset's defaults and the default host. Leave out `voice` and `voiceInstruction`: with a narrator they are rejected, as is a `model` or `language` that differs from the preset's.

A job copies everything it needs when it starts, so editing or deleting the narrator never affects it. Jobs now include `narrator: { id, name } | null`, recorded at submission; the narrator may since have been renamed or deleted.

Requests without `narratorId` work as before.

# Toni the Book Maker

Toni turns a text file, PDF or EPUB into an audiobook. Feed it a book, optionally a
short sample of a voice, and it reads the whole thing out loud, cuts it into
chapters, and hands you back one finished audio file.

## Web interface

The web studio is a small self-hosted Next.js app. It uses the existing recording driver and requires Bun, `uv`, `ffmpeg`, and Poppler's `pdftotext` on the web server. Remote render hosts must be configured in the local-only `hosts.local.json`; copy `hosts.example.json` as a starting point and configure SSH access and a compatible render image.

```bash
bun install
cp .env.example .env.local
cp hosts.example.json hosts.local.json  # edit for your own render host
uv sync --extra omni
HOSTNAME=0.0.0.0 bun run dev
```

Open `http://<server-address>:3000`. Set `WEB_AUTH_TOKEN` in `.env.local` before exposing the app to other devices, and enter that token in the page. Keep the app on a trusted local network; do not publish it directly to the internet. Set `AUDIOBOOK_WEB_DATA` and `AUDIOBOOK_LIBRARY` to persistent storage locations as needed. These directories contain uploads, job metadata and finished books and should be backed up and access-restricted.

For a production server, run `bun run build` and then `HOSTNAME=0.0.0.0 bun run start`; set `PORT` and the values in `.env.local` for the deployment. Install Poppler (`pdftotext`) on the web server as well as the tools listed in the CLI setup.

The web interface accepts UTF-8 text and selectable-text PDFs. Scanned PDFs need OCR before upload. Pocket TTS includes a preview of its Alba sample; other models use their supported built-in voice or an uploaded voice recording. Qwen and ESpeech require an uploaded sample. A render uses the configured remote host and the selected model's prebuilt container image.

Narrators can be saved and reused across books through the API; see [Narrator presets API](docs/narrator-presets-api.md).

## Quick start

You'll need a few command-line tools first. On macOS, with [Homebrew](https://brew.sh) installed:

```bash
brew install ffmpeg
curl -LsSf https://astral.sh/uv/install.sh | sh
brew install oven-sh/bun/bun
```

- **ffmpeg** does the audio trimming and encoding.
- **uv** manages the Python side (the TTS models themselves).
- **bun** runs the TypeScript side (the script that drives everything).

Then get the code and install the Python dependencies:

```bash
git clone https://github.com/kirhgoff/toni-the-bookmaker.git
cd toni-the-bookmaker
./install.sh
uv sync --extra omni
```

`install.sh` checks that `uv` and `ffmpeg` are present and installs the base
Python dependencies. The `uv sync --extra omni` step installs the actual
speech model — see [Choosing a voice](#choosing-a-voice) and
[Which engine](#which-engine) below for the alternatives.

Now record something:

```bash
scripts/record_audiobook.sh -i book.txt -v my_voice.wav -d
```

`-v my_voice.wav` clones a voice from that sample; drop it for a generic
narrator. `-d` runs the job in the background so it survives closing the
terminal or your Mac going to sleep — worth using, because a full novel takes
several hours.

Everything shows up in `~/Downloads/audiobooks/book/`. The book folder holds
the shared inputs; each render gets its own run folder, named by timestamp plus a
tag that says what the run was about (`-t`, or by default the engine and where it ran):

```
source.txt                   the cleaned text that was actually read
voice_ref.wav                 the trimmed voice sample
voice_ref.source              where the reference came from: `sample:<sha1>` for -v, `designed:<voice-seed>:<hash>` for a designed narrator
voice_ref.txt                 its transcript (redone whenever the clip or the -v sample changes; dropped if the sample has no clear speech)
2026-01-15-1430-omni-local/   one run
  book.m4b                 the finished audiobook, with chapters
  voice_ref.source         the sample the run was started with
  render.log               progress and any errors
  work/                     intermediate audio chunks (safe to delete once you're happy)
```

**Check progress** while it runs:

```bash
tail -f ~/Downloads/audiobooks/book/2026-01-15-1430-omni-local/render.log
```

**If it gets interrupted**, just run the exact same command again. If the
latest run folder with the same tag hasn't finished, it resumes there instead of starting over (passing a different `-v`, or a different `--voice-seed` for a designed narrator, starts a new run instead, because the
finished chunks were read in the other voice);
if the latest run already finished, a fresh run folder is created instead.

**How long it takes:** roughly 6 hours for a full-length novel on a Mac
(Apple Silicon), or about 2 hours if rendered on a remote GPU (see
[Remote rendering](#remote-gpu-rendering)). The progress bar's time estimate
is unreliable for the first while; it settles down as more chunks complete.

## Choosing a voice

Pass any short recording of a voice with `-v`. It doesn't need to be trimmed
yourself — the tool automatically cuts it down to a few seconds at a natural
pause (long samples make every single sentence of the audiobook slower to
generate, since the sample is replayed as a reference each time). It's also
transcribed once up front, so the actual narration doesn't need to keep
re-listening to figure out what the sample says.

If you don't pass `-v`, `omni` (English and Russian) designs the narrator once
before rendering: it speaks one fixed sentence from the voice description
(`TONI_OMNI_INSTRUCT`, default "male, middle-aged, low pitch"), saves it as
`<book>/voice_ref.wav`, and clones that voice for the whole book, so it never
drifts. The log prints the path so you can listen before the long render
finishes. Its provenance is stored next to it in `<book>/voice_ref.source`: re-runs
reuse it while the request is unchanged, and a later `-v` sample, a different
`--voice-seed`, or a changed description or language prepares a fresh reference (and
a `-v` sample you drop again goes back to a designed narrator).
`--redesign-voice` forces a new one. Other engines and languages synthesize
from the description per chunk, so the voice can shift — pass a sample.

## Languages

The default engine, `omni`, can narrate in any of 600+ languages — pass one
with `-l`, e.g. `-l ru` for Russian. `espeech` and `qwen` also support
Russian; `pocket` and `kani` only support English.

### Numbers, years and abbreviations

For English and Russian the text is normalised before chunking: numbers,
years (`1812` becomes "eighteen twelve" in English) and common abbreviations
before a capitalised word (`Dr. Smith`) are spoken out, repeated punctuation
is capped at three marks, and `omni` also enables its own English normaliser.
Ambiguous tokens (`1,000`, `007`, `A12`, `1.2.3`) are left alone. Russian
numerals are read in the nominative case regardless of context. Set
`TONI_NORMALIZE=0` to turn all of this off (`toni-record` forwards it to
remote hosts). It needs a language: `toni-record` defaults to `en`, but the
plain `toni` CLI reads it only from `TONI_LANGUAGE`, so without that variable
nothing is normalised.

### Pacing tags

Put tags in the source text to hand-tune pacing; they are never spoken:

- `[pause]` adds 350 ms of silence, `[pause 800ms]` or `[pause 2s]` a chosen
  length (at most 10 s). It stacks on the normal pause between chunks (or the longer
  paragraph pause), and chapter timings account for it.
- `[slow]...[/slow]` narrates the passage at 0.85x speed. Only `omni`
  supports speed; other engines ignore it with a warning.

A malformed tag (`[pause soon]`, a stray `[/slow]`) is left as text and a
warning is printed.

### Pronunciation lexicon

Put a `lexicon.txt` next to the book's `source.txt`
(`~/Downloads/audiobooks/<name>/`) to fix names and foreign words across the
whole book, one `term = respelling` per line; a line starting with `#` is a
comment, and a `#` elsewhere is part of the line (`C# = see sharp`). Lines that
cannot be parsed are skipped with a warning:

```
# longest match wins, stress marks are kept
Gandalf = Gand-alf
New York = Noo Yorrk
Аня = Ан+я
```

Matching is case-insensitive, on whole words, longest term first, in one pass
(a respelling is never re-replaced). It runs after normalisation and before
Russian stress marking, so write terms the way they read after normalisation,
in spoken form (`Catch twenty-two`, not `Catch-22`). It is also sent to remote hosts. A running render keeps the
chunks it already made — start a new run (`-t`) to apply a changed lexicon.

### Russian stress marking

Russian has no fixed stress rule, so a TTS model that cannot see the stressed
syllable in advance guesses, and gets it wrong on homographs (`з+амок` castle
vs `зам+ок` lock) and sometimes stresses the same word differently between
runs. `src/toni/stress.py` marks stress automatically with
[silero-stress](https://github.com/snakers4/silero-stress); install it with
`uv sync --extra stress` (or `--extra espeech`, which pulls it in). Only
`espeech` uses it today — it takes explicit `+`-before-vowel marks
(`прив+ет`) and applies them automatically to Russian text and reference
transcripts. `omni` ignores stress marks entirely, and `qwen` was trained
without them and does worse when given `+` notation, so neither is
stress-marked.

## Options

| Flag | Default | Meaning |
|---|---|---|
| `-i, --input` | required | Source `.txt`, `.pdf` or `.epub` (spine order; pages marked cover, contents, title or copyright in the EPUB's landmarks or guide are skipped, as are short untagged pages before the first contents entry; the EPUB's own headings (h1-h3, or the contents entry for a file without one) become the chapters, narrated as written) |
| `-v, --voice` | none | Voice sample to clone |
| `-n, --name` | input filename | Output folder name |
| `-t, --tag` | engine and host | Suffix for the run folder, e.g. `-t first-try` |
| `-o, --output-dir` | `~/Downloads/audiobooks` | Folder that holds all your books |
| `-w, --workers` | 2 | Parallel narration processes — don't raise this much, see [Troubleshooting](#troubleshooting) |
| `-b, --bitrate` | 64k | Audio bitrate |
| `-p, --pause` | 500 | Pause between sentences and chunks, in milliseconds; paragraph ends get twice that (`--paragraph-pause MS` on the lower-level CLI sets it; it is never shorter than the sentence pause, so `0` disables the extra pause) |
| `-f, --format` | m4b | `m4b` (with chapters) or `mp3` (no chapters) |
| `--cover` | `cover.jpg`/`cover.png` in the book folder | Cover art (.jpg/.png, max 8 MB, checked with ffprobe before rendering; the lower-level CLI checks type and size too) embedded in the `m4b`; an invalid or oversized `cover.jpg`/`cover.png` found in the folder is skipped with a warning (an explicit `--cover` still fails). For an EPUB with no cover in the book folder yet, the book's own cover is extracted there, only when it is a JPEG or PNG of at most 8 MB |
| `--loudness` | default | Loudness target: `default` (-18 LUFS; a true peak above -2 dBTP only warns) or `acx` (-19 LUFS ±1, true peak at most -3 dBTP for Audible/ACX; when the encoder overshoots, the limiter is lowered and the file re-encoded, up to three times, and the run fails - keeping the file - if it still misses) |
| `-c, --chapters` | see below | Chapter heading pattern (ignored for EPUBs, whose titles come from the book itself) |
| `-l, --language` | en | Language code |
| `-m, --model` | omni | TTS engine: `omni`, `pocket`, `kani`, `espeech`, or `qwen` |
| `--seed` | 0 | Base seed; the same seed and text give the same audio, so a regenerated chunk keeps its delivery. When chunks are batched, a chunk's take also depends on its batch partners; use `--batch 1` for per-chunk reproducibility |
| `--voice-seed` | 0 | Seed of the designed narrator (`omni`, no `-v`); `--seed` only changes the takes |
| `--batch` / `TONI_BATCH` | auto | `omni` only: chunks per model call (max 16). Batching runs in one process, so `-w` is ignored, and each batch shares one seed (the first chunk's), so a batch is reproducible as a whole, not per chunk |
| `--redesign-voice` | off | Prepare the voice reference again: a fresh clone of `-v`, or the designed narrator for the current `--voice-seed` |
| `--no-qc` | QC on | Skip the quality check (see [Quality check](#quality-check)) |
| `-H, --host` | none | Render on a remote GPU host instead of locally |
| `-d, --detach` | off | Run in the background |
| `-h, --help` | | Show this help |

Books land in `~/Downloads/audiobooks/<name>/` by default; change the folder
with `-o` or the `AUDIOBOOK_LIBRARY` environment variable.

## Quality check

After rendering, Toni transcribes every chunk back with Whisper and compares it
with the text (word error rate, after the same number and abbreviation
normalisation as the text) and its duration with what the text should take,
judged against the median of the run (clamped to the ratio window) once at least five chunks of four seconds
or more have been measured. A chunk that skips words, babbles or is cut short is regenerated with a
fresh but reproducible seed, up to twice, and then split like any failed chunk.
The run ends with a `QC:` summary; per-chunk results are in `manifest.json`.
Whisper (`openai/whisper-large-v3-turbo` through `transformers`, loaded per QC
round and never alongside the TTS model) runs in the main process after
rendering, never in render workers. QC runs on installs that include
`transformers`: the `omni`, `espeech`, `kani` and `qwen` extras and the remote
Docker image built from them. On a `pocket` install it is skipped with a
one-line message.

Whisper is told the book language (`TONI_LANGUAGE`) so short chunks are not
misdetected as another language; unset, it auto-detects per chunk. Its base code
is used (`en-US` becomes `en`), and a language Whisper does not know falls back
to auto-detect. Chunks longer than 30 seconds are transcribed in long-form mode.
A chunk whose transcription itself errors is kept as rendered, marked `error` in
`manifest.json` and counted as "not checked" in the summary.

Tune it with environment variables (or the matching `toni.cli` flags):
`TONI_QC=0` (off), `TONI_QC_WER` (default 0.25), `TONI_QC_RATIO_MIN` (0.6),
`TONI_QC_RATIO_MAX` (1.6), `TONI_QC_RETRIES` (2). For languages where Whisper
is weak, raise `TONI_QC_WER`. Chunks under about 4 seconds skip the duration
check because OmniVoice stretches very short text.

## Faster renders on NVIDIA GPUs

Set `TONI_OMNI_COMPILE=1` to compile `omni`'s language model with
`torch.compile`. It only applies on CUDA with Triton installed (ignored on
Apple Silicon and CPU), costs a one-off warm-up at the start of the render,
and if compilation or the first compiled run fails, Toni logs a line and
carries on in eager mode. The Docker image ships `gcc` and the C headers (`libc6-dev`) Triton needs to
build its kernels, and sets `TONI_OMNI_COMPILE=0` so the flag is easy to
find; export `TONI_OMNI_COMPILE=1` in your shell and it is forwarded to
remote renders.

## Edits and resume

Every rendered chunk is also stored in `<book>/cache`, keyed by its text, the
voice, engine, language, speed (including `[slow]`), pause, steps and seed. Edit a typo in the source,
change the narrator or switch engine and re-run: only chunks whose key changed
are rendered, the rest are reused (the log says how many). Chunk WAVs are
written atomically and checked on resume, so a render interrupted by sleep or
power loss re-renders the truncated chunk instead of shipping a glitch. A chunk's QC
measurements are stored beside its audio: a reused chunk is judged again against
the current thresholds without running Whisper, and a chunk QC gave up on is
retried only if `--qc-retries` (or `TONI_QC_RETRIES`) is raised. Whisper is
loaded only when some chunk actually needs transcribing. Delete `<book>/cache` to force a full
re-render; `--cache-dir` moves it. Remote renders keep the same cache per book
on the host (`<workdir>/<book>/cache`), shared by every run folder.

## Remote GPU rendering

If you have access to a machine with an NVIDIA GPU, `-H <host>` sends the
actual narration there instead of running it on your Mac — it's noticeably
faster. Everything else (text cleanup, voice trimming) still happens locally;
only the slow part moves, and the finished book is copied back automatically.

Remote renders go through the `localbrains` CLI, which
uploads inputs, runs the container under the GPU lease and downloads the book. Its own flags precede the podman
subcommand: `localbrains podman --as <holder> [--wait D] run --name toni-<slug> …`.
The container image `toni:<model>` is built on the host with
`localbrains podman build` (see the record-audiobook skill).

A host is just a name in `hosts.local.json` at the repo root, which stays out
of git; copy `hosts.example.json` to get started.

## What's inside

- **Five speech engines**, each an optional Python dependency, only one
  installed at a time (see [Which engine](#which-engine)).
- **Whisper** (via the `omni` engine) transcribes your voice sample once, so
  the narration itself never needs to re-run speech recognition.
- **A text chunker** (`src/toni/chunker.py`) splits the book into
  sentence-sized pieces small enough for the speech model, and automatically
  re-splits and retries any piece that fails to generate.
- **ffmpeg**, driven from Python (`src/toni/audio_encoder.py`), stitches the
  generated pieces back together, detects chapter headings by pattern, and
  encodes the result as `.m4b` (with real chapter marks) or `.mp3`.
- **A Bun/TypeScript layer** (`src/record/`) is the part you actually run: it
  cleans up the source text, trims and transcribes the voice sample, can
  detach the job into the background, and can ship the job to a remote GPU
  machine over SSH.
- **Docker/Podman** package each engine as a container image so the remote
  GPU machine doesn't need Python set up by hand.

### Which engine

| Engine | Size | Languages | Runs on | Voice cloning | Licence |
|---|---|---|---|---|---|
| `omni` (OmniVoice, default) | 0.6B params | 600+, including Russian | Apple Silicon or NVIDIA GPU | Yes, from a short sample | code Apache-2.0, weights CC-BY-NC |
| `pocket` (Kyutai Pocket TTS) | 100M params | English only | CPU | Yes, from a short sample | MIT / CC-BY-4.0 |
| `kani` (Kani TTS 2) | 400M params | English only | NVIDIA GPU | Yes, via a speaker embedding | LFM 1.0 (free under $10M rev.) |
| `espeech` (ESpeech-TTS-1) | ~0.34B params | Russian only, stress-aware | Apple Silicon or NVIDIA GPU (unofficial MPS) | Yes, from a short sample + transcript | Apache-2.0 |
| `qwen` (Qwen3-TTS) | 1.7B params | 10, including Russian | NVIDIA GPU (CUDA-first; MPS/CPU untested) | Yes, from a short sample + transcript | Apache-2.0 |

## Project layout

```
src/
  toni/               Python — the speech models and audio pipeline
    cli.py            the underlying `toni` command
    tts/               registry.py, omni.py, pocket.py, kani.py, espeech.py, qwen.py
    stress.py          marks Russian word stress ahead of synthesis
    chunker.py         splits text into narratable pieces
    audio_encoder.py   stitches audio, embeds chapters, encodes output
    transcribe.py      transcribes a voice sample with Whisper
    clean_pdf_text.py  turns pdftotext -layout output into narratable paragraphs
  record/             TypeScript — the one-command recorder you actually run
    index.ts           entry point, argument parsing
    prep.ts            text cleanup, voice sample trimming
    render.ts          runs the narration, locally or remotely
    hosts.ts           loads remote GPU hosts from hosts.local.json
    loudness.ts        measures and, if needed, re-normalises loudness
scripts/
  record_audiobook.sh    thin wrapper around `bun src/record/index.ts`
  normalize_audiobook.sh thin wrapper around `bun src/record/loudness.ts`
```

There's also a lower-level way to run things directly, without the
convenience layer: `uv run python -m toni.cli -i book.txt -o book.mp3 -m
pocket`. It skips the automatic Gutenberg cleanup, voice trimming, and
chapter timing that `scripts/record_audiobook.sh` gives you for free, so
prefer the script unless you have a specific reason not to.

## Troubleshooting

- **No chapters appear in the output.** The chapter detector looks for lines
  starting with words like `CHAPTER`, `PART` or `Глава` (any case, at most 60 characters). Check what your book actually
  uses (`grep -cE "^(PART|BOOK|CHAPTER|Chapter)\b" source.txt`) and pass your
  own pattern with `-c` if it comes back zero. Headings are matched on the
  text as written in the source, before numbers are spoken out or the lexicon
  is applied, so `-c '^Глава \d+'` works as expected.
- **The time estimate looks wrong early on.** Per-chunk timing drifts as the
  run settles in; ignore the ETA for the first several minutes.
- **Don't raise `-w` (workers) much above 2.** Each worker loads its own copy
  of the speech model onto the same GPU or CPU, so more workers can make
  things slower, not faster.
- **The file might still be bad after "Done!"** — every render is decoded
  end to end and loudness-normalised to -18 LUFS when it's off; run
  `scripts/normalize_audiobook.sh book.m4b` to do the same for any existing
  file (add `--loudness acx` for Audible/ACX; it re-encodes up to three times
  and fails loudly if the ceiling cannot be met).
- **The book is too quiet** — same script: `scripts/normalize_audiobook.sh book.m4b`.
- **It's extremely slow with no GPU or Apple Silicon.** CPU-only rendering is
  roughly 8 times slower — a full novel can take on the order of a week.
  Don't try this on a plain CPU server; use `-H` to render remotely instead.
- **The source is a scanned PDF** — `pdftotext -layout raw.pdf raw.txt` then
  `uv run python -m toni.clean_pdf_text raw.txt -o book.txt --from N --to M`
  (see the `prepare-text` skill).

### Publish a completed render to Audiobookshelf

Set `WEB_AUTH_TOKEN` and `AUDIOBOOKSHELF_DIR` in the Next.js server environment and restart.
Use an existing writable absolute watched directory, with no symlink components.
Keep it disjoint from both private roots (`AUDIOBOOK_WEB_DATA` and `AUDIOBOOK_LIBRARY`),
including mount aliases. Leave it blank to disable publishing. Run from the repo root
with `python3` on PATH and `src/web/publish.py` present. Use POSIX storage with
directory locks in job data and hard links on the shelf. Restrict write access to
trusted processes and ensure the scanner can read files under the service umask.

Both methods on `/api/jobs/{id}/publish` require `Authorization: Bearer <WEB_AUTH_TOKEN>`.
Only offer the action for succeeded jobs. Rendering alone never publishes.

- `GET` returns `{"available":true,"published":false}` before publication.
  An unset or inaccessible shelf returns both flags false. Published means the recorded
  file is present, independent of scanner progress.
- On explicit confirmation, `POST` with `Content-Type: application/json` and
  `{"title":"The Voyage","author":"A. Writer"}` (4 KiB maximum).
  Omit author for `Unknown Author`. Each trimmed NFC name must be 1–180 UTF-8 bytes,
  without leading/trailing dots, control characters or `/ \ : * ? " < > |`.
  Success and identical retries return both flags true. A different destination for
  a published job or an existing title folder conflicts.
- Errors return `{"error":"…"}`. Handle 400 invalid metadata or ID, 401 missing or
  incorrect credentials, 409 incomplete/unavailable render or collision, 503 storage
  or helper failure. Keep download available independently.

Toni copies the final audio into a hidden random `.part` beside the title directory,
then links the complete file at `Author/Title/Title.m4b` (or `.mp3`) without replacement.
Allow space for one full copy. The private job directory stores `publication.json`
for retries. After an abrupt stop inspect leftover hidden parts and empty title
directories with publishing stopped before clearing them.

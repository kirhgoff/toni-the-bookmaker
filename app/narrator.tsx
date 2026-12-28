import { useEffect, useState } from "react";

export type Model = { id: string; name: string; languages: string };
const labels = { builtin: "Built-in", sample: "Sample", describe: "Describe" };
type Mode = keyof typeof labels;
const modes: Record<string, Mode[]> = {
  pocket: ["builtin", "sample"],
  kani: ["builtin", "sample"],
  omni: ["describe", "sample"],
  qwen: ["sample"],
  espeech: ["sample"],
};

function Preview({ file }: { file: File }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return <audio controls src={url} aria-label="Preview sample" />;
}

type Preset = {
  id: string;
  updatedAt: string;
  name: string;
  model: string;
  language: string;
  source: "sample" | "description" | "builtin";
  description: string | null;
  voiceSeed: number | null;
  sample: { seconds: number } | null;
  defaults: { format: string; workers: number };
};
type Props = {
  token: string;
  models: Model[];
  preview: string;
  language: string;
  options: { voiceTags: Record<string, string[]>; seedLanguages: string[] };
  restore: (preset: Preset, reload: boolean) => void;
  setVoice: (state: "locked" | "custom" | "saved") => void;
};
const key = "toni-narrator";
function remember(value: object) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Storage may be disabled. */
  }
}
function StoredSample({ preset, token }: { preset: Preset; token: string }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let src = "";
    async function load() {
      try {
        const res = await fetch("/api/narrators/" + preset.id + "/sample", {
          headers: { Authorization: "Bearer " + token },
          signal: controller.signal,
        });
        if (!res.ok) throw Error();
        const blob = await res.blob();
        if (!controller.signal.aborted) {
          src = URL.createObjectURL(blob);
          setUrl(src);
        }
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    void load();
    return () => {
      controller.abort();
      if (src) URL.revokeObjectURL(src);
    };
  }, [preset.id, token, attempt]);
  if (error)
    return (
      <button
        type="button"
        onClick={() => {
          setError(false);
          retry(attempt + 1);
        }}
      >
        Retry sample
      </button>
    );
  return url ? (
    <audio controls src={url} aria-label="Saved voice sample" />
  ) : (
    <p role="status">Loading sample…</p>
  );
}

export function Narrator({
  token,
  models,
  preview,
  options,
  language,
  restore,
  setVoice,
}: Props) {
  const [list, setList] = useState<Preset[]>([]);
  const [selected, setSelected] = useState<Preset>();
  const [model, setModel] = useState("");
  const [mode, setMode] = useState<Mode>("builtin");
  const [name, setName] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [seed, setSeed] = useState("0");
  const [file, setFile] = useState<File>();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [generation, reset] = useState(0);
  const headers = token ? { Authorization: "Bearer " + token } : undefined;
  const saved = selected && !editing;
  const choices = modes[model] ?? ["sample"];
  const description = tags.filter(Boolean).join(", ");
  const seeded = options.seedLanguages.includes(
    language.trim().toLowerCase().split(/[-_]/)[0],
  );

  function choose(
    p?: Preset,
    {
      model: customModel = "pocket",
      source = "builtin",
      reload = false,
    }: { model?: string; source?: Mode; reload?: boolean } = {},
  ) {
    setError("");
    setEditing(false);
    setSelected(p);
    setName(p?.name ?? "");
    setFile(undefined);
    reset((n) => n + 1);
    setModel(p?.model ?? customModel);
    setMode(p?.source === "description" ? "describe" : (p?.source ?? source));
    setTags(p?.description?.split(", ") ?? []);
    setSeed(String(p?.voiceSeed ?? 0));
    if (p) {
      restore(p, reload);
      remember({ id: p.id, version: p.updatedAt });
      setVoice("saved");
    } else {
      remember({ model: customModel, source });
      setVoice(customModel ? "custom" : "locked");
    }
  }
  function unavailable() {
    choose(undefined, { model: "" });
    setError(
      "Previous voice unavailable or changed. Choose a narrator to continue.",
    );
  }
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const res = await fetch("/api/narrators", {
          headers,
          signal: controller.signal,
        });
        if (!res.ok) throw Error();
        const { narrators }: { narrators: Preset[] } = await res.json();
        if (controller.signal.aborted) return;
        setList(narrators);
        setFailed(false);
        let raw;
        try {
          raw = localStorage.getItem(key);
        } catch {
          /* Session only. */
        }
        if (raw == null) {
          if (models.some((m) => m.id === "pocket")) choose();
          else unavailable();
          return;
        }
        let last;
        try {
          last = JSON.parse(raw);
        } catch {
          unavailable();
          return;
        }
        if (last?.id) {
          const p = narrators.find(
            (n) => n.id === last.id && n.updatedAt === last.version,
          );
          if (p && models.some((m) => m.id === p.model))
            choose(p, { reload: true });
          else unavailable();
        } else if (
          models.some((m) => m.id === last?.model) &&
          modes[last.model]?.includes(last.source)
        ) {
          if (last.source === "describe") unavailable();
          else choose(undefined, { model: last.model, source: last.source });
        } else unavailable();
      } catch {
        if (!controller.signal.aborted) {
          setFailed(true);
          setError(
            "Could not load saved narrators. Retry or choose a new voice.",
          );
        }
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [token, attempt]);

  async function change(form: HTMLFormElement, remove = false) {
    if (
      remove &&
      !window.confirm(
        "Delete “" + selected?.name + "” and its stored sample and previews?",
      )
    )
      return;
    const data = new FormData(form);
    const body = new FormData();
    for (const field of ["language", "format", "workers", "voice"])
      if (data.has(field)) body.set(field, data.get(field)!);
    body.set("name", name.trim());
    body.set("model", model);
    body.set("source", mode === "describe" ? "description" : mode);
    if (mode === "describe") {
      body.set("description", description);
      if (seeded) body.set("voiceSeed", seed);
    }
    if (selected) body.set("narratorVersion", selected.updatedAt);
    setBusy(true);
    setVoice("locked");
    setError("");
    try {
      const res = await fetch(
        "/api/narrators" + (selected ? "/" + selected.id : ""),
        {
          headers:
            remove && selected
              ? { ...headers, "X-Narrator-Version": selected.updatedAt }
              : headers,
          method: remove ? "DELETE" : selected ? "PATCH" : "POST",
          body: remove ? undefined : body,
        },
      );
      if (!res.ok) {
        if (remove && res.status === 409 && selected) {
          setList(list.filter((p) => p.id !== selected.id));
          unavailable();
          setError(
            "This narrator changed. Reload and select the updated voice before confirming deletion again.",
          );
          return;
        }
        setError((await res.json()).error || "Could not update narrators.");
        setVoice(
          selected
            ? editing
              ? "locked"
              : "saved"
            : Number(seed)
              ? "locked"
              : "custom",
        );
        return;
      }
      const rest = list.filter((p) => p.id !== selected?.id);
      if (remove) {
        setList(rest);
        unavailable();
        setError("Narrator deleted. Choose another voice to continue.");
        return;
      }
      const { narrator }: { narrator: Preset } = await res.json();
      setList([...rest, narrator].sort((a, b) => a.name.localeCompare(b.name)));
      choose(narrator);
    } catch {
      setError(
        "Could not confirm the change. Reload to check saved narrators.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel">
      <h2>
        <span>02</span>Narrator
      </h2>
      <fieldset disabled={busy} className="stack">
        <label>
          Saved narrator
          <select
            value={selected?.id ?? (model ? "custom" : "")}
            disabled={editing}
            onChange={(e) => {
              const id = e.target.value;
              if (id === "custom") choose();
              else {
                const preset = list.find((p) => p.id === id);
                if (preset) choose(preset);
                else unavailable();
              }
            }}
          >
            <option value="" disabled>
              {busy ? "Loading…" : "Choose a narrator"}
            </option>
            <option value="custom">New voice</option>
            {list.map((p) => (
              <option
                key={p.id}
                value={p.id}
                disabled={!models.some((m) => m.id === p.model)}
              >
                {p.name} · {p.model} · {p.language}{" "}
                {list.some((other) => other !== p && other.name === p.name)
                  ? p.id.slice(0, 6)
                  : ""}
              </option>
            ))}
          </select>
        </label>
        {failed && (
          <button
            type="button"
            onClick={() => {
              setBusy(true);
              setVoice("locked");
              retry(attempt + 1);
            }}
          >
            Retry loading narrators
          </button>
        )}
        {saved ? (
          <>
            <input type="hidden" name="narratorId" value={selected.id} />
            <input
              type="hidden"
              name="narratorVersion"
              value={selected.updatedAt}
            />
            <div className="voice">
              <b>{selected.name}</b>
              <p>
                {models.find((m) => m.id === model)?.name} · {language} ·{" "}
                {selected.sample
                  ? selected.sample.seconds.toFixed(1) + " s sample"
                  : (selected.description ??
                    (model === "pocket" ? "Alba" : "Built-in"))}
              </p>
              {selected.voiceSeed !== null && (
                <p>Voice seed {selected.voiceSeed}</p>
              )}
              {selected.sample && (
                <StoredSample
                  key={selected.updatedAt}
                  preset={selected}
                  token={token}
                />
              )}
            </div>
            <div className="actions">
              <button
                type="button"
                onClick={() => {
                  setEditing(true);
                  setVoice("locked");
                  setError("");
                }}
              >
                Edit narrator
              </button>
              <button
                type="button"
                className="danger"
                onClick={(e) => change(e.currentTarget.form!, true)}
              >
                Delete
              </button>
            </div>
          </>
        ) : (
          model && (
            <>
              <label>
                Voice model
                <select
                  name="model"
                  value={model}
                  onChange={(e) => {
                    const id = e.target.value;
                    const next = modes[id]?.includes(mode)
                      ? mode
                      : modes[id][0];
                    setModel(id);
                    setMode(next);
                    if (!editing) {
                      setSeed("0");
                      setVoice("custom");
                      remember({ model: id, source: next });
                    }
                  }}
                >
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} · {m.languages}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset>
                <legend>Voice source</legend>
                <div className="choices">
                  {choices.map((source) => (
                    <label key={source}>
                      <input
                        type="radio"
                        name="source"
                        checked={mode === source}
                        value={source}
                        onChange={() => {
                          setMode(source);
                          if (!editing) {
                            setSeed("0");
                            setVoice("custom");
                            remember({ model, source });
                          }
                        }}
                      />
                      {labels[source]}
                    </label>
                  ))}
                </div>
              </fieldset>
              {mode === "builtin" && (
                <div className="voice">
                  <b>
                    {model === "pocket"
                      ? "Alba · Casual"
                      : "Default Kani voice"}
                  </b>
                  {model === "pocket" && /^\/(?![\/\\])/.test(preview) && (
                    <audio
                      controls
                      preload="none"
                      src={preview}
                      aria-label="Preview Alba"
                    />
                  )}
                </div>
              )}
              <div hidden={mode !== "sample"}>
                <label>
                  {selected?.sample
                    ? "Replace sample · optional"
                    : "Voice sample · required"}
                  <input
                    key={generation}
                    type="file"
                    accept=".wav,.mp3,.m4a,.flac,.ogg"
                    name="voice"
                    disabled={mode !== "sample"}
                    required={!selected?.sample}
                    onChange={(e) => {
                      const sample = e.target.files?.[0];
                      e.target.setCustomValidity(
                        sample?.size === 0
                          ? "Choose a non-empty voice sample."
                          : "",
                      );
                      setFile(sample);
                    }}
                  />
                </label>
                <p>
                  Use 3–10 seconds of clear speech you have permission to use.
                </p>
                {mode === "sample" &&
                  (file ? (
                    <Preview file={file} />
                  ) : (
                    selected?.sample && (
                      <StoredSample preset={selected} token={token} />
                    )
                  ))}
              </div>
              {mode === "describe" && (
                <>
                  <div className="tags">
                    {Object.entries(options.voiceTags).map(
                      ([group, values]) => (
                        <label key={group}>
                          {group}
                          <select
                            value={tags.find((t) => values.includes(t)) ?? ""}
                            onChange={(e) =>
                              setTags([
                                ...tags.filter((t) => !values.includes(t)),
                                e.target.value,
                              ])
                            }
                          >
                            <option value="">Any</option>
                            {values.map((t) => (
                              <option key={t}>{t}</option>
                            ))}
                          </select>
                        </label>
                      ),
                    )}
                  </div>
                  <input
                    type="hidden"
                    name="voiceInstruction"
                    value={description}
                  />
                  {seeded && (
                    <label>
                      Voice seed · save to use
                      <input
                        type="number"
                        min="0"
                        max="4294967295"
                        value={seed}
                        onChange={(e) => {
                          setSeed(e.target.value);
                          if (!editing)
                            setVoice(
                              Number(e.target.value) ? "locked" : "custom",
                            );
                        }}
                      />
                    </label>
                  )}
                </>
              )}
              <label>
                Narrator name
                <input
                  maxLength={80}
                  value={name}
                  placeholder="Name this voice to reuse it"
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (name.trim()) void change(e.currentTarget.form!);
                    }
                  }}
                />
              </label>
              <div className="actions">
                <button
                  type="button"
                  disabled={!name.trim()}
                  onClick={(e) => change(e.currentTarget.form!)}
                >
                  {editing ? "Save changes" : "Save narrator"}
                </button>
                {editing && (
                  <button type="button" onClick={() => choose(selected)}>
                    Cancel
                  </button>
                )}
              </div>
              <p>Saves language, format and workers from Render settings.</p>
            </>
          )
        )}
      </fieldset>
      {busy && <p role="status">Updating narrators…</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

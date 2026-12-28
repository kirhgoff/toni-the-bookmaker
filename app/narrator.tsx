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

export function Narrator({
  models,
  preview,
}: {
  models: Model[];
  preview: string;
}) {
  const [model, setModel] = useState("pocket");
  const [mode, setMode] = useState<Mode>("builtin");
  const [file, setFile] = useState<File>();
  const choices = modes[model] ?? ["sample"];
  return (
    <section className="panel">
      <h2>
        <span>02</span>Narrator
      </h2>
      <label>
        Voice model
        <select
          id="model"
          name="model"
          value={model}
          onChange={(e) => {
            const id = e.target.value;
            setModel(id);
            setMode(modes[id]?.[0] ?? "sample");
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
          {choices.map((value) => (
            <label key={value}>
              <input
                type="radio"
                name="source"
                value={value}
                checked={mode === value}
                onChange={() => setMode(value)}
              />
              {labels[value]}
            </label>
          ))}
        </div>
      </fieldset>
      {mode === "builtin" && (
        <div className="voice">
          <b>{model === "pocket" ? "Alba · Casual" : "Default Kani voice"}</b>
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
          Voice sample · required
          <input
            type="file"
            accept=".wav,.mp3,.m4a,.flac,.ogg"
            name="voice"
            disabled={mode !== "sample"}
            required
            onChange={(e) => {
              const sample = e.currentTarget.files?.[0];
              e.currentTarget.setCustomValidity(
                sample?.size === 0 ? "Choose a non-empty voice sample." : "",
              );
              setFile(sample?.size ? sample : undefined);
            }}
          />
        </label>
        <p>Use 3–10 seconds of clear speech you have permission to use.</p>
        {mode === "sample" && file && <Preview file={file} />}
      </div>
      <label hidden={mode !== "describe"}>
        Describe the narrator · optional
        <textarea
          name="voiceInstruction"
          disabled={mode !== "describe"}
          maxLength={300}
          placeholder="Warm, measured, gently expressive"
        />
      </label>
    </section>
  );
}

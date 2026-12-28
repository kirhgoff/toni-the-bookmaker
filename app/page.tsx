"use client";

import { FormEvent, useEffect, useEffectEvent, useState } from "react";
import { Books, type Job } from "./books";
import { Narrator, type Model } from "./narrator";

type Config = {
  models: Model[];
  narratorOptions: {
    voiceTags: Record<string, string[]>;
    seedLanguages: string[];
  };
  hosts: string[];
  defaultHost: string;
  maxUploadMb: number;
  samplePreview: string;
};
function auth(token: string): HeadersInit {
  return token ? { Authorization: "Bearer " + token } : {};
}

function readSettings() {
  try {
    const last = JSON.parse(localStorage.getItem("toni-settings") ?? "null");
    return {
      host: last?.host,
      language: last?.language,
      preset: last?.preset,
      format: ["mp3", "m4b"].includes(last?.format) ? last.format : undefined,
      workers: ["1", "2", "3", "4"].includes(last?.workers)
        ? last.workers
        : undefined,
    };
  } catch {
    return undefined;
  }
}

function ThemeSwitch() {
  const [paper, setPaper] = useState(false);
  useEffect(
    () => setPaper(document.documentElement.dataset.theme === "paper"),
    [],
  );
  return (
    <button
      role="switch"
      aria-checked={paper}
      onClick={() => {
        const theme = paper ? "ink" : "paper";
        document.documentElement.dataset.theme = theme;
        setPaper(!paper);
        try {
          localStorage.setItem("toni-theme", theme);
        } catch {
          /* Storage may be disabled. */
        }
      }}
    >
      Paper
      <span />
    </button>
  );
}

export default function Home() {
  const [token, setToken] = useState<string>();
  const [config, setConfig] = useState<Config>();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [revision, refresh] = useState(0);
  const [connection, setConnection] = useState("");
  const [error, setError] = useState("");
  const [book, setBook] = useState<File>();
  const [preview, setPreview] = useState("");
  const [host, setHost] = useState("");
  const [format, setFormat] = useState("m4b");
  const [language, setLanguage] = useState("en");
  const [workers, setWorkers] = useState("1");
  const [preset, setPreset] = useState<{ id: string; version: string }>();
  const [voice, setVoice] = useState<"locked" | "custom" | "saved">("locked");
  const [busy, setBusy] = useState(false);
  const active = jobs.some(
    (j) => j.state === "queued" || j.state === "running",
  );

  useEffect(() => {
    try {
      setToken(sessionStorage.getItem("toni-web-token") ?? "");
    } catch {
      setToken("");
    }
  }, []);
  useEffect(() => {
    if (!config || voice === "locked") return;
    try {
      localStorage.setItem(
        "toni-settings",
        JSON.stringify({
          host,
          language,
          format,
          workers,
          preset: voice === "saved" ? preset : undefined,
        }),
      );
    } catch {
      /* Storage may be disabled. */
    }
  }, [config, voice, host, language, format, workers, preset]);
  const hasActiveJob = useEffectEvent(() => active);

  useEffect(() => {
    if (token === undefined) return;
    const controller = new AbortController();
    const options = { headers: auth(token), signal: controller.signal };
    const pollInterval = 5000;
    let retryDelay = pollInterval;
    let timer: number;
    async function load() {
      let transient = true;
      try {
        if (!config) {
          const response = await fetch("/api/config", options);
          if (!response.ok) throw Error();
          const data: Config = await response.json();
          if (controller.signal.aborted) return;
          setHost((current) =>
            data.hosts.includes(current)
              ? current
              : data.defaultHost || data.hosts[0] || "",
          );
          const last = readSettings();
          if (last && data.hosts.includes(last.host)) setHost(last.host);
          if (!last?.preset) {
            if (
              typeof last?.language === "string" &&
              /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/.test(last.language)
            )
              setLanguage(last.language);
            if (last?.format) setFormat(last.format);
            if (last?.workers) setWorkers(last.workers);
          }
          setConfig(data);
          return;
        }
        const response = await fetch("/api/jobs", options);
        if (!response.ok) {
          transient =
            [408, 429].includes(response.status) || response.status >= 500;
          throw Error();
        }
        const data: { jobs: Job[] } = await response.json();
        if (controller.signal.aborted) return;
        retryDelay = pollInterval;
        setJobs(data.jobs);
        setConnection("");
        if (
          data.jobs.some((j) => j.state === "queued" || j.state === "running")
        )
          timer = window.setTimeout(load, pollInterval);
      } catch {
        if (controller.signal.aborted) return;
        if (config && transient && hasActiveJob()) {
          setConnection("Lost connection. Retrying job updates…");
          timer = window.setTimeout(load, retryDelay);
          retryDelay = Math.min(retryDelay * 2, 30000);
          return;
        }
        setConnection("Could not connect. Check the access token and retry.");
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [token, config, revision]);

  function choose(file?: File) {
    if (!file) return;
    setPreview("");
    if (
      !/\.(txt|pdf)$/i.test(file.name) ||
      !file.size ||
      file.size > (config?.maxUploadMb ?? 100) * 1048576
    ) {
      setBook(undefined);
      setError("Choose a non-empty TXT or PDF within the upload limit.");
      return;
    }
    setError("");
    setBook(file);
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (voice === "locked" || !book || busy || active || !host || !config)
      return;
    const form = new FormData(e.currentTarget);
    form.delete("source");
    form.set("book", book);
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/jobs", {
        method: "POST",
        headers: auth(token ?? ""),
        body: form,
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.error || "Render failed.");
        return;
      }
      setPreview(data.job.preview);
      setJobs((current) => [
        data.job,
        ...current.filter((j) => j.id !== data.job.id),
      ]);
      setBook(undefined);
      refresh((n) => n + 1);
    } catch {
      setError(
        "Could not confirm the render. Refresh recent books before retrying.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <header>
        <b>
          <svg aria-hidden="true" width="32" height="32" viewBox="0 0 32 32">
            <path d="M3 13v6m6-11v16m7-21v26m7-19v12m6-9v6" />
          </svg>
          Toni
        </b>
        <span>Audiobook studio</span>
        <ThemeSwitch />
      </header>
      <details open={!!connection} className="access">
        <summary>Access token</summary>
        <form
          method="post"
          onSubmit={(e) => {
            e.preventDefault();
            const value = String(
              new FormData(e.currentTarget).get("token") ?? "",
            ).trim();
            try {
              sessionStorage.setItem("toni-web-token", value);
            } catch {
              /* Use in-memory access only. */
            }
            setToken(value);
            setConfig(undefined);
            setVoice("locked");
            setJobs([]);
            setConnection("");
            refresh((n) => n + 1);
          }}
        >
          <input
            aria-label="Access token"
            name="token"
            disabled={token === undefined}
            type="password"
            key={token}
            defaultValue={token}
            placeholder="Session token"
          />
          <button disabled={token === undefined || busy}>Connect</button>
        </form>
      </details>
      {connection ? (
        <p role="alert">{connection}</p>
      ) : (
        !config && <p role="status">Connecting to studio…</p>
      )}
      <h1>New recording</h1>
      <form onSubmit={submit}>
        <fieldset disabled={busy || !config} className="desk">
          <section className="panel manuscript">
            <h2>
              <span>01</span>Manuscript
            </h2>
            <label
              className="drop"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (!busy && config) choose(e.dataTransfer.files[0]);
              }}
            >
              <input
                type="file"
                accept=".txt,.pdf"
                aria-label="Choose manuscript"
                onChange={(e) => {
                  choose(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <svg
                aria-hidden="true"
                width="54"
                height="54"
                viewBox="0 0 48 48"
              >
                <path d="M24 14Q14 8 4 11v25q10-3 20 3 10-6 20-3V11q-10-3-20 3v25M10 18l8 1m-8 5 8 1m12-6 8-1m-8 7 8-1" />
              </svg>
              <strong>{book?.name ?? "Drop your manuscript here"}</strong>
              {book
                ? book.size.toLocaleString() + " bytes"
                : "UTF-8 TXT or searchable PDF · Up to " +
                  (config?.maxUploadMb ?? 100) +
                  " MB"}
              <b>{book ? "Replace file" : "Browse files"}</b>
            </label>
            {preview && (
              <details>
                <summary>Preview extracted text</summary>
                <pre>{preview}</pre>
              </details>
            )}
          </section>
          {config && (
            <Narrator
              token={token ?? ""}
              options={config.narratorOptions}
              language={language}
              setVoice={setVoice}
              restore={({ id, updatedAt, language, defaults }, reload) => {
                setPreset({ id, version: updatedAt });
                setLanguage(language);
                const last = reload ? readSettings() : undefined;
                const overrides =
                  last?.preset?.id === id && last?.preset.version === updatedAt
                    ? last
                    : undefined;
                setFormat(overrides?.format ?? defaults.format);
                setWorkers(overrides?.workers ?? String(defaults.workers));
              }}
              models={config.models}
              preview={config.samplePreview}
            />
          )}
          <details className="settings">
            <summary>Render settings</summary>
            <div>
              <label>
                Language
                <input
                  name="language"
                  required
                  readOnly={voice === "saved"}
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                />
              </label>
              <label>
                Host
                <select
                  name="host"
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                >
                  {config?.hosts.map((h) => (
                    <option key={h}>{h}</option>
                  ))}
                </select>
              </label>
              <label>
                Format
                <select
                  name="format"
                  value={format}
                  onChange={(e) => setFormat(e.target.value)}
                >
                  <option value="m4b">M4B · chapters</option>
                  <option value="mp3">MP3</option>
                </select>
              </label>
              <label>
                Workers
                <input
                  type="number"
                  name="workers"
                  min="1"
                  max="4"
                  required
                  value={workers}
                  onChange={(e) => setWorkers(e.target.value)}
                />
              </label>
            </div>
          </details>
        </fieldset>
        {config && !host && (
          <p role="alert">Configure a render machine in hosts.local.json.</p>
        )}
        <div className="bar">
          <div>
            <b>{book?.name ?? "No manuscript selected"}</b>
            <p>
              {language} · {host || "No host"} · {format.toUpperCase()}
            </p>
            {error && <p role="alert">{error}</p>}
          </div>
          <button
            disabled={
              voice === "locked" ||
              !config ||
              !book ||
              !host ||
              busy ||
              active ||
              !!connection
            }
          >
            {busy ? "Preparing…" : active ? "Rendering…" : "Render"}
          </button>
        </div>
      </form>
      <section className="recent">
        <div>
          <h2>Recent books</h2>
          <button onClick={() => refresh((n) => n + 1)}>Refresh</button>
        </div>
        {config && <Books jobs={jobs} token={token ?? ""} />}
      </section>
    </main>
  );
}

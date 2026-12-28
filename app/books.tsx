import { Publish } from "./publish";
type Job = {
  id: string;
  title: string;
  state: "queued" | "running" | "succeeded" | "failed";
  createdAt: string;
  model: string;
  voice: string;
  narrator?: { name: string } | null;
  format: string;
  host: string;
  log: string;
  error?: string;
  downloadable: boolean;
};

export type { Job };
import { useState } from "react";

function CompletedActions({ job, token }: { job: Job; token: string }) {
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const url = `/api/jobs/${encodeURIComponent(job.id)}/download`;
  async function download() {
    setError(false);
    setBusy(true);
    try {
      const response = await fetch(url, {
        headers: { Authorization: "Bearer " + token },
      });
      if (!response.ok) throw Error();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await response.blob());
      link.download = job.title.replace(/\.[^.]+$/, "") + "." + job.format;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const label = "↓ Download " + job.format.toUpperCase();
  return (
    <div>
      {token ? (
        <button disabled={busy} onClick={download}>
          {busy ? "Downloading…" : label}
        </button>
      ) : (
        <a href={url}>{label}</a>
      )}
      {error && <p role="alert">Download failed. Check access and retry.</p>}
    </div>
  );
}
const states = {
  running: "Rendering",
  queued: "Queued",
  failed: "Failed",
  succeeded: "Complete",
};
export function Books({ jobs, token }: { jobs: Job[]; token: string }) {
  return (
    <div aria-live="polite">
      {!jobs.length && <p>Your first render will appear here.</p>}
      {jobs.map((job) => (
        <article key={job.id}>
          <div>
            <h3>{job.title}</h3>
            <p>
              {job.narrator && job.narrator.name + " · "}
              {job.model} · {job.host} ·{" "}
              {new Date(job.createdAt).toLocaleString()}
            </p>
          </div>
          <strong className={job.state}>{states[job.state]}</strong>
          {job.downloadable && <CompletedActions job={job} token={token} />}
          {job.downloadable && job.state === "succeeded" && (
            <Publish job={job} token={token} />
          )}
          {job.error && <p role="alert">{job.error}</p>}
          {job.log && (
            <details>
              <summary>
                {job.state === "running" ? "Recent progress" : "Render log"}
              </summary>
              <pre>{job.log}</pre>
            </details>
          )}
        </article>
      ))}
    </div>
  );
}

import { useEffect, useState, useRef } from "react";
import type { Job } from "./books";

export function Publish({ job, token }: { job: Job; token: string }) {
  const pending = useRef<HTMLParagraphElement>(null);
  const url = "/api/jobs/" + encodeURIComponent(job.id) + "/publish";
  const [status, setStatus] = useState("checking");
  const [error, setError] = useState("");
  const [attempt, recheck] = useState(0);
  const [title, setTitle] = useState(job.title.replace(/\.(txt|pdf)$/i, ""));
  const [author, setAuthor] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    async function check() {
      try {
        const res = await fetch(url, {
          headers: { Authorization: "Bearer " + token },
          signal: controller.signal,
        });
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (res.status === 409) {
          setStatus("conflict");
          setError(data.error || "Publication conflict. Check the shelf.");
        } else if (!res.ok || !data.available) {
          setStatus("offline");
          setError(
            res.status === 401
              ? "Connect with an access token to send to Audiobookshelf."
              : "Audiobookshelf unavailable.",
          );
        } else setStatus(data.published ? "sent" : "ready");
      } catch {
        if (!controller.signal.aborted) {
          setStatus("offline");
          setError("Could not check Audiobookshelf.");
        }
      }
    }
    // Each status request starts a helper process. Check nearby books only.
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          void check();
        }
      },
      { rootMargin: "500px" },
    );
    if (pending.current) observer.observe(pending.current);
    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [url, token, attempt]);
  async function send() {
    setStatus("sending");
    setError("");
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          title: title.trim(),
          author: author.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (res.ok && data.published) {
        setStatus("sent");
        return;
      }
      setError(data.error || "Could not send the book.");
    } catch {
      setError("Could not confirm delivery. Retry with the same details.");
    }
    setStatus("edit");
  }
  if (status === "sent")
    return (
      <strong role="status" className="succeeded">
        ✓ Sent to Audiobookshelf
      </strong>
    );
  if (status === "checking")
    return (
      <p ref={pending} role="status">
        Checking Audiobookshelf…
      </p>
    );
  if (status === "offline" || status === "conflict")
    return (
      <div className="actions">
        <p role={status === "conflict" ? "alert" : "status"}>{error}</p>
        <button
          onClick={() => {
            setStatus("checking");
            setError("");
            recheck(attempt + 1);
          }}
        >
          {status === "conflict" ? "Recheck Audiobookshelf" : "Retry"}
        </button>
      </div>
    );
  if (status === "ready")
    return (
      <button onClick={() => setStatus("edit")}>Send to Audiobookshelf</button>
    );
  const busy = status === "sending";
  return (
    <form
      className="publish"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void send();
      }}
    >
      <h3>Send to Audiobookshelf</h3>
      <label>
        Title
        <input
          autoFocus
          required
          disabled={busy}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        Author
        <input
          placeholder="Unknown Author"
          disabled={busy}
          value={author}
          onChange={(e) => setAuthor(e.target.value)}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <button className="primary" disabled={busy || !title.trim()}>
          {busy ? "Sending…" : error ? "Retry send" : "Send"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setError("");
            setStatus("ready");
          }}
        >
          Cancel
        </button>
        {busy && <progress aria-label="Sending to Audiobookshelf" />}
      </div>
    </form>
  );
}

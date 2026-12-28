import { execFile } from "node:child_process";
import { promisify } from "node:util";

// The POSIX helper owns the directory descriptors and lock for the entire copy.
export async function publication(id: string, metadata?: { title: unknown; author?: unknown }) {
  try {
    const { stdout } = await promisify(execFile)("python3", [
      "-I", "src/web/publish.py", id, JSON.stringify(metadata ?? null),
    ]);
    return JSON.parse(stdout) as { status: number; body: { available: boolean; published: boolean } | { error: string } };
  } catch {
    console.error("Publication helper failed");
    return { status: 503, body: { error: "Publishing unavailable. Try again later." } };
  }
}

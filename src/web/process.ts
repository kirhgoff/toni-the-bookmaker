import { spawn } from "node:child_process";

export function run(command: string, args: string[], options: { timeoutMs?: number } = {}) {
  return new Promise<{ code: number; stderr: string }>((resolvePromise, reject) => {
    let errorText = "";
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"], timeout: options.timeoutMs, killSignal: "SIGKILL" });
    child.stderr.on("data", (chunk: Buffer) => { errorText = (errorText + chunk.toString()).slice(-8000); });
    child.once("error", reject);
    child.once("close", (code) => resolvePromise({ code: code ?? 1, stderr: errorText }));
  });
}

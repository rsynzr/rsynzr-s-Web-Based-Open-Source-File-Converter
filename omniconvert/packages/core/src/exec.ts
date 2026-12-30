import { spawn } from "node:child_process";

/** Runs an engine without a shell, with a clean environment and a hard timeout. */
export function runSandboxed(command: string, args: string[], cwd: string, timeoutMs: number, maxOutput = 4000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      shell: false,
      detached: true, // own process group, so grandchildren die too
      stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: cwd, TMPDIR: cwd, LANG: "C.UTF-8", VIPS_BLOCK_UNTRUSTED: "1", VIPS_CONCURRENCY: "2" },
    });
    let stderr = "";
    let stdout = "";
    child.stdout!.on("data", (d: Buffer) => { stdout = (stdout + d.toString()).slice(0, maxOutput); });
    let timedOut = false;
    child.stderr!.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-4000); });
    const killGroup = () => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ } };
    const timer = setTimeout(() => { timedOut = true; killGroup(); }, timeoutMs);
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      killGroup();
      if (timedOut) reject(new Error("engine timeout"));
      else if (code === 0) resolve(stdout);
      else reject(new Error(`engine failed (${code}): ${stderr}`));
    });
  });
}

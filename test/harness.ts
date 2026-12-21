import { resolve } from "node:path";

const ENTRY = resolve(import.meta.dir, "..", "src", "main.ts");

export interface StdioSession {
  send(message: Record<string, unknown>): void;
  nextResponse(): Promise<Record<string, unknown>>;
  close(): Promise<{ exitCode: number; stderr: string; stdoutLines: string[] }>;
}

export function spawnServer(
  args: string[] = [],
  env: Record<string, string | undefined> = {},
): StdioSession {
  const proc = Bun.spawn(["bun", ENTRY, ...args], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      ...env,
    },
  });

  const decoder = new TextDecoder();
  let stdoutBuffer = "";
  const stdoutLines: string[] = [];
  const queue: string[] = [];
  const waiters: Array<(line: string) => void> = [];
  let stderrText = "";

  const readStdout = (async () => {
    const reader = proc.stdout.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        stdoutBuffer += decoder.decode(value, { stream: true });
        let idx = stdoutBuffer.indexOf("\n");
        while (idx !== -1) {
          const line = stdoutBuffer.slice(0, idx).trim();
          stdoutBuffer = stdoutBuffer.slice(idx + 1);
          if (line.length > 0) {
            stdoutLines.push(line);
            const fn = waiters.shift();
            if (fn) {
              fn(line);
            } else {
              queue.push(line);
            }
          }
          idx = stdoutBuffer.indexOf("\n");
        }
      }
    } finally {
      reader.releaseLock();
    }
  })();

  const readStderr = (async () => {
    stderrText = await new Response(proc.stderr).text();
  })();

  return {
    send(message) {
      proc.stdin.write(`${JSON.stringify(message)}\n`);
    },
    async nextResponse() {
      const line =
        queue.length > 0
          ? (queue.shift() as string)
          : await new Promise<string>((resolveLine, reject) => {
              const timer = setTimeout(
                () => reject(new Error("Timed out waiting for stdio response")),
                5000,
              );
              waiters.push((l) => {
                clearTimeout(timer);
                resolveLine(l);
              });
            });
      return JSON.parse(line) as Record<string, unknown>;
    },
    async close() {
      proc.stdin.end();
      const exitCode = await proc.exited;
      await Promise.all([readStdout, readStderr]);
      return { exitCode, stderr: stderrText, stdoutLines };
    },
  };
}

export async function runCli(
  args: string[] = [],
  env: Record<string, string | undefined> = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", ENTRY, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      ...env,
    },
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

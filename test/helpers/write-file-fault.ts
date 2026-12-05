import type * as FsPromises from "node:fs/promises";
import { rm } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { basename, dirname, join, resolve } from "node:path";

const fsPromises = createRequire(import.meta.url)("node:fs/promises") as typeof FsPromises;

/**
 * Injects a filesystem write error for the atomic temp file of exactly one target path.
 *
 * `writeJsonAtomically` writes `.<name>.<pid>.<uuid>.tmp` next to the target before the
 * rename, so the fault matches that temp-file pattern in the target's directory. The
 * target file itself is never touched, which keeps the "did the previous state survive?"
 * assertions honest. Like `withReadFileFault`, the fault is installed on the shared
 * `fs/promises.writeFile` binding and made visible to `src/storage.ts` through
 * `syncBuiltinESMExports()`, then restored in `finally`.
 */
export async function withWriteFileFault<T>(path: string, code: string, run: () => Promise<T>): Promise<T> {
  const target = resolve(path);
  const dir = dirname(target);
  const tempPrefix = `.${basename(target)}.`;
  const isTargetTempFile = (file: unknown): file is string =>
    typeof file === "string" &&
    dirname(resolve(file)) === dir &&
    basename(file).startsWith(tempPrefix) &&
    basename(file).endsWith(".tmp");
  const original = fsPromises.writeFile;
  fsPromises.writeFile = (async (file: unknown, ...rest: unknown[]) => {
    if (isTargetTempFile(file)) throw createWriteFault(code, file);
    return (original as unknown as (...args: unknown[]) => Promise<unknown>)(file, ...rest);
  }) as unknown as typeof FsPromises.writeFile;
  syncBuiltinESMExports();
  try {
    // Prove the injection reaches the same module instance `writeLedger` imports from, so a
    // silently unpatched writeFile cannot make the assertions below pass for the wrong reason.
    const probe = join(dir, `${tempPrefix}fault-probe.tmp`);
    try {
      await fsPromises.writeFile(probe, "", "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === code) return await run();
      throw error;
    }
    await rm(probe, { force: true });
    throw new Error(`writeFile fault injection for ${target} did not take effect (expected ${code})`);
  } finally {
    fsPromises.writeFile = original;
    syncBuiltinESMExports();
  }
}

/** Builds a Node-shaped errno error, so callers can assert on `error.code` like real fs failures. */
export function createWriteFault(code: string, path: string): NodeJS.ErrnoException {
  const error = new Error(`${code}: injected write failure, open '${path}'`) as NodeJS.ErrnoException;
  error.code = code;
  error.errno = -1;
  error.syscall = "open";
  error.path = path;
  return error;
}

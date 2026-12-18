/**
 * Cloudflare Workers. Two things differ from a Node.js process: work ends with the answer unless it was handed to
 * `waitUntil`, and what one request started, such as a timer or a fetch, another can't wait for.
 */
export const onCloudflare = (): boolean => typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";

type WaitUntil = (work: Promise<unknown>) => void;

/** `waitUntil` of whichever request is running. Found at run time, because importing it would break every other bundler. */
export function cloudflareBackground(): ((task: () => Promise<void>) => void) | undefined {
  try {
    const find = (process as unknown as { getBuiltinModule?: (id: string) => { waitUntil?: WaitUntil } | undefined }).getBuiltinModule;
    const waitUntil = find?.("cloudflare:workers")?.waitUntil;
    if (typeof waitUntil !== "function") return undefined;
    return (task) => {
      const work = task();
      work.catch(() => {});
      waitUntil(work);
    };
  } catch {
    return undefined;
  }
}

import { throwIfAborted } from "./abort";

// A response can outlive its original fetch, including when supplied by a cache.
export async function* readFileChunks(body: ReadableStream<Uint8Array>, signal?: AbortSignal) {
  const reader = body.getReader();
  let finished = false;
  const cancel = (reason: unknown) => {
    finished = true;
    void reader.cancel(reason).catch(() => {});
  };
  const onAbort = () => cancel(signal?.reason);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      throwIfAborted(signal);
      if (done) {
        finished = true;
        return;
      }
      if (value.length > 0) {
        yield value;
      }
    }
  } catch (error) {
    if (!finished) {
      cancel(error);
    }
    throwIfAborted(signal);
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (!finished) {
      cancel(undefined);
    }
    reader.releaseLock();
  }
}

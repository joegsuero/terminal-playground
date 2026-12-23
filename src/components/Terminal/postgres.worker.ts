/** The worker PostgreSQL runs in, so that a long query does not stop the page. */
import { Parts, startPglite } from "@/lib/pg/pglite";
import { Backend, LoadError, StartOptions } from "@/lib/pg/server";

/** What the page asks for. The first one is always `start`. */
export type Ask = { start: StartOptions; parts: Parts } | { exec: Uint8Array } | { dump: true };
/** One answer for each, in the same order. */
export type Reply = { done: Uint8Array | Blob | null } | { failed: string; load: boolean };

let backend: Backend;

const answer = async (ask: Ask) => {
  if ("start" in ask) {
    backend = await startPglite(ask.start, ask.parts);
    return null;
  }
  return "exec" in ask ? backend.exec(ask.exec) : backend.dump();
};

let queue: Promise<void> = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<Ask>) => {
  queue = queue.then(async () => {
    const reply: Reply = await answer(data).then(
      (done) => ({ done }),
      (e) => ({ failed: String(e?.message ?? e), load: e instanceof LoadError })
    );
    self.postMessage(reply);
  });
};

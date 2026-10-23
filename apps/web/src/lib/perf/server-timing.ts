import "server-only";

import { formatServerTiming, type ServerSplit } from "@identipet/domain";

/**
 * The server's own half of a retrieval, for scan performance.
 *
 * A device times a request end to end; it cannot tell how much of that was
 * the network and how much was this server. So the routes that serve the
 * measured requests time themselves too and say so in a standard
 * `Server-Timing` header (`app;dur=…, db;dur=…`):
 *
 *   * `app` — the whole time this handler ran, from its first line until the
 *     response was built.
 *   * `db`  — the part of that spent waiting on Supabase. That is the query
 *     AND the hop from this server to the database; Supabase does not report
 *     its own internal time, so the two cannot be told apart from here.
 *
 * The device subtracts `app` from its own total to get the network. Each side
 * measures its own durations on its own monotonic clock; no clocks are ever
 * compared.
 *
 * Wrap only what waits on the database. Parallel queries are wrapped as one
 * `Promise.all`, so overlapping waits are counted once, as wall time.
 */
export class ServerTiming {
  private readonly started = performance.now();
  private dbMs = 0;

  /** Await `work`, counting the wait as database time. */
  async db<T>(work: Promise<T>): Promise<T> {
    const start = performance.now();
    try {
      return await work;
    } finally {
      this.dbMs += performance.now() - start;
    }
  }

  /** The split so far: total handler time and database time. */
  split(): ServerSplit {
    return {
      serverMs: Math.round((performance.now() - this.started) * 100) / 100,
      dbMs: Math.round(this.dbMs * 100) / 100,
    };
  }

  /** Stamp the header on a response (and let other code read it). */
  apply<R extends Response>(response: R): R {
    try {
      response.headers.set("Server-Timing", formatServerTiming(this.split()));
    } catch {
      // An immutable response: the timing is lost, the answer is not.
    }
    return response;
  }
}

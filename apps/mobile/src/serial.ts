/**
 * Serialise read-modify-write access to one stored queue.
 *
 * Both field queues — the sync outbox and the photograph queue — are a list in
 * one AsyncStorage key, mutated by reading it, changing it, and writing it
 * back. AsyncStorage has no compare-and-swap, so the last writer wins with
 * whatever list it happened to be holding. Two of those interleaving means one
 * writes a snapshot taken before the other's change, and that change is gone:
 * no error, no retry, nothing in the queue to show it was ever there.
 *
 * That is not hypothetical. `useOutbox` drains on reconnect, on return to
 * foreground, and every fifteen seconds for as long as the app is open and
 * online, while the person holding the phone carries on capturing. Both drains
 * used to hold their list across the network and write it back afterwards, so
 * anything captured during the request was erased by the drain that finished
 * after it. A capture that reached durable storage and then vanished is the one
 * failure those modules exist to prevent.
 *
 * ## Why this is shared rather than written twice
 *
 * It is a concurrency primitive, and two hand-written copies drift. This
 * session found a defect that was exactly that: a screen ported from the web
 * app, keeping the comparison and losing the line that made it true. A second
 * copy of this would be the same setup.
 *
 * ## The lock is never held across the network
 *
 * Callers read, release, do their request, and come back through `mutate` to
 * apply the answers — matching by id, since the list may have grown or shrunk
 * meanwhile. Holding it across the request would satisfy every "nothing is
 * lost" test and make the app worse: a capture at a doorstep would block until
 * a server that may never answer times out. Durable first, network second.
 */
export function serialise<Item>(
  read: () => Promise<Item[]>,
  write: (items: Item[]) => Promise<void>,
): <T>(change: (items: Item[]) => T | Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();

  return function mutate<T>(change: (items: Item[]) => T | Promise<T>): Promise<T> {
    const run = tail.then(async () => {
      const items = await read();
      const result = await change(items);
      await write(items);
      return result;
    });

    /*
      The tail must never carry a rejection, or one failed mutation refuses
      every later one for the life of the process — a queue that stops
      accepting captures because a single write failed. The caller still sees
      its own error; this only stops it becoming everybody's.
    */
    tail = run.then(
      () => undefined,
      () => undefined,
    );

    return run;
  };
}

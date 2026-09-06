import { describe, expect, it } from "vitest";
import { serialise } from "../src/serial";

/**
 * The primitive both field queues now depend on.
 *
 * It is tested directly as well as through them because it is a concurrency
 * primitive: the outbox and the photograph queue each assert their own loss
 * case, but neither would notice if this started applying changes out of order
 * or wedged itself after a failure. A shared lock that stops working stops both
 * queues at once, on a phone, in the field.
 */

/** A store with a real await on both sides, which is where the race lives. */
function store<T>(initial: T[] = []) {
  let saved = JSON.stringify(initial);
  return {
    read: async () => {
      await Promise.resolve();
      return JSON.parse(saved) as T[];
    },
    write: async (items: T[]) => {
      await Promise.resolve();
      saved = JSON.stringify(items);
    },
    get current() {
      return JSON.parse(saved) as T[];
    },
  };
}

describe("serialised mutation", () => {
  it("does not let one change overwrite another", async () => {
    /*
      The defect this exists for, at its smallest. Both callers read, both
      change, both write. Unserialised, the second write is a snapshot taken
      before the first change and that change is gone -- silently, since
      neither caller sees an error.
    */
    const s = store<number>();
    const mutate = serialise(s.read, s.write);

    await Promise.all([mutate((n) => n.push(1)), mutate((n) => n.push(2))]);

    expect(s.current).toEqual([1, 2]);
  });

  it("applies changes in the order they were requested", async () => {
    // Capture order is meaningful in both queues: an animal queued after its
    // household must be sent after it.
    const s = store<string>();
    const mutate = serialise(s.read, s.write);

    await Promise.all(["a", "b", "c", "d"].map((v) => mutate((items) => items.push(v))));

    expect(s.current).toEqual(["a", "b", "c", "d"]);
  });

  it("returns what the change returned", async () => {
    const s = store<number>();
    const mutate = serialise(s.read, s.write);

    expect(await mutate((n) => n.push(7))).toBe(1);
  });

  it("gives a failure to the caller that caused it", async () => {
    const s = store<number>();
    const mutate = serialise(s.read, s.write);

    await expect(
      mutate(() => {
        throw new Error("storage full");
      }),
    ).rejects.toThrow("storage full");
  });

  it("keeps accepting work after one change throws", async () => {
    /*
      The tail must not carry the rejection forward. If it did, a single failed
      write would refuse every later mutation for the life of the process -- a
      queue that stops accepting captures, at a doorstep, with no way back
      short of restarting the app.
    */
    const s = store<number>();
    const mutate = serialise(s.read, s.write);

    await mutate((n) => n.push(1));
    await expect(
      mutate(() => {
        throw new Error("nope");
      }),
    ).rejects.toThrow();
    await mutate((n) => n.push(2));

    expect(s.current).toEqual([1, 2]);
  });

  it("keeps two queues independent", async () => {
    // Each call to `serialise` owns its own tail. Sharing one would make a slow
    // photograph upload hold up a household capture for no reason.
    const a = store<string>();
    const b = store<string>();
    const mutateA = serialise(a.read, a.write);
    const mutateB = serialise(b.read, b.write);

    await Promise.all([mutateA((i) => i.push("owner")), mutateB((i) => i.push("photo"))]);

    expect(a.current).toEqual(["owner"]);
    expect(b.current).toEqual(["photo"]);
  });
});

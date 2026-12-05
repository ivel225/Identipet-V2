import { beforeEach, describe, expect, it, vi } from "vitest";
import { testCipher } from "./helpers/offline";

/**
 * The photograph queue.
 *
 * A picture is taken at a doorstep against an animal that has no server id and
 * will not have one for hours. Three things have to hold:
 *
 *   1. It waits for its animal rather than failing. "Not yet" is not an error.
 *   2. It is not dropped when the upload fails.
 *   3. Once it is on the server, the copy on the phone goes. A photograph of
 *      someone's household should not linger on a field device.
 */

const storage = new Map<string, string>();

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
  },
}));

let uuidCounter = 0;
vi.mock("expo-crypto", () => ({ randomUUID: () => `ph-${++uuidCounter}` }));
const manip = vi.hoisted(() => ({
  resized: [] as unknown[],
  saved: [] as unknown[],
  fail: false,
}));
vi.mock("expo-image-manipulator", () => ({
  SaveFormat: { JPEG: "jpeg" },
  ImageManipulator: {
    manipulate: (uri: string) => ({
      resize(size: unknown) {
        manip.resized.push(size);
        return this;
      },
      async renderAsync() {
        if (manip.fail) throw new Error("no decoder");
        return {
          async saveAsync(options: unknown) {
            manip.saved.push(options);
            return { uri };
          },
        };
      },
    }),
  },
}));
vi.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: async () => ({ granted: true }),
  requestMediaLibraryPermissionsAsync: async () => ({ granted: true }),
  launchCameraAsync: async () => ({ canceled: true, assets: null }),
  launchImageLibraryAsync: async () => ({ canceled: true, assets: null }),
}));

/** A filesystem that exists only as a Map, so deletion is observable. */
const files = new Map<string, Uint8Array>();

vi.mock("expo-file-system", () => {
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = parts.map((p) => (typeof p === "string" ? p : "cache")).join("/");
    }
    get exists() {
      return files.has(this.uri);
    }
    create() {
      if (!files.has(this.uri)) files.set(this.uri, new Uint8Array());
    }
    write(bytes: Uint8Array) {
      files.set(this.uri, bytes);
    }
    async bytes() {
      return files.get(this.uri) ?? new Uint8Array();
    }
    delete() {
      files.delete(this.uri);
    }
  }
  return { File, Paths: { cache: "cache" } };
});

// The shared queues are sealed (sealed-list.ts); a transparent cipher stands in.
(await import("../src/vault")).setCipher(testCipher());

const { drainPhotos, enqueuePhoto, pendingPhotoCount, referencedPetOperations } =
  await import("../src/photos");

const OPTIONS = { baseUrl: "http://localhost:3000", role: "field_personnel" as const };
const URI = "cache/identipet-photos/a.jpeg";

async function queueOne(petOp = "pet-op-1") {
  files.set(URI, Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]));
  await enqueuePhoto({ petClientOperationId: petOp, fileUri: URI, byteLength: 4 });
}

function respond(status: number) {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
  })) as unknown as typeof fetch;
}

beforeEach(() => {
  storage.clear();
  files.clear();
  uuidCounter = 0;
  vi.restoreAllMocks();
});

describe("waiting for the animal", () => {
  it("does not upload while the animal has no server id", async () => {
    await queueOne();
    const fetchMock = respond(201);
    vi.stubGlobal("fetch", fetchMock);

    const result = await drainPhotos({ ...OPTIONS, resolvePetId: () => undefined });

    // Not an error. The animal simply has not synced yet.
    expect(result).toEqual({ uploaded: 0, waiting: 1, failed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await pendingPhotoCount()).toBe(1);
  });

  it("uploads once the animal has one, to that animal", async () => {
    await queueOne("pet-op-7");
    const fetchMock = respond(201);
    vi.stubGlobal("fetch", fetchMock);

    const result = await drainPhotos({
      ...OPTIONS,
      resolvePetId: (op) => (op === "pet-op-7" ? "server-pet-7" : undefined),
    });

    expect(result.uploaded).toBe(1);
    const [url] = (fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("http://localhost:3000/api/pets/server-pet-7/photo");
  });
});

describe("after a successful upload", () => {
  it("forgets the copy on the phone", async () => {
    await queueOne();
    vi.stubGlobal("fetch", respond(201));

    await drainPhotos({ ...OPTIONS, resolvePetId: () => "server-1" });

    // A photograph of someone's household should not linger on a field device
    // once the office has it.
    expect(files.has(URI)).toBe(false);
    expect(await pendingPhotoCount()).toBe(0);
  });
});

describe("nothing is dropped on failure", () => {
  it("keeps the photograph and its file when the network fails", async () => {
    await queueOne();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );

    await drainPhotos({ ...OPTIONS, resolvePetId: () => "server-1" });

    expect(await pendingPhotoCount()).toBe(1);
    expect(files.has(URI)).toBe(true);
  });

  it("backs off rather than retrying immediately", async () => {
    await queueOne();
    vi.stubGlobal("fetch", respond(503));
    await drainPhotos({ ...OPTIONS, resolvePetId: () => "server-1" });

    const second = respond(201);
    vi.stubGlobal("fetch", second);
    await drainPhotos({ ...OPTIONS, resolvePetId: () => "server-1" });

    expect(second).not.toHaveBeenCalled();
    expect(await pendingPhotoCount()).toBe(1);
  });

  it("stops retrying a file the server refuses outright", async () => {
    await queueOne();
    vi.stubGlobal("fetch", respond(400));

    const result = await drainPhotos({ ...OPTIONS, resolvePetId: () => "server-1" });

    // The same bytes will be refused identically forever. Retrying would hide
    // the reason behind an endless queue.
    expect(result.failed).toBe(1);
    expect(await pendingPhotoCount()).toBe(1);
  });

  it("really stops — a second drain does not send it again", async () => {
    /*
      The test above asserted the outcome of ONE drain and called that
      "stops retrying". It did not stop: the refusal set the status and left
      `nextAttemptAt` where it was, so the item came due again on the very next
      drain and was re-uploaded on every one after that — spending a field
      worker's mobile data to be told the same thing forever.

      A count after a single pass cannot tell "stopped" from "about to do it
      again". Only a second pass can.
    */
    await queueOne();
    vi.stubGlobal("fetch", respond(400));
    await drainPhotos({ ...OPTIONS, resolvePetId: () => "server-1" });

    const second = respond(400);
    vi.stubGlobal("fetch", second);
    await drainPhotos({ ...OPTIONS, resolvePetId: () => "server-1" });

    expect(second).not.toHaveBeenCalled();
  });

  it("does not blame the office when the phone is simply signed out", async () => {
    /*
      401 and 403 mean the session lapsed or the role changed — this endpoint
      returns both — and neither says anything about the photograph. Filing
      them as a refusal gave up on a picture that would upload fine after
      signing in again, which across a day of field capture is an afternoon of
      animals with no photographs, each labelled as though the office had
      rejected it.
    */
    for (const status of [401, 403, 429]) {
      storage.clear();
      files.clear();
      await queueOne();
      vi.stubGlobal("fetch", respond(status));

      const result = await drainPhotos({ ...OPTIONS, resolvePetId: () => "server-1" });

      expect(result.failed).toBe(0);
      expect(await pendingPhotoCount()).toBe(1);
    }
  });

  it("sends it once the session is back", async () => {
    // The half that matters to the person holding the phone: the picture is
    // still there, and signing in again is all it needed.
    await queueOne();
    vi.stubGlobal("fetch", respond(401));
    await drainPhotos({ ...OPTIONS, resolvePetId: () => "server-1" });

    // Past the backoff the refusal set.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60_000);
    const afterSignIn = respond(201);
    vi.stubGlobal("fetch", afterSignIn);

    const result = await drainPhotos({ ...OPTIONS, resolvePetId: () => "server-1" });

    expect(afterSignIn).toHaveBeenCalled();
    expect(result.uploaded).toBe(1);
  });

  it("gives up on a file the device no longer has", async () => {
    await queueOne();
    files.delete(URI);
    const fetchMock = respond(201);
    vi.stubGlobal("fetch", fetchMock);

    const result = await drainPhotos({ ...OPTIONS, resolvePetId: () => "server-1" });

    expect(result.failed).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("what the sync queue must not tidy away", () => {
  it("names the pet operations a waiting photograph still needs", async () => {
    await queueOne("pet-op-3");
    expect([...(await referencedPetOperations())]).toEqual(["pet-op-3"]);
  });

  it("names nothing once the photograph has uploaded", async () => {
    await queueOne("pet-op-3");
    vi.stubGlobal("fetch", respond(201));
    await drainPhotos({ ...OPTIONS, resolvePetId: () => "server-1" });

    expect([...(await referencedPetOperations())]).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Photographs taken while the queue is uploading
// ---------------------------------------------------------------------------

describe("a photograph taken while the queue is uploading", () => {
  /*
    The same defect as the outbox's, through a wider window.

    That drain makes one JSON request; this one uploads FILES — a round trip
    per photograph — so a backlog draining over a municipal connection holds
    its snapshot for as long as that takes. `enqueuePhoto` is called from the
    capture screen the moment the next animal is photographed, squarely inside
    it, and the drain then wrote back the list it had read before any of the
    uploads began.

    Worse than the outbox's in consequence, too. A lost sync operation can in
    principle be re-captured from the paperwork; a lost photograph cannot be
    recovered at all, because the animal has gone.
  */
  it("is still queued when the upload finishes", async () => {
    await queueOne("pet-op-1");

    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let started = false;

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        started = true;
        await held;
        return { ok: true, status: 201, json: async () => ({}) };
      }) as unknown as typeof fetch,
    );

    const inFlight = drainPhotos({ ...OPTIONS, resolvePetId: () => "server-1" });
    for (let i = 0; i < 50 && !started; i += 1) await Promise.resolve();

    // The next animal is photographed while the first is still uploading.
    await queueOne("pet-op-2");

    release();
    await inFlight;

    // The uploaded one is dropped, as it always was. The new one must remain.
    expect(await pendingPhotoCount()).toBe(1);
    expect([...(await referencedPetOperations())]).toEqual(["pet-op-2"]);
  });

  it("is not made to wait for that upload before it is saved", async () => {
    /*
      The counterfactual for the fix rather than the bug. Serialising the whole
      drain, uploads included, would pass the test above and be worse: taking a
      photograph would block until a backlog finished sending. Durable first,
      network second.
    */
    await queueOne("pet-op-1");

    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let started = false;

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        started = true;
        await held;
        return { ok: true, status: 201, json: async () => ({}) };
      }) as unknown as typeof fetch,
    );

    const inFlight = drainPhotos({ ...OPTIONS, resolvePetId: () => "server-1" });
    for (let i = 0; i < 50 && !started; i += 1) await Promise.resolve();

    await queueOne("pet-op-2");
    // Durable while the upload is STILL outstanding.
    expect(await pendingPhotoCount()).toBe(2);

    release();
    await inFlight;
  });
});

describe("Sync now and photograph retry times", () => {
  async function queueAt(uri: string, petId: string) {
    files.set(uri, Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]));
    await enqueuePhoto({ petId, fileUri: uri, byteLength: 4 });
  }

  it("retryNow sends a photograph waiting after a server failure before its retry time", async () => {
    await queueAt("cache/identipet-photos/r1.jpeg", "pet-r1");
    vi.stubGlobal("fetch", respond(503));
    await drainPhotos({ ...OPTIONS, resolvePetId: () => undefined });

    const ok = respond(200);
    vi.stubGlobal("fetch", ok);
    await drainPhotos({ ...OPTIONS, resolvePetId: () => undefined });
    expect(ok).not.toHaveBeenCalled(); // an ordinary sync still waits

    await drainPhotos({ ...OPTIONS, resolvePetId: () => undefined, retryNow: true });
    expect(ok).toHaveBeenCalledTimes(1);
    expect(await pendingPhotoCount()).toBe(0);
  });

  it("keeps a wait the server asked for (429), and skips no other wait while it runs", async () => {
    await queueAt("cache/identipet-photos/r2.jpeg", "pet-r2");
    vi.stubGlobal("fetch", respond(429));
    await drainPhotos({ ...OPTIONS, resolvePetId: () => undefined });
    await queueAt("cache/identipet-photos/r3.jpeg", "pet-r3");
    vi.stubGlobal("fetch", respond(503));
    await drainPhotos({ ...OPTIONS, resolvePetId: () => undefined });

    const ok = respond(200);
    vi.stubGlobal("fetch", ok);
    await drainPhotos({ ...OPTIONS, resolvePetId: () => undefined, retryNow: true });
    expect(ok).not.toHaveBeenCalled();
  });

  it("after one upload goes through, sends the ones still waiting at once", async () => {
    await queueAt("cache/identipet-photos/r4.jpeg", "pet-r4");
    vi.stubGlobal("fetch", respond(503));
    await drainPhotos({ ...OPTIONS, resolvePetId: () => undefined });
    await queueAt("cache/identipet-photos/r5.jpeg", "pet-r5");

    const ok = respond(200);
    vi.stubGlobal("fetch", ok);
    await drainPhotos({ ...OPTIONS, resolvePetId: () => undefined });
    expect(ok).toHaveBeenCalledTimes(2);
    expect(await pendingPhotoCount()).toBe(0);
  });
});

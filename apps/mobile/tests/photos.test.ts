import { beforeEach, describe, expect, it, vi } from "vitest";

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

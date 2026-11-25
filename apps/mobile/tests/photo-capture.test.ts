import { beforeEach, describe, expect, it, vi } from "vitest";

const files = new Map<string, Uint8Array>();
const folders = new Set<string>();
const pickerOptions: unknown[] = [];
let rejectSanitise = false;

vi.mock("expo-file-system", () => {
  const join = (parts: unknown[]) =>
    parts.map((p) => (typeof p === "string" ? p : (p as { uri: string }).uri)).join("/");

  class Directory {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return folders.has(this.uri);
    }
    create() {
      if (files.has(this.uri)) throw new Error("A file is in the way");
      folders.add(this.uri);
    }
  }

  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return files.has(this.uri);
    }
    create() {
      const parent = this.uri.slice(0, this.uri.lastIndexOf("/"));
      if (parent !== "cache" && !folders.has(parent)) throw new Error("No such folder");
      files.set(this.uri, new Uint8Array());
    }
    write(bytes: Uint8Array) {
      files.set(this.uri, bytes);
    }
    async bytes() {
      return files.get(this.uri) ?? Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
    }
    delete() {
      files.delete(this.uri);
    }
  }

  return {
    File,
    Directory,
    Paths: {
      cache: "cache",
      info: (uri: string) => ({
        exists: files.has(uri) || folders.has(uri),
        isDirectory: folders.has(uri) ? true : files.has(uri) ? false : null,
      }),
    },
  };
});
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => undefined },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "photo-1" }));
const manip = vi.hoisted(() => ({
  resized: [] as unknown[],
  saved: [] as unknown[],
  fail: false,
}));
vi.mock("expo-image-manipulator", () => ({
  SaveFormat: { JPEG: "jpeg" },
  ImageManipulator: {
    manipulate: () => ({
      resize(size: unknown) {
        manip.resized.push(size);
        return this;
      },
      async renderAsync() {
        if (manip.fail) throw new Error("no decoder");
        return {
          async saveAsync(options: unknown) {
            manip.saved.push(options);
            const manipUri = "cache/ImageManipulator/resized.jpg";
            files.set(manipUri, Uint8Array.from([0xff, 0xd8, 0x01, 0xff, 0xd9]));
            return { uri: manipUri };
          },
        };
      },
    }),
  },
}));
vi.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: async () => ({ granted: true }),
  requestMediaLibraryPermissionsAsync: async () => ({ granted: true }),
  launchCameraAsync: async (opts: unknown) => {
    pickerOptions.push(opts);
    files.set("cache/ImagePicker/shot.jpg", Uint8Array.from([0xff, 0xd8, 0x99, 0xff, 0xd9]));
    return {
      canceled: false,
      assets: [{ uri: "cache/ImagePicker/shot.jpg", width: 4000, height: 3000 }],
    };
  },
  launchImageLibraryAsync: async (opts: unknown) => {
    pickerOptions.push(opts);
    files.set("cache/ImagePicker/picked.jpg", Uint8Array.from([0xff, 0xd8, 0x88, 0xff, 0xd9]));
    return { canceled: false, assets: [{ uri: "cache/ImagePicker/picked.jpg" }] };
  },
}));
vi.mock("@identipet/domain", async (actual) => ({
  ...(await actual<object>()),
  sanitiseImage: (bytes: Uint8Array) =>
    rejectSanitise
      ? { ok: false, reason: "Unreadable image." }
      : { ok: true, bytes, format: "jpeg", strippedSegments: 0 },
}));

const { capturePhoto } = await import("../src/photos");

beforeEach(() => {
  files.clear();
  folders.clear();
  pickerOptions.length = 0;
  rejectSanitise = false;
  manip.resized.length = 0;
  manip.saved.length = 0;
  manip.fail = false;
});

describe("taking a photograph", () => {
  it("saves it inside a photographs folder it creates", async () => {
    const result = await capturePhoto("camera");

    expect(result.ok).toBe(true);
    expect(folders.has("cache/identipet-photos")).toBe(true);
    expect(files.has("cache/identipet-photos/photo-1.jpeg")).toBe(true);
  });

  it("recovers a phone where an earlier build left a FILE in the folder's place", async () => {
    files.set("cache/identipet-photos", new Uint8Array());

    const result = await capturePhoto("camera");

    expect(result.ok).toBe(true);
    expect(folders.has("cache/identipet-photos")).toBe(true);
    expect(files.has("cache/identipet-photos/photo-1.jpeg")).toBe(true);
  });

  it("never deletes a real folder that is already there", async () => {
    folders.add("cache/identipet-photos");
    files.set("cache/identipet-photos/earlier.jpeg", Uint8Array.from([1]));

    await capturePhoto("camera");

    expect(files.has("cache/identipet-photos/earlier.jpeg")).toBe(true);
  });
});

describe("resizing and cache cleanup on capture (audit item 4)", () => {
  it("requests quality 1 from the picker and encodes JPEG once at 0.7", async () => {
    const result = await capturePhoto("camera");
    expect(result.ok).toBe(true);
    expect(pickerOptions[0]).toMatchObject({ quality: 1, exif: false });
    expect(manip.resized).toEqual([{ width: 1280 }]);
    expect(manip.saved).toEqual([{ compress: 0.7, format: "jpeg" }]);
  });

  it("deletes both ImagePicker and ImageManipulator cache files after writing the stripped copy", async () => {
    const result = await capturePhoto("camera");
    expect(result.ok).toBe(true);
    expect(files.has("cache/ImagePicker/shot.jpg")).toBe(false);
    expect(files.has("cache/ImageManipulator/resized.jpg")).toBe(false);
    expect(files.has("cache/identipet-photos/photo-1.jpeg")).toBe(true);
  });

  it("still deletes temporary cache files when sanitisation refuses the image", async () => {
    rejectSanitise = true;
    const result = await capturePhoto("camera");
    expect(result).toEqual({ ok: false, reason: "Unreadable image." });
    expect(files.has("cache/ImagePicker/shot.jpg")).toBe(false);
    expect(files.has("cache/ImageManipulator/resized.jpg")).toBe(false);
  });

  it("keeps the original photograph if the phone cannot resize it, and still removes the picker copy", async () => {
    manip.fail = true;
    const result = await capturePhoto("camera");
    expect(result.ok).toBe(true);
    expect(files.has("cache/ImagePicker/shot.jpg")).toBe(false);
    expect(files.has("cache/identipet-photos/photo-1.jpeg")).toBe(true);
  });
});

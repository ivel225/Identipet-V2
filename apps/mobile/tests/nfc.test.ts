import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The parts of NFC reading that are this project's, not the library's.
 *
 * `react-native-nfc-manager` reaches into React Native, which vitest cannot
 * parse, so the module is mocked. The mock implements `Ndef.isType` and the two
 * decoders the way the real library documents them — faithfully enough that the
 * behaviour under test is the iteration, the ordering and the error handling in
 * `nfc.ts`, which is where a defect would actually be.
 *
 * What this therefore does NOT prove: that a real NTAG215 decodes. Nothing here
 * has touched hardware, and no test in this file should ever be cited as
 * evidence that it has.
 */

const TNF_WELL_KNOWN = 0x01 as const;

/**
 * A tag somebody is holding against a phone, as state a test can set.
 *
 * The mock's `default` used to be `{}`, which made the WRITE path unreachable
 * from any test — and that is where both of the defects this file now covers
 * were living. Held in `vi.hoisted` so the module mock, which is hoisted above
 * everything, can close over it.
 */
const tag = vi.hoisted(() => ({
  /** What the tag already carries when it is presented. */
  holds: null as string | null,
  lockThrows: false,
  locks: 0,
  writes: 0,
  /** Every reader-mode registration the app asked for. */
  registrations: [] as { isReaderModeEnabled?: boolean; readerModeFlags?: number }[],
  /** The listener for taps that arrive with no scan in progress. */
  listeners: {} as Record<string, (tag: unknown) => void>,
  /** Thrown while waiting for a tag: what Cancel does before any tag is held. */
  requestThrows: null as unknown,
  /** Thrown by the read-back after the write went out. */
  readBackThrows: null as unknown,
  preReadThrows: null as unknown,
  cachedMissing: false,
  cachedOverride: undefined as string | undefined,
  liveOverride: undefined as unknown,
  techTypes: undefined as string[] | undefined,
  maxSize: undefined as number | undefined,
  chipMemory: null as number[] | null,
  keepChipMemoryBlank: false,
  staleEmptyReadBack: false,
  connectedTech: "Ndef" as string | null,
  techSwitches: [] as string[],
  writeOptions: [] as unknown[],
  postWriteOverride: undefined as unknown,
}));

/** The library's error classes. Android rejects a cancel with an empty-message UserCancel. */
const nfcErrors = vi.hoisted(() => {
  class NfcErrorBase extends Error {}
  class UserCancel extends NfcErrorBase {}
  class SessionInvalidated extends NfcErrorBase {}
  class TagConnectionLost extends NfcErrorBase {}
  return { NfcErrorBase, UserCancel, SessionInvalidated, TagConnectionLost };
});

vi.mock("react-native", () => ({ Platform: { OS: "android" } }));

vi.mock("react-native-nfc-manager", () => {
  const decodeText = (data: Uint8Array) => {
    /*
      An NDEF text record's payload is a status byte, then a language code of
      the length its low bits give, then the text. Reproduced here because
      getting it wrong is the difference between reading a token and reading
      "en" plus a token.
    */
    const langLength = data[0] & 0x3f;
    return new TextDecoder().decode(data.slice(1 + langLength));
  };

  const message = (text: string | null) =>
    text === null
      ? undefined
      : {
          ndefMessage: [
            {
              tnf: TNF_WELL_KNOWN,
              type: [0x54],
              payload: [2, 101, 110, ...new TextEncoder().encode(text)],
            },
          ],
        };

  const encodeType2TextTlv = (text: string): number[] => {
    const payload = [2, 101, 110, ...new TextEncoder().encode(text)];
    const record = [0xd1, 0x01, payload.length, 0x54, ...payload];
    return [0x03, record.length, ...record, 0xfe];
  };

  return {
    default: {
      start: async () => undefined,
      isSupported: async () => true,
      setEventListener: (name: string, callback: (tag: unknown) => void) => {
        tag.listeners[name] = callback;
      },
      registerTagEvent: async (options: {
        isReaderModeEnabled?: boolean;
        readerModeFlags?: number;
      }) => {
        tag.registrations.push(options);
      },
      requestTechnology: async () => {
        if (tag.requestThrows) throw tag.requestThrows;
      },
      cancelTechnologyRequest: async () => undefined,
      close: async () => {
        tag.connectedTech = null;
        tag.techSwitches.push("close");
      },
      connect: async (techs: string[]) => {
        tag.connectedTech = techs[0] ?? null;
        tag.techSwitches.push(`connect:${techs[0] ?? ""}`);
      },
      getTag: async () => ({
        ...(tag.cachedMissing ? {} : (message(tag.cachedOverride ?? tag.holds) ?? {})),
        ...(tag.techTypes ? { techTypes: tag.techTypes } : {}),
        ...(tag.maxSize !== undefined ? { maxSize: tag.maxSize } : {}),
      }),
      mifareUltralightHandlerAndroid: {
        mifareUltralightReadPages: async (page: number) => {
          if (tag.connectedTech !== "MifareUltralight") {
            throw new Error("MifareUltralight not connected");
          }
          const start = (page - 4) * 4;
          return Array.from({ length: 16 }, (_, idx) => {
            const pos = start + idx;
            return tag.chipMemory && pos >= 0 && pos < tag.chipMemory.length
              ? tag.chipMemory[pos]!
              : 0x00;
          });
        },
      },
      ndefHandler: {
        writeNdefMessage: async (bytes: { text: string }[], options?: unknown) => {
          tag.writeOptions.push(options);
          tag.writes += 1;
          tag.holds = bytes[0]!.text;
          if (
            !tag.keepChipMemoryBlank &&
            tag.chipMemory === null &&
            tag.techTypes?.includes("android.nfc.tech.MifareUltralight")
          ) {
            tag.chipMemory = encodeType2TextTlv(bytes[0]!.text);
          }
        },
        getNdefMessage: async () => {
          if (!tag.writes && tag.preReadThrows) throw tag.preReadThrows;
          if (tag.writes && tag.readBackThrows) throw tag.readBackThrows;
          if (!tag.writes && tag.liveOverride !== undefined) return tag.liveOverride;
          if (tag.writes && tag.postWriteOverride !== undefined) return tag.postWriteOverride;
          if (tag.writes && tag.staleEmptyReadBack) return { type: "NDEF" };
          return message(tag.holds) ?? null;
        },
        makeReadOnly: async () => {
          if (tag.connectedTech !== "Ndef") {
            throw new Error("Ndef not connected");
          }
          tag.techSwitches.push("makeReadOnly");
          tag.locks += 1;
          if (tag.lockThrows) throw new Error("lock bits refused");
        },
      },
    },
    NfcTech: { Ndef: "Ndef", MifareUltralight: "MifareUltralight" },
    NfcEvents: { DiscoverTag: "NfcManagerDiscoverTag" },
    NfcError: nfcErrors,
    Ndef: {
      TNF_EMPTY: 0x00,
      TNF_WELL_KNOWN,
      RTD_TEXT: "T",
      RTD_URI: "U",
      textRecord: (text: string) => ({ text }),
      encodeMessage: (records: { text: string }[]) => records,
      isType: (record: { tnf: number; type: number[] | string }, tnf: number, type: string) => {
        const recordType =
          typeof record.type === "string"
            ? record.type
            : String.fromCharCode(...(record.type as number[]));
        return record.tnf === tnf && recordType === type;
      },
      text: { decodePayload: decodeText },
      uri: {
        decodePayload: (data: Uint8Array) => new TextDecoder().decode(data.slice(1)),
      },
    },
  };
});

const {
  textFromNdef,
  isCancellation,
  readTagPayload,
  writeTagPayload,
  extractType2NdefBytes,
  decodeNdefBytes,
  ignoreTagsUnlessScanning,
  IGNORE_TAGS_READER_FLAGS,
  SCAN_READER_FLAGS,
} = await import("../src/nfc");

/*
  The records below are shaped by hand rather than built with the library's
  encoder, because the encoder is the thing being stood in for. `NdefRecord`
  types `tnf` as a union of the eight legal values, so the fixtures declare it
  as one rather than widening to `number`.
*/
type Rec = import("react-native-nfc-manager").NdefRecord;

/** An NDEF text record carrying `text`, with an English language code. */
function textRecord(text: string): Rec {
  const lang = "en";
  const body = new TextEncoder().encode(text);
  return {
    tnf: TNF_WELL_KNOWN,
    type: [0x54], // 'T'
    payload: [lang.length, ...new TextEncoder().encode(lang), ...body],
  };
}

function uriRecord(uri: string): Rec {
  return {
    tnf: TNF_WELL_KNOWN,
    type: [0x55], // 'U'
    payload: [0x00, ...new TextEncoder().encode(uri)],
  };
}

const PAYLOAD = "identipet:v1:8f14e45fceea167a5a36dedd4bea2543";

describe("reading a tag's message", () => {
  it("returns the text record's contents", () => {
    expect(textFromNdef([textRecord(PAYLOAD)])).toBe(PAYLOAD);
  });

  /*
    Text wins over URI, and the order in the message must not change that.

    The web app's reader takes the first TEXT record and ignores everything
    else. If this one took whichever record came first, a tag carrying both
    would resolve on a laptop and fail on a phone — the kind of difference that
    gets diagnosed as a broken tag.
  */
  it("prefers the text record even when a URI record comes first", () => {
    const message = [uriRecord("https://example.test/other"), textRecord(PAYLOAD)];
    expect(textFromNdef(message)).toBe(PAYLOAD);
  });

  it("falls back to a URI record when there is no text record", () => {
    expect(textFromNdef([uriRecord(PAYLOAD)])).toBe(PAYLOAD);
  });

  /*
    One unreadable record must not discard the rest of the message. A tag
    written by another system may carry records this app has no idea about, and
    the IdentiPet one is often not the first.
  */
  it("skips a malformed record and keeps reading", () => {
    const broken: Rec = { tnf: TNF_WELL_KNOWN, type: [0x54], payload: null as unknown as number[] };
    expect(textFromNdef([broken, textRecord(PAYLOAD)])).toBe(PAYLOAD);
  });

  it("returns null for a message carrying nothing it understands", () => {
    const other: Rec = { tnf: 0x02, type: "application/json", payload: [0x7b, 0x7d] };
    expect(textFromNdef([other])).toBeNull();
  });

  it("returns null for an empty or absent message", () => {
    expect(textFromNdef([])).toBeNull();
    expect(textFromNdef(undefined)).toBeNull();
  });

  /*
    The token is handed over exactly as read.

    `/api/scan/resolve` is the only thing entitled to decide what a payload
    means. A client that trimmed, lower-cased or re-prefixed it would either
    refuse a tag the server would have accepted, or turn an unreadable tag into
    a plausible-looking lookup for the wrong animal.
  */
  it("does not normalise what it read", () => {
    const odd = "  IdentiPet:V1:ABC  ";
    expect(textFromNdef([textRecord(odd)])).toBe(odd);
  });
});

describe("telling a cancellation from a failure", () => {
  it.each([
    "UserCancel",
    "Session invalidated",
    "The request canceled",
    "user canceled the session",
  ])("treats %s as a cancellation", (message) => {
    expect(isCancellation(new Error(message))).toBe(true);
  });

  /*
    The direction that matters. A real failure misread as a cancellation is
    swallowed in silence — the person taps Scan, nothing happens, and no
    message explains why. A cancellation misread as a failure merely says
    something unnecessary.
  */
  it.each([
    "Tag connection lost",
    "NFC hardware unavailable",
    "Timeout communicating with the tag",
    "",
  ])("treats %s as a real failure", (message) => {
    expect(isCancellation(new Error(message))).toBe(false);
  });

  it("recognises the library's own cancel errors, which carry no message", () => {
    // Found on the Galaxy A53: Cancel on a scan said "The tag could not be read".
    expect(isCancellation(new nfcErrors.UserCancel())).toBe(true);
    expect(isCancellation(new nfcErrors.SessionInvalidated())).toBe(true);
    expect(isCancellation(new nfcErrors.TagConnectionLost())).toBe(false);
    expect(isCancellation(new nfcErrors.NfcErrorBase())).toBe(false);
  });

  it("closes a scan quietly when Cancel is tapped", async () => {
    tag.requestThrows = new nfcErrors.UserCancel();
    try {
      expect(await readTagPayload("Hold the tag")).toEqual({ kind: "cancelled" });
    } finally {
      tag.requestThrows = null;
    }
  });

  it("survives a rejection that is not an Error at all", () => {
    expect(isCancellation(undefined)).toBe(false);
    expect(isCancellation(null)).toBe(false);
    expect(isCancellation("user canceled")).toBe(true);
  });
});

function resetWritingTagState() {
  tag.holds = null;
  tag.lockThrows = false;
  tag.locks = 0;
  tag.writes = 0;
  tag.requestThrows = null;
  tag.readBackThrows = null;
  tag.preReadThrows = null;
  tag.cachedMissing = false;
  tag.cachedOverride = undefined;
  tag.liveOverride = undefined;
  tag.techTypes = undefined;
  tag.maxSize = undefined;
  tag.chipMemory = null;
  tag.keepChipMemoryBlank = false;
  tag.staleEmptyReadBack = false;
  tag.connectedTech = "Ndef";
  tag.techSwitches = [];
  tag.writeOptions = [];
  tag.postWriteOverride = undefined;
}

describe("writing a tag", () => {
  beforeEach(resetWritingTagState);
  afterEach(resetWritingTagState);

  it("refuses an occupied live tag when discovery omitted its cached message", async () => {
    tag.cachedMissing = true;
    tag.holds = "identipet:v1:0000000000000000000000000000beef";
    expect(await writeTagPayload(PAYLOAD, "Hold", { lock: false })).toEqual({
      kind: "occupied",
      existingPayload: tag.holds,
    });
    expect(tag.writes).toBe(0);
  });

  it("refuses before writing if the live pre-read throws", async () => {
    tag.preReadThrows = new Error("read failed");
    expect(await writeTagPayload(PAYLOAD, "Hold", { lock: false })).toMatchObject({
      kind: "error",
      writeStarted: false,
    });
    expect(tag.writes).toBe(0);
  });

  it("refuses if discovery and live chip contents disagree", async () => {
    tag.cachedOverride = "old text";
    tag.holds = "different text";
    expect(await writeTagPayload(PAYLOAD, "Hold", { lock: false })).toMatchObject({
      kind: "error",
      writeStarted: false,
    });
    expect(tag.writes).toBe(0);
  });

  it("refuses an unreadable live response", async () => {
    tag.liveOverride = {};
    expect(await writeTagPayload(PAYLOAD, "Hold", { lock: false })).toMatchObject({
      kind: "error",
      writeStarted: false,
    });
    expect(tag.writes).toBe(0);
  });

  it("writes a blank tag when Android returns an NDEF object without a message", async () => {
    tag.liveOverride = { type: "NDEF" };
    expect(await writeTagPayload(PAYLOAD, "Hold", { lock: false })).toMatchObject({
      kind: "written",
    });
    expect(tag.writes).toBe(1);
  });

  it("reports Cancel before any tag is held as a cancel, with nothing sent to a chip", async () => {
    tag.requestThrows = new nfcErrors.UserCancel();

    const outcome = await writeTagPayload(PAYLOAD, "Hold the tag", { lock: false });

    expect(outcome).toEqual({ kind: "cancelled" });
    expect(tag.writes).toBe(0);
  });

  it("does not call it a cancel once the write went out: the chip may hold the code", async () => {
    tag.readBackThrows = new nfcErrors.UserCancel();

    const outcome = await writeTagPayload(PAYLOAD, "Hold the tag", { lock: false });

    expect(outcome).toMatchObject({ kind: "error", writeStarted: true });
    expect(tag.writes).toBe(1);
  });

  it("says whether the write went out when it fails", async () => {
    tag.readBackThrows = new nfcErrors.TagConnectionLost();
    expect(await writeTagPayload(PAYLOAD, "Hold the tag", { lock: false })).toMatchObject({
      kind: "error",
      writeStarted: true,
    });

    tag.readBackThrows = null;
    tag.requestThrows = new nfcErrors.TagConnectionLost();
    expect(await writeTagPayload(PAYLOAD, "Hold the tag", { lock: false })).toMatchObject({
      kind: "error",
      writeStarted: false,
    });
  });

  it("writes a blank tag and reads it back", async () => {
    const outcome = await writeTagPayload(PAYLOAD, "Hold the tag", { lock: false });

    expect(outcome).toEqual({ kind: "written", locked: false });
    expect(tag.holds).toBe(PAYLOAD);
  });

  it("refuses a tag carrying somebody else's data and returns its payload for checking", async () => {
    // The office buys blank tags, so anything already there is another
    // animal's or another system's. Overwriting orphans whatever pointed at
    // it unless the caller proves that exact payload is unrecognised.
    const foreign = "identipet:v1:0000000000000000000000000000beef";
    tag.holds = foreign;

    const outcome = await writeTagPayload(PAYLOAD, "Hold the tag", { lock: false });

    expect(outcome).toEqual({ kind: "occupied", existingPayload: foreign });
    expect(tag.writes).toBe(0);
  });

  it("refuses an unrecognised tag without overwriting it", async () => {
    const foreign = "a non-IdentiPet collar code";
    tag.holds = foreign;

    const outcome = await writeTagPayload(PAYLOAD, "Hold the tag", {
      lock: false,
    });

    expect(outcome).toEqual({ kind: "occupied", existingPayload: foreign });
    expect(tag.holds).toBe(foreign);
    expect(tag.writes).toBe(0);
  });

  it("does not write an empty tag when recovery requires the original payload", async () => {
    tag.holds = null;

    const outcome = await writeTagPayload(PAYLOAD, "Hold the tag", {
      lock: false,
      samePayloadOnly: true,
    });

    expect(outcome).toEqual({ kind: "empty" });
    expect(tag.writes).toBe(0);
    expect(tag.holds).toBeNull();
  });

  it("still refuses if the user taps a different tag than the unrecognised one checked", async () => {
    const anotherCollar = "identipet:v1:0000000000000000000000000000cafe";
    tag.holds = anotherCollar;

    const outcome = await writeTagPayload(PAYLOAD, "Hold the tag", {
      lock: false,
    });

    expect(outcome).toEqual({ kind: "occupied", existingPayload: anotherCollar });
    expect(tag.writes).toBe(0);
  });

  it("treats a tag already carrying THIS payload as done, not occupied", async () => {
    /*
      The payload was issued seconds ago and exists nowhere else, so nothing
      but this write can have put it there. Calling it occupied made every
      mid-sequence failure unrecoverable: the write lands, something later
      fails, the retry sees data and says "use a blank tag", and a correctly
      written collar goes in the bin.
    */
    tag.holds = PAYLOAD;

    const outcome = await writeTagPayload(PAYLOAD, "Hold the tag", { lock: false });

    expect(outcome).toEqual({ kind: "written", locked: false });
    expect(tag.writes).toBe(0); // nothing rewritten — it was already right
  });

  it("locks when asked", async () => {
    const outcome = await writeTagPayload(PAYLOAD, "Hold the tag", { lock: true });

    expect(outcome).toEqual({ kind: "written", locked: true });
    expect(tag.locks).toBe(1);
  });

  it("does not lock when not asked", async () => {
    // NTAG215's lock bits are one-way in silicon, so this is the assertion
    // that keeps an irreversible act behind an explicit request.
    await writeTagPayload(PAYLOAD, "Hold the tag", { lock: false });

    expect(tag.locks).toBe(0);
  });

  it("reports a failed lock as written-but-unlocked, not as a failed write", async () => {
    /*
      The defect this replaces. `makeReadOnly` throwing fell through to the
      catch, which says "the tag could not be written" — about a payload that
      had just been written AND read back. The field worker retried, the tag
      now had data, and the next answer was "that tag already carries data,
      use a blank tag". So a correctly written collar was binned as another
      animal's, and the second tag they reached for was refused by the
      register, because this pet already has a live one.
    */
    tag.lockThrows = true;

    const outcome = await writeTagPayload(PAYLOAD, "Hold the tag", { lock: true });

    expect(outcome).toEqual({ kind: "written", locked: false, lockFailed: true });
    // The payload is on the tag. That is the whole point.
    expect(tag.holds).toBe(PAYLOAD);
  });

  it("is safe to repeat after a failed lock", async () => {
    // The two fixes together: the retry recognises its own payload and can
    // try the lock again instead of condemning the tag.
    tag.lockThrows = true;
    await writeTagPayload(PAYLOAD, "Hold the tag", { lock: true });

    tag.lockThrows = false;
    const second = await writeTagPayload(PAYLOAD, "Hold the tag", { lock: true });

    expect(second).toEqual({ kind: "written", locked: true });
  });

  it("verifies a newly written blank Android Type 2 tag via raw page read when Android NDEF read-back stays stale-empty", async () => {
    tag.holds = null;
    tag.liveOverride = { type: "NDEF" };
    tag.techTypes = [
      "android.nfc.tech.NfcA",
      "android.nfc.tech.MifareUltralight",
      "android.nfc.tech.Ndef",
    ];
    tag.maxSize = 492;
    tag.staleEmptyReadBack = true;

    const outcome = await writeTagPayload(PAYLOAD, "Hold the tag", { lock: false });

    expect(outcome).toEqual({ kind: "written", locked: false });
    expect(tag.writes).toBe(1);
    expect(tag.writeOptions[0]).toEqual({ reconnectAfterWrite: true });
    expect(tag.techSwitches).toEqual(["close", "connect:MifareUltralight"]);
  });

  it("still fails when Android Type 2 raw page read shows the tag did not hold the code", async () => {
    tag.holds = null;
    tag.liveOverride = { type: "NDEF" };
    tag.techTypes = [
      "android.nfc.tech.NfcA",
      "android.nfc.tech.MifareUltralight",
      "android.nfc.tech.Ndef",
    ];
    tag.maxSize = 492;
    tag.staleEmptyReadBack = true;
    tag.keepChipMemoryBlank = true;
    tag.chipMemory = [0x03, 0x00, 0xfe];

    const outcome = await writeTagPayload(PAYLOAD, "Hold the tag", { lock: false });

    expect(outcome).toEqual({
      kind: "error",
      message: "The tag did not hold the code. Hold the phone still against it and try again.",
      writeStarted: true,
    });
    expect(tag.techSwitches).toEqual(["close", "connect:MifareUltralight"]);
  });

  it("switches back to Ndef before makeReadOnly when locking after an Android Type 2 raw read-back", async () => {
    tag.holds = null;
    tag.liveOverride = { type: "NDEF" };
    tag.techTypes = [
      "android.nfc.tech.NfcA",
      "android.nfc.tech.MifareUltralight",
      "android.nfc.tech.Ndef",
    ];
    tag.maxSize = 492;
    tag.staleEmptyReadBack = true;

    const outcome = await writeTagPayload(PAYLOAD, "Hold the tag", { lock: true });

    expect(outcome).toEqual({ kind: "written", locked: true });
    expect(tag.locks).toBe(1);
    expect(tag.techSwitches).toEqual([
      "close",
      "connect:MifareUltralight",
      "close",
      "connect:Ndef",
      "makeReadOnly",
    ]);
  });

  it("does not fall back to raw page read when getNdefMessage returns a different non-empty payload", async () => {
    tag.holds = null;
    tag.liveOverride = { type: "NDEF" };
    tag.techTypes = [
      "android.nfc.tech.NfcA",
      "android.nfc.tech.MifareUltralight",
      "android.nfc.tech.Ndef",
    ];
    tag.maxSize = 492;
    tag.postWriteOverride = {
      ndefMessage: [textRecord("identipet:v1:0000000000000000000000000000beef")],
    };

    const outcome = await writeTagPayload(PAYLOAD, "Hold the tag", { lock: false });

    expect(outcome).toMatchObject({
      kind: "error",
      writeStarted: true,
      message: "The tag did not hold the code. Hold the phone still against it and try again.",
    });
    expect(tag.techSwitches).toEqual([]);
  });

  it("extractType2NdefBytes and decodeNdefBytes handle leading TLVs, 3-byte lengths, terminators, and truncated bytes", () => {
    const payloadBytes = [2, 101, 110, ...new TextEncoder().encode(PAYLOAD)];
    const shortRecord = [0xd1, 0x01, payloadBytes.length, 0x54, ...payloadBytes];
    const memoryWithLeadingTlvs = [
      0x00,
      0x01,
      0x03,
      0xa0,
      0x0c,
      0x34,
      0x02,
      0x03,
      0x00,
      0x00,
      0x00,
      0x03,
      shortRecord.length,
      ...shortRecord,
      0xfe,
    ];

    const extracted = extractType2NdefBytes(memoryWithLeadingTlvs);
    expect(extracted).toEqual({ status: "found", bytes: shortRecord });

    const decoded = decodeNdefBytes(shortRecord);
    expect(decoded).toHaveLength(1);
    expect(textFromNdef(decoded ?? undefined)).toBe(PAYLOAD);

    const longBody = Array.from({ length: 256 }, (_, idx) => idx & 0xff);
    const threeByteTlv = [0x03, 0xff, 0x01, 0x00, ...longBody, 0xfe];
    expect(extractType2NdefBytes(threeByteTlv)).toEqual({ status: "found", bytes: longBody });
    expect(extractType2NdefBytes(threeByteTlv.slice(0, 259))).toEqual({
      status: "need_more",
      neededBytes: 260,
    });
    expect(extractType2NdefBytes([0x00, 0xfe])).toEqual({ status: "none" });

    expect(decodeNdefBytes(shortRecord.slice(0, shortRecord.length - 1))).toBeNull();
    expect(decodeNdefBytes([shortRecord[0]! & ~0x80, ...shortRecord.slice(1)])).toBeNull();
    expect(decodeNdefBytes([shortRecord[0]! & ~0x40, ...shortRecord.slice(1)])).toBeNull();
    expect(decodeNdefBytes([...shortRecord, 0x00])).toBeNull();
    expect(decodeNdefBytes([shortRecord[0]! | 0x20, ...shortRecord.slice(1)])).toBeNull();
  });
});

describe("tags touched to the phone with no scan in progress", () => {
  it("holds the reader in reader mode so Android's own tag viewer never opens", async () => {
    expect(await ignoreTagsUnlessScanning()).toBe(true);

    expect(tag.registrations).toHaveLength(1);
    expect(tag.registrations[0]).toEqual({
      isReaderModeEnabled: true,
      readerModeFlags: IGNORE_TAGS_READER_FLAGS,
    });
  });

  it("covers every tag type, stays silent, and does NOT skip the NDEF check scans rely on", () => {
    expect(IGNORE_TAGS_READER_FLAGS & 0xf).toBe(0xf); // NFC-A, B, F, V
    expect(IGNORE_TAGS_READER_FLAGS & 0x100).toBe(0x100); // no platform sound
    expect(IGNORE_TAGS_READER_FLAGS & 0x80).toBe(0); // SKIP_NDEF_CHECK off
  });

  it("ignores a tap that arrives while nobody pressed Scan", () => {
    const listener = tag.listeners.NfcManagerDiscoverTag;
    expect(listener).toBeTypeOf("function");
    const writesBefore = tag.writes;
    expect(() => listener!({ id: "04AABBCC" })).not.toThrow();
    // Nothing is written because of it.
    expect(tag.writes).toBe(writesBefore);
  });

  it("registers once, however often it is called", async () => {
    await ignoreTagsUnlessScanning();
    await ignoreTagsUnlessScanning();
    expect(tag.registrations).toHaveLength(1);
  });
});

describe("the beep", () => {
  it("is the phone's normal NFC sound while a scan or write waits, and silent again after", async () => {
    await ignoreTagsUnlessScanning();
    const before = tag.registrations.length;
    tag.holds = null;

    await writeTagPayload(PAYLOAD, "Hold the tag", { lock: false });

    const flags = tag.registrations.slice(before).map((r) => r.readerModeFlags);
    expect(flags).toEqual([SCAN_READER_FLAGS, IGNORE_TAGS_READER_FLAGS]);
    expect(SCAN_READER_FLAGS & 0x100).toBe(0); // sound on during the scan
    expect(SCAN_READER_FLAGS & 0xf).toBe(0xf); // still every tag type
  });
});

it("never writes a printed ID or other non-token content to the chip", async () => {
  tag.writes = 0;
  expect(await writeTagPayload("CDO-000024", "Hold the tag", { lock: false })).toMatchObject({
    kind: "error",
    writeStarted: false,
  });
  expect(tag.writes).toBe(0);
});
it("cannot overwrite another IdentiPet payload", async () => {
  tag.writes = 0;
  const other = "identipet:v1:0000000000000000000000000000beef";
  tag.holds = other;
  expect(await writeTagPayload(PAYLOAD, "Hold the tag", { lock: false })).toEqual({
    kind: "occupied",
    existingPayload: other,
  });
  expect(tag.writes).toBe(0);
});

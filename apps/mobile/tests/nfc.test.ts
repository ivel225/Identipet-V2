import { describe, expect, it, vi } from "vitest";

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

  return {
    default: {},
    NfcTech: { Ndef: "Ndef" },
    Ndef: {
      TNF_WELL_KNOWN,
      RTD_TEXT: "T",
      RTD_URI: "U",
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

const { textFromNdef, isCancellation } = await import("../src/nfc");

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

  it("survives a rejection that is not an Error at all", () => {
    expect(isCancellation(undefined)).toBe(false);
    expect(isCancellation(null)).toBe(false);
    expect(isCancellation("user canceled")).toBe(true);
  });
});

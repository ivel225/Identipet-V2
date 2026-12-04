import { Platform } from "react-native";
import { formatTagPayload, parseTagPayload } from "@identipet/domain";
import NfcManager, {
  Ndef,
  NfcError,
  NfcEvents,
  NfcTech,
  type NdefRecord,
} from "react-native-nfc-manager";

/**
 * Reading a collar tag over NFC.
 *
 * ## What this does and does not touch
 *
 * It READS, only. Nothing in this app writes to a tag, and that is deliberate
 * rather than incidental: a tag carries an opaque 128-bit token and nothing
 * else — no owner, no contact number, no address, no database id — so a tag
 * found on a lost collar tells a finder nothing about the household. Writing is
 * done by staff through the web app, against a token the server generates.
 *
 * ## Why every entry point is wrapped
 *
 * The native module is absent in Expo Go, and there is no way to ask "am I in
 * Expo Go" that stays true across build types. So availability is established
 * by CALLING the module and catching the failure, and every failure resolves to
 * "unsupported" rather than throwing. The scan screen then simply does not
 * offer a control it cannot honour, which is the same rule the web app follows
 * with `NDEFReader in window`.
 *
 * ## Not verified on hardware
 *
 * No line of this has touched a physical NTAG215. It is written against the
 * library's documented API and the same NDEF text record the web app already
 * reads, and it must be proven on an NFC-enabled Android phone with a real tag
 * before anybody says NFC works.
 */

export type NfcAvailability =
  /** Asked and answered: hardware present, NFC switched on. */
  | "ready"
  /** Hardware present, but NFC is off in the phone's settings. */
  | "disabled"
  /** No NFC hardware, or no native module — Expo Go, a simulator, an old phone. */
  | "unsupported";

export type NfcReadOutcome =
  | { kind: "read"; payload: string }
  /** A tag was read and carried no text or URI record this app understands. */
  | { kind: "empty" }
  /** The person cancelled, or the iOS sheet timed out. Not an error. */
  | { kind: "cancelled" }
  | { kind: "error"; message: string };

let started = false;

/**
 * Bring the native module up, once.
 *
 * `start()` is idempotent in the library but not free, and calling it on every
 * scan would put a native round trip in front of the one interaction that has
 * to feel immediate.
 */
async function ensureStarted(): Promise<boolean> {
  if (started) return true;
  try {
    await NfcManager.start();
    started = true;
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether this phone can scan, right now.
 *
 * `isSupported` and `isEnabled` answer different questions and both matter.
 * Supported-but-disabled is the common case in the field — the phone can do it
 * and somebody turned NFC off — and it deserves a different sentence from "this
 * phone cannot do this at all", because one of them the officer can fix while
 * standing there.
 */
export async function checkNfc(): Promise<NfcAvailability> {
  try {
    if (!(await ensureStarted())) return "unsupported";
    if (!(await NfcManager.isSupported())) return "unsupported";
    return (await NfcManager.isEnabled()) ? "ready" : "disabled";
  } catch {
    // Includes the Expo Go case, where the native module is not there to ask.
    return "unsupported";
  }
}

/*
  Android reader-mode flags (android.nfc.NfcAdapter). NFC-A/B/F/V cover every
  tag a phone can read. NO_PLATFORM_SOUNDS keeps an IGNORED tap silent, so a
  tag brushed against the phone does not beep as if something was scanned.
  SKIP_NDEF_CHECK is deliberately NOT set: it would hide the Ndef technology
  that scanning and writing ask for.
*/
const FLAG_READER_NFC_A = 0x1;
const FLAG_READER_NFC_B = 0x2;
const FLAG_READER_NFC_F = 0x4;
const FLAG_READER_NFC_V = 0x8;
const FLAG_READER_NO_PLATFORM_SOUNDS = 0x100;
export const IGNORE_TAGS_READER_FLAGS =
  FLAG_READER_NFC_A |
  FLAG_READER_NFC_B |
  FLAG_READER_NFC_F |
  FLAG_READER_NFC_V |
  FLAG_READER_NO_PLATFORM_SOUNDS;
/**
 * The same reader WITH the phone's normal NFC beep, used only while "Scan a
 * tag" or a write is actually waiting for a tag — so a real scan sounds like
 * a scan, and a stray tap stays silent.
 */
export const SCAN_READER_FLAGS = IGNORE_TAGS_READER_FLAGS & ~FLAG_READER_NO_PLATFORM_SOUNDS;

let guarding = false;

/**
 * Switch the held reader between silent (idle) and beeping (scan/write in
 * progress). Re-registering replaces the reader-mode flags in place; when the
 * guard never started (iOS, no NFC) there is nothing to switch.
 */
async function readerSound(on: boolean): Promise<void> {
  if (!guarding) return;
  try {
    await NfcManager.registerTagEvent({
      isReaderModeEnabled: true,
      readerModeFlags: on ? SCAN_READER_FLAGS : IGNORE_TAGS_READER_FLAGS,
    });
  } catch {
    // A missing beep is not worth failing a scan over.
  }
}

/**
 * While IdentiPet is open, a tag does nothing unless somebody pressed
 * "Scan a tag" (or a write button) first.
 *
 * Without this, Android hands any tag touched to the phone to its own tag
 * viewer, which jumps over the app with a "New tag collected" screen — even
 * mid-way through a form. Holding the reader in reader mode for as long as
 * the app is in front keeps every tap inside the app, and the listener below
 * ignores it. A scan or write still works: `requestTechnology` sees the
 * registration and waits on it, and `cancelTechnologyRequest` leaves it in
 * place because it did not create it. The native module turns reader mode
 * off when the app goes to the background and back on when it returns.
 *
 * Android only; iOS never reads a tag without an explicit system sheet.
 */
export async function ignoreTagsUnlessScanning(): Promise<boolean> {
  if (guarding) return true;
  if (Platform.OS !== "android") return false;
  try {
    if (!(await ensureStarted())) return false;
    if (!(await NfcManager.isSupported())) return false;
    // Taps with no scan in progress land here and are dropped on purpose.
    NfcManager.setEventListener(NfcEvents.DiscoverTag, () => {});
    await NfcManager.registerTagEvent({
      isReaderModeEnabled: true,
      readerModeFlags: IGNORE_TAGS_READER_FLAGS,
    });
    guarding = true;
    return true;
  } catch {
    // Not fatal: the app still scans, Android just keeps its own viewer.
    return false;
  }
}

/**
 * The text carried by an NDEF message, if any.
 *
 * Text record first, URI second — the same order and the same preference the
 * web app's reader uses, because they are reading tags written by one system
 * and disagreeing about which record wins would make a tag resolve on a laptop
 * and not on a phone.
 *
 * The token is NOT parsed or validated here. `/api/scan/resolve` is the only
 * thing entitled to decide what a payload means, and a client that pre-judged
 * it would either reject a tag the server would have accepted or, worse,
 * quietly normalise one into something else.
 */
export function textFromNdef(records: NdefRecord[] | undefined): string | null {
  if (!records?.length) return null;

  for (const record of records) {
    if (!Ndef.isType(record, Ndef.TNF_WELL_KNOWN, Ndef.RTD_TEXT)) continue;
    try {
      const text = Ndef.text.decodePayload(Uint8Array.from(record.payload as number[]));
      if (text) return text;
    } catch {
      // A malformed record is not a reason to ignore the rest of the message.
    }
  }

  for (const record of records) {
    if (!Ndef.isType(record, Ndef.TNF_WELL_KNOWN, Ndef.RTD_URI)) continue;
    try {
      const uri = Ndef.uri.decodePayload(Uint8Array.from(record.payload as number[]));
      if (uri) return uri;
    } catch {
      /* as above */
    }
  }

  return null;
}

/**
 * Wait for one tag and return what it carries.
 *
 * One tag, then the session ends. A continuous reader would keep the radio in
 * reader mode for as long as the screen is open, which costs battery all day
 * for a control used a few times an hour — and it would fire a lookup every
 * time the phone brushed past a tag in a bag.
 *
 * `cancelRead` is what the Cancel button calls; on Android that makes the
 * promise below reject, which is reported as `cancelled` rather than as an
 * error. Telling somebody their own cancellation failed is how an interface
 * loses trust.
 */
export async function readTagPayload(alertMessage: string): Promise<NfcReadOutcome> {
  try {
    await readerSound(true); // a real scan beeps like one
    await NfcManager.requestTechnology(NfcTech.Ndef, { alertMessage });
    const tag = await NfcManager.getTag();
    const text = textFromNdef(tag?.ndefMessage);

    return text ? { kind: "read", payload: text } : { kind: "empty" };
  } catch (error) {
    if (isCancellation(error)) return { kind: "cancelled" };

    return {
      kind: "error",
      message: "The tag could not be read. Hold the phone flat against the collar and try again.",
    };
  } finally {
    /*
      Always, on every path.

      A session left open holds the NFC radio in reader mode, and on iOS leaves
      the system sheet on screen with no way back. `throwOnError: false` because
      a failure to close a session that may already be closed is not something
      the person scanning can act on.
    */
    try {
      await NfcManager.cancelTechnologyRequest({ throwOnError: false });
    } catch {
      /* already closed */
    }
    // Idle again: stray taps go back to being silent.
    await readerSound(false);
  }
}

/** Stop waiting for a tag. Safe to call when no session is open. */
export async function cancelRead(): Promise<void> {
  try {
    await NfcManager.cancelTechnologyRequest({ throwOnError: false });
  } catch {
    /* nothing was open */
  }
}

/**
 * Whether a rejection was somebody cancelling rather than something failing.
 *
 * The library reports cancellation as an ordinary rejection, and the shape
 * differs by platform — iOS surfaces a user-cancelled reader session, Android
 * rejects the pending technology request. Matched on the message because there
 * is no error code to key on, and treated as a cancellation only on a positive
 * match: mistaking a real failure for a cancellation would swallow it silently,
 * which is the more expensive direction to be wrong in.
 */
export function isCancellation(error: unknown): boolean {
  /*
    The library's own answer first. On Android a cancelled request rejects with
    `NfcError.UserCancel` (iOS adds `SessionInvalidated`), and both carry an
    EMPTY message, so the text match below never saw them: tapping Cancel on a
    scan said "The tag could not be read", and on a write said "Not written".
    Checked by class, not by name: release builds minify class names.
  */
  const UserCancel = NfcError?.UserCancel;
  const SessionInvalidated = NfcError?.SessionInvalidated;
  if (
    (typeof UserCancel === "function" && error instanceof UserCancel) ||
    (typeof SessionInvalidated === "function" && error instanceof SessionInvalidated)
  ) {
    return true;
  }

  const text = String(
    (error as { message?: string })?.message ?? (error as string) ?? "",
  ).toLowerCase();

  /*
    Two needles, not four. "user canceled", "request canceled" and "cancelled"
    all contain "cancel", so listing them separately reads as thoroughness while
    testing the same thing three times — and the next person adds a fifth.
    "session invalidated" is the one iOS phrasing that does not contain it.
  */
  return text.includes("cancel") || text.includes("session invalidated");
}

/** Locate the NFC Forum Type 2 NDEF Message TLV (0x03) inside raw user memory (page 4+). */
export function extractType2NdefBytes(
  memory: readonly number[],
):
  | { status: "found"; bytes: number[] }
  | { status: "need_more"; neededBytes: number }
  | { status: "none" } {
  let offset = 0;
  while (offset < memory.length) {
    const type = memory[offset]! & 0xff;
    if (type === 0x00) {
      offset += 1;
      continue;
    }
    if (type === 0xfe) {
      return { status: "none" };
    }
    if (offset + 1 >= memory.length) {
      return { status: "need_more", neededBytes: offset + 2 };
    }
    const firstLen = memory[offset + 1]! & 0xff;
    let length: number;
    let valueStart: number;
    if (firstLen < 0xff) {
      length = firstLen;
      valueStart = offset + 2;
    } else {
      if (offset + 4 > memory.length) {
        return { status: "need_more", neededBytes: offset + 4 };
      }
      length = ((memory[offset + 2]! & 0xff) << 8) | (memory[offset + 3]! & 0xff);
      valueStart = offset + 4;
    }
    const valueEnd = valueStart + length;
    if (type === 0x03) {
      if (valueEnd > memory.length) {
        return { status: "need_more", neededBytes: valueEnd };
      }
      return {
        status: "found",
        bytes: memory.slice(valueStart, valueEnd).map((b) => b & 0xff),
      };
    }
    offset = valueEnd;
    if (offset > memory.length) {
      return { status: "need_more", neededBytes: offset + 1 };
    }
  }
  return { status: "need_more", neededBytes: offset + 1 };
}

/** Decode raw NDEF message bytes strictly, rejecting chunked or truncated records. */
export function decodeNdefBytes(bytes: readonly number[]): NdefRecord[] | null {
  if (bytes.length === 0) return [];
  const records: NdefRecord[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const flags = bytes[offset++]! & 0xff;
    const mb = (flags & 0x80) !== 0;
    const me = (flags & 0x40) !== 0;
    const cf = (flags & 0x20) !== 0;
    const sr = (flags & 0x10) !== 0;
    const il = (flags & 0x08) !== 0;
    const tnf = (flags & 0x07) as NdefRecord["tnf"];

    if (cf) return null;
    if (records.length === 0 && !mb) return null;
    if (records.length > 0 && mb) return null;

    if (offset + 1 > bytes.length) return null;
    const typeLength = bytes[offset++]! & 0xff;

    let payloadLength: number;
    if (sr) {
      if (offset + 1 > bytes.length) return null;
      payloadLength = bytes[offset++]! & 0xff;
    } else {
      if (offset + 4 > bytes.length) return null;
      payloadLength =
        (((bytes[offset]! & 0xff) << 24) |
          ((bytes[offset + 1]! & 0xff) << 16) |
          ((bytes[offset + 2]! & 0xff) << 8) |
          (bytes[offset + 3]! & 0xff)) >>>
        0;
      offset += 4;
    }

    let idLength = 0;
    if (il) {
      if (offset + 1 > bytes.length) return null;
      idLength = bytes[offset++]! & 0xff;
    }

    if (offset + typeLength + idLength + payloadLength > bytes.length) return null;

    const type = bytes.slice(offset, offset + typeLength).map((b) => b & 0xff);
    offset += typeLength;
    const id = bytes.slice(offset, offset + idLength).map((b) => b & 0xff);
    offset += idLength;
    const payload = bytes.slice(offset, offset + payloadLength).map((b) => b & 0xff);
    offset += payloadLength;

    records.push({ tnf, type, id, payload });
    if (me) {
      return offset === bytes.length ? records : null;
    }
  }
  return null;
}

async function readBackType2NdefAndroid(
  tagMaxSize: number | undefined,
  signal?: AbortSignal,
  stillAllowed?: () => boolean,
): Promise<NdefRecord[] | null> {
  const TYPE2_USER_START_PAGE = 4;
  const TYPE2_BYTES_PER_PAGE = 4;
  const maxBytes = Math.min(
    Math.max(typeof tagMaxSize === "number" && tagMaxSize > 0 ? tagMaxSize : 256, 64),
    512,
  );
  await NfcManager.close();
  if (signal?.aborted || stillAllowed?.() === false) {
    throw new Error("Write verification interrupted.");
  }
  await NfcManager.connect([NfcTech.MifareUltralight]);

  const memory: number[] = [];
  let page = TYPE2_USER_START_PAGE;
  while (memory.length < maxBytes) {
    if (signal?.aborted || stillAllowed?.() === false) {
      throw new Error("Write verification interrupted.");
    }
    const chunk = await NfcManager.mifareUltralightHandlerAndroid.mifareUltralightReadPages(page);
    if (
      !chunk ||
      chunk.length < TYPE2_BYTES_PER_PAGE ||
      chunk.length % TYPE2_BYTES_PER_PAGE !== 0
    ) {
      return null;
    }
    for (let i = 0; i < chunk.length; i += 1) {
      memory.push(chunk[i]! & 0xff);
    }
    const parsed = extractType2NdefBytes(memory);
    if (parsed.status === "found") {
      return decodeNdefBytes(parsed.bytes);
    }
    if (parsed.status === "none") {
      return null;
    }
    if (parsed.neededBytes > maxBytes) {
      return null;
    }
    page += chunk.length / TYPE2_BYTES_PER_PAGE;
  }
  return null;
}

function normaliseChipId(id: string | undefined | null): string | undefined {
  const trimmed = id?.trim();
  return trimmed ? trimmed.toUpperCase() : undefined;
}

export type NfcWriteOutcome =
  | { kind: "written"; locked: boolean; lockFailed?: boolean; chipId?: string }
  /** The tag already carried different data and was left alone. */
  | { kind: "occupied"; existingPayload: string }
  /** Recovery requires the original payload, but the tag was empty. */
  | { kind: "empty" }
  | { kind: "cancelled" }
  /**
   * `writeStarted`: the code may be on the chip — the write was sent, or the
   * chip already held it — so the caller must not treat the ID as unused.
   */
  | { kind: "error"; message: string; writeStarted: boolean; chipId?: string };

/**
 * Write a payload onto a blank tag, and optionally lock it forever.
 *
 * ## The lock is irreversible
 *
 * `makeReadOnly` sets NTAG215's lock bits, which are one-way in silicon. A
 * locked tag can never be rewritten, so a collar recovered from a deregistered
 * animal is scrap rather than stock. That is a policy decision, not a
 * technical one, which is why it is a parameter and why nothing here decides
 * it — the screen asks.
 *
 * The write is verified before locking. Locking a tag whose payload did not
 * land would produce a permanently unusable tag carrying nothing, which is the
 * one outcome worse than an unlocked tag.
 *
 * ## Refusing a tag that already has data
 *
 * The office buys blank tags, so anything already written is either another
 * animal's tag or another system's. Overwriting would orphan whatever record
 * pointed at it — a collar that silently stops resolving to the animal wearing
 * it is exactly the failure this register exists to prevent.
 */
export async function writeTagPayload(
  payload: string,
  alertMessage: string,
  options: {
    lock: boolean;
    samePayloadOnly?: boolean;
    expectedChipId?: string;
    signal?: AbortSignal;
    stillAllowed?: () => boolean;
  },
): Promise<NfcWriteOutcome> {
  // From here on the code may be on the chip, whatever happens next.
  let writeStarted = false;
  let chipId: string | undefined;
  const parsed = parseTagPayload(payload);
  if (!parsed.ok || formatTagPayload(parsed.token) !== payload) {
    return { kind: "error", message: "Invalid IdentiPet chip payload.", writeStarted: false };
  }
  const signal = options.signal;
  const cancel = () => void cancelRead();
  if (signal?.aborted || options.stillAllowed?.() === false) return { kind: "cancelled" };
  signal?.addEventListener("abort", cancel);
  try {
    await readerSound(true); // a real write beeps like one
    if (signal?.aborted || options.stillAllowed?.() === false) return { kind: "cancelled" };
    await NfcManager.requestTechnology(NfcTech.Ndef, { alertMessage });

    const tag = await NfcManager.getTag();
    chipId = normaliseChipId(tag?.id);
    const cachedRecords = tag?.ndefMessage;
    if (signal?.aborted || options.stillAllowed?.() === false) return { kind: "cancelled" };
    const expectedChip = normaliseChipId(options.expectedChipId);
    if (expectedChip && chipId && chipId !== expectedChip) {
      return {
        kind: "error",
        message: "That is a different tag. Hold the original tag to the phone and tap Retry.",
        writeStarted: false,
      };
    }
    // Android's discovery message can be absent even when the chip has data.
    // Read over the active NDEF connection before deciding whether it is blank.
    const live = await NfcManager.ndefHandler.getNdefMessage();
    if (signal?.aborted || options.stillAllowed?.() === false) return { kind: "cancelled" };
    // Android's native bridge represents a successful null NDEF message as
    // { type: "NDEF" } (JSONObject.put omits the null ndefMessage property).
    const liveRecords =
      live === null || (live.type === "NDEF" && live.ndefMessage == null) ? [] : live?.ndefMessage;
    const signature = (records: typeof cachedRecords): string | null => {
      if (!Array.isArray(records)) return null;
      for (const record of records) {
        if (
          !record ||
          typeof record.tnf !== "number" ||
          (record.tnf !== Ndef.TNF_EMPTY &&
            (!Array.isArray(record.payload) || !Array.isArray(record.type)))
        )
          return null;
      }
      return JSON.stringify(
        records.map((record) => [record.tnf, record.type, record.id, record.payload]),
      );
    };
    const liveSignature = signature(liveRecords);
    if (
      liveSignature === null ||
      (cachedRecords != null && signature(cachedRecords) !== liveSignature)
    ) {
      return {
        kind: "error",
        message:
          "This tag could not be read clearly. It was left alone. Try again with a blank tag.",
        writeStarted: false,
      };
    }
    const content = liveRecords!.filter((record) => record.tnf !== Ndef.TNF_EMPTY);
    const existing = textFromNdef(content);
    if (content.length > 1 || (content.length > 0 && existing === null)) {
      return {
        kind: "error",
        message: "This tag holds data this phone cannot verify. It was left alone.",
        writeStarted: false,
      };
    }

    /*
      A tag already carrying THIS payload is not occupied — it is done.

      The payload was issued seconds ago by the server and exists nowhere
      else, so nothing but this write can have put it there. Treating it as
      another animal's tag made every mid-sequence failure unrecoverable: the
      write lands, something later fails, the retry sees data and says "use a
      blank tag", and a correctly written collar goes in the bin. Recognising
      our own payload makes the whole sequence safe to repeat, which is what a
      field worker will do regardless of what we intended.
    */
    const alreadyOurs = existing === payload;
    const requireExistingPayload =
      Boolean(options.samePayloadOnly) || (expectedChip !== undefined && chipId === undefined);
    if (existing !== null && !alreadyOurs) {
      return { kind: "occupied", existingPayload: existing };
    }

    if (existing === null && requireExistingPayload) {
      return { kind: "empty" };
    }

    if (!alreadyOurs) {
      const bytes = Ndef.encodeMessage([Ndef.textRecord(payload)]);
      if (!bytes) {
        return {
          kind: "error",
          message: "That code could not be encoded for a tag.",
          writeStarted: false,
        };
      }

      writeStarted = true;
      await NfcManager.ndefHandler.writeNdefMessage(bytes, { reconnectAfterWrite: true });
    } else {
      writeStarted = true;
    }

    /*
      Read it back before locking, and before reporting success.

      A write that reported success without landing would send somebody away
      with a blank collar and a record saying it was tagged. Verified here as
      well as by the server's scan-back step, because the lock below is
      permanent and must not be applied to a tag that is not right.
    */
    const written = await NfcManager.ndefHandler.getNdefMessage();
    const writtenEmpty =
      written === null ||
      (written.type === "NDEF" && written.ndefMessage == null) ||
      (Array.isArray(written.ndefMessage) && written.ndefMessage.length === 0);
    const isAndroidType2 =
      Platform.OS === "android" &&
      Array.isArray(tag?.techTypes) &&
      tag.techTypes.includes("android.nfc.tech.MifareUltralight");
    const hasRawRead =
      typeof NfcManager.close === "function" &&
      typeof NfcManager.connect === "function" &&
      typeof NfcManager.mifareUltralightHandlerAndroid?.mifareUltralightReadPages === "function";
    let writtenRecords: NdefRecord[] | undefined = written?.ndefMessage;
    let switchedFromNdef = false;
    if (!alreadyOurs && writtenEmpty && isAndroidType2 && hasRawRead) {
      /*
        Android caches the discovery-time `sCheckNdefCurrentSize` (0 on a
        blank Type 2 tag) and does not refresh it on `writeNdefMessage`, even
        after `ndef.close(); ndef.connect();`, so `getNdefMessage()` creates an
        empty buffer without reading the chip. Verify directly from user pages
        before declaring the write lost.
      */
      switchedFromNdef = true;
      const rawRecords = await readBackType2NdefAndroid(tag?.maxSize, signal, options.stillAllowed);
      if (rawRecords) writtenRecords = rawRecords;
    }

    const emptyTnf = Ndef.TNF_EMPTY ?? 0;
    const writtenContent = Array.isArray(writtenRecords)
      ? writtenRecords.filter((record) => record.tnf !== emptyTnf)
      : null;
    if (
      !writtenContent ||
      writtenContent.length !== 1 ||
      textFromNdef(writtenContent) !== payload
    ) {
      return {
        kind: "error",
        message: "The tag did not hold the code. Hold the phone still against it and try again.",
        writeStarted,
        ...(chipId ? { chipId } : {}),
      };
    }

    if (options.lock) {
      if (options.signal?.aborted) {
        return { kind: "written", locked: false, lockFailed: true, ...(chipId ? { chipId } : {}) };
      }
      /*
        A lock failure is not a write failure, and reporting it as one threw
        away good tags.

        `makeReadOnly` throwing used to fall through to the catch below, which
        says "the tag could not be written" — about a payload that had just
        been written AND read back. The field worker then retried, the tag now
        had data, and the next answer was "that tag already carries data, so it
        was left alone. Use a blank tag." So a correctly written collar was
        binned as another animal's, and the second tag they reached for was
        refused by the register, because this pet already has a live one. All
        of that from lock bits that did not take.

        The payload is on the tag and verified. Say so, say the lock did not
        take, and let somebody decide.
      */
      try {
        if (switchedFromNdef) {
          await NfcManager.close();
          await NfcManager.connect([NfcTech.Ndef]);
          switchedFromNdef = false;
        }
        await NfcManager.ndefHandler.makeReadOnly();
      } catch {
        return { kind: "written", locked: false, lockFailed: true, ...(chipId ? { chipId } : {}) };
      }
    }

    return { kind: "written", locked: options.lock, ...(chipId ? { chipId } : {}) };
  } catch (error) {
    /*
      A cancel before anything was sent to the chip is a plain cancel. A cancel
      after the write went out is not: the code may already be on the tag, so it
      is reported like a failed write, and the ID is kept for that tag.
    */
    if ((signal?.aborted || isCancellation(error)) && !writeStarted) return { kind: "cancelled" };

    return {
      kind: "error",
      message: writeStarted
        ? "The write was interrupted, so the tag may already hold this code. Hold the same tag to the phone and tap the button again to finish."
        : "The tag could not be written. Hold the phone flat against it and try again.",
      writeStarted,
      ...(writeStarted && chipId ? { chipId } : {}),
    };
  } finally {
    try {
      await NfcManager.cancelTechnologyRequest({ throwOnError: false });
    } catch {
      /* already closed */
    }
    signal?.removeEventListener("abort", cancel);
    // Idle again: stray taps go back to being silent.
    await readerSound(false);
  }
}

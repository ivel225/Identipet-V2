/**
 * Minimal Web NFC typings.
 *
 * TypeScript's DOM library does not ship these because Web NFC is available
 * only in Chromium on Android. Only the surface this app actually uses is
 * declared — deliberately not a full spec transcription.
 *
 * Spec: https://w3c.github.io/web-nfc/
 */

interface NDEFRecord {
  readonly recordType: string;
  readonly mediaType?: string;
  readonly id?: string;
  readonly data?: DataView;
  readonly encoding?: string;
  readonly lang?: string;
}

interface NDEFMessage {
  readonly records: readonly NDEFRecord[];
}

interface NDEFReadingEvent extends Event {
  readonly serialNumber: string;
  readonly message: NDEFMessage;
}

interface NDEFReaderEventMap {
  reading: NDEFReadingEvent;
  readingerror: Event;
}

declare class NDEFReader extends EventTarget {
  constructor();

  scan(options?: { signal?: AbortSignal }): Promise<void>;
  write(
    message: string | BufferSource | NDEFMessageInit,
    options?: { overwrite?: boolean; signal?: AbortSignal },
  ): Promise<void>;

  addEventListener<K extends keyof NDEFReaderEventMap>(
    type: K,
    listener: (this: NDEFReader, ev: NDEFReaderEventMap[K]) => unknown,
    options?: boolean | AddEventListenerOptions,
  ): void;
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
}

interface NDEFMessageInit {
  records: NDEFRecordInit[];
}

interface NDEFRecordInit {
  recordType: string;
  mediaType?: string;
  id?: string;
  encoding?: string;
  lang?: string;
  data?: unknown;
}

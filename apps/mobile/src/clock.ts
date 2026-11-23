/**
 * Two clocks, kept apart on purpose.
 *
 * UTC (`Date.now()`) is what is stored and shown, and what survives a restart.
 * It can jump: the person changes the time, the network corrects it, the phone
 * crosses into a zone set by hand. The monotonic clock (`performance.now()`)
 * never jumps, but only means something inside one run of the app.
 *
 * A stamp carries both, plus the id of the process that took it, so an elapsed
 * time can be measured monotonically when both ends were taken in the same run
 * of the app, and is labelled estimated when it could not be.
 */

function randomId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Changes every time the app process starts. */
export const PROCESS_ID = randomId();

export interface MonoStamp {
  processId: string;
  /** performance.now() in this process, milliseconds. */
  at: number;
}

let monoSource: () => number = () =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();

let processId = PROCESS_ID;

export function monoNow(): MonoStamp {
  return { processId, at: monoSource() };
}

/** Tests drive the clocks; nothing in the app calls these. */
export function setClockForTests(options: { mono?: () => number; processId?: string }): void {
  if (options.mono) monoSource = options.mono;
  if (options.processId) processId = options.processId;
}

export function currentProcessId(): string {
  return processId;
}

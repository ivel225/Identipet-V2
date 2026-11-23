/**
 * "Something was queued on this phone" — so the status line recounts at once.
 *
 * The capture screens tell the shell themselves, but work queued from other
 * places (an offline edit or tag link on a saved record, a correction in the
 * Queue) has no such route, and the header kept saying "0 waiting" until the
 * next poll. Every queue write calls `notifyQueued`; `useOutbox` listens.
 */
type Listener = () => void;
const listeners = new Set<Listener>();

export function onQueued(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyQueued(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A listener's failure is its own; the others still hear.
    }
  }
}

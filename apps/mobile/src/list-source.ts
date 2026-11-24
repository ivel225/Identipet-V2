/**
 * Which list Pets and Owners show: the server's page, or the phone's saved
 * copy of the register (offline-register.ts).
 *
 * With no signal the saved copy wins even over a page that was already open,
 * because that page is one stale page of results while the saved copy is the
 * whole register. The open page stays only when nothing is saved yet, so the
 * screen is never emptied for nothing.
 */
export function showSavedList(offline: boolean, savedCount: number, loadedCount: number): boolean {
  return offline && (savedCount > 0 || loadedCount === 0);
}

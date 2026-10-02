import { createContext, useContext, useEffect, useId } from "react";
import { UNSAVED_CHANGES_MESSAGE } from "@identipet/domain";

/**
 * "Discard changes?" before leaving a screen with unsaved input.
 *
 * The app's exits — Android's Back button, the back links, the tab bar, the
 * account menu — all close the current screen outright, and a form's state
 * goes with it. A half-typed household at a gate was one mis-tap from gone.
 *
 * Forms report here while they hold something unsaved; the shell asks before
 * any exit while anything is reported. A message says what would be lost,
 * because "a half-typed note" and "a tag code that can never be shown again"
 * are not the same size of loss.
 */
type Report = (id: string, message: string | null) => void;

const UnsavedContext = createContext<Report>(() => {});

export const UnsavedProvider = UnsavedContext.Provider;

/** The everyday message, shared with the website so both say the same thing. */
export const UNSAVED_INPUT = UNSAVED_CHANGES_MESSAGE;

/**
 * Report unsaved work while `message` is set; clear it with null.
 *
 * Cleared on unmount too, so a form that saved and closed never leaves a
 * stale warning behind for the next screen.
 */
export function useUnsavedChanges(message: string | null): void {
  const report = useContext(UnsavedContext);
  const id = useId();

  useEffect(() => {
    report(id, message);
    return () => report(id, null);
  }, [report, id, message]);
}

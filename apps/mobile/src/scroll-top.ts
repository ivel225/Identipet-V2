import { createContext, useContext } from "react";

/**
 * Scroll the page back to its top, from anywhere inside it.
 *
 * The app's body is one ScrollView shared by every screen, and the shell
 * already resets it when the tab, overlay or open record changes. What it
 * cannot see is a step INSIDE a screen: saving a household swaps the form for
 * the animal form, saving an animal clears the form and shows a banner, saving
 * an edit closes it and shows "Saved". None of those change the shell's state,
 * so the page stayed wherever the thumb had been — at the bottom, by the Save
 * button — and the confirmation appeared at the top, off screen. A save that
 * shows nothing reads as a save that did nothing.
 *
 * Screens call this after a step that replaces what is on screen.
 */
const ScrollTopContext = createContext<() => void>(() => {});

export const ScrollTopProvider = ScrollTopContext.Provider;

export function useScrollTop(): () => void {
  return useContext(ScrollTopContext);
}

"use client";

import { useEffect, useRef, useTransition, type InputHTMLAttributes } from "react";
import { usePathname, useRouter } from "next/navigation";

/** Long enough that a word typed at speed is one request, short enough to feel live. */
const SETTLE_MS = 250;

/**
 * A search box whose results follow the typing.
 *
 * The pages behind it already search from the URL (`?q=`), so this only moves
 * the URL along as somebody types, after a short pause. Everything else stays as
 * it was: the form still submits on Enter or its button, which is also what
 * happens with scripts off, and the URL is still the one a link or a reload
 * would use.
 *
 * Every other field in the same form (the species filter on Pets) goes along,
 * and so does anything already in the URL that the form does not carry
 * (`pageSize`). The page number does not: a new search starts on page one,
 * since page four of the old results means nothing for the new ones.
 *
 * `router.replace`, not `push`: one history entry per letter would make Back
 * walk through "B", "Ba", "Ban" before leaving the page.
 */
export function LiveSearchInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const router = useRouter();
  const pathname = usePathname();
  const [, startTransition] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const composing = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  function cancel() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }

  // An Enter or button press is a navigation of its own; a pending one would chase it.
  useEffect(() => {
    const form = input.current?.form;
    form?.addEventListener("submit", cancel);
    return () => {
      form?.removeEventListener("submit", cancel);
      cancel();
    };
  }, []);

  function schedule(form: HTMLFormElement | null) {
    if (!form) return;
    cancel();
    timer.current = setTimeout(() => {
      // Somebody who typed and then followed a link within the pause has left; stay left.
      if (window.location.pathname !== pathname) return;
      const params = new URLSearchParams(window.location.search);
      for (const [key, value] of new FormData(form)) {
        if (typeof value !== "string") continue;
        if (value.trim() === "") params.delete(key);
        else params.set(key, value);
      }
      params.delete("page");
      const query = params.toString();
      const next = query ? `${pathname}?${query}` : pathname;
      if (next === `${pathname}${window.location.search}`) return;
      startTransition(() => router.replace(next, { scroll: false }));
    }, SETTLE_MS);
  }

  return (
    <input
      {...props}
      ref={input}
      /*
        An input method builds one character from several keystrokes (Japanese
        kana to kanji, say). Searching the half-built text would match nothing
        useful, so the search waits for the character to be finished.
      */
      onCompositionStart={() => {
        composing.current = true;
        cancel();
      }}
      onCompositionEnd={(event) => {
        composing.current = false;
        schedule(event.currentTarget.form);
      }}
      onChange={(event) => {
        props.onChange?.(event);
        if (composing.current) return;
        schedule(event.currentTarget.form);
      }}
    />
  );
}

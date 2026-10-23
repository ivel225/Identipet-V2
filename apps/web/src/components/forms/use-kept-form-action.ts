"use client";

import type { PerformanceAttempt } from "@identipet/domain";
import { afterPaint, beginAttempt, complete } from "@/lib/perf/client";
import { startTransition, useActionState, useEffect, useRef, type FormEvent } from "react";
import {
  IDLE_FORM_STATE,
  UNSAVED_CHANGES_MESSAGE,
  UNSAVED_CHANGES_TITLE,
  type FormState,
} from "@identipet/domain";

type ServerFormAction = (state: FormState, data: FormData) => Promise<FormState>;

/**
 * Run a form's Server Action without throwing away what somebody typed.
 *
 * React 19 resets a form as soon as the action passed to `<form action>`
 * finishes — whatever the action returned. Every field goes back to its
 * `defaultValue`: empty on a new owner or pet, the STORED value on an edit. So
 * a refused submission cleared the whole form, and on an edit it did something
 * worse than clearing: it put the old record back, so a staff member who
 * corrected one field and mistyped another saw their correction silently undone.
 * `CreateAccountForm` had a comment promising "on a refusal the values stay",
 * written in good faith and untrue since the upgrade.
 *
 * ## How this avoids the reset
 *
 * The reset belongs to React's handling of `<form action>`. Submitting through
 * `onSubmit` instead — `preventDefault()`, then dispatching inside a transition
 * — reaches the same action through `useActionState` but never takes that path,
 * so nothing is reset. React checks `defaultPrevented` before running a form
 * action and passes it a null action in that case, which is also why keeping
 * `action={formAction}` on the element does not submit twice.
 *
 * `action` stays on the form for the moment before hydration: without it a
 * submission would be an ordinary GET, putting owner names and addresses in
 * the URL.
 *
 * ## And resets on success, explicitly
 *
 * A successful create should leave an empty form for the next record, which is
 * what the automatic reset used to provide on the path where it was wanted.
 * Most successful submissions navigate away, where this does nothing visible.
 *
 * Nothing about the server contract changes: the same actions, the same
 * FormState, the same 132 error returns, none of which needed to learn to echo
 * values back.
 */
export function useKeptFormAction(
  action: ServerFormAction,
  options: {
    /**
     * Ask "Discard changes?" before leaving with typed input — by a link,
     * a reload or closing the tab. The field app asks before every exit from
     * a form holding unsaved input; this is that rule for the website, for
     * the record forms that opt in. Off for sign-in and one-click panels.
     */
    warnOnLeave?: boolean;
    /**
     * Time each submission as a "save a record" attempt, for performance
     * timing: from pressing Save until the answer is shown — or, when the save
     * redirects to the record, until that page replaces this form.
     */
    timeSaves?: boolean;
  } = {},
) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, IDLE_FORM_STATE);
  const formRef = useRef<HTMLFormElement>(null);
  const dirty = useRef(false);
  const warnOnLeave = options.warnOnLeave ?? false;
  const timeSaves = options.timeSaves ?? false;
  /** The save being timed, from Save pressed to its answer on screen. */
  const saving = useRef<{
    attempt: PerformanceAttempt;
    startedOffline: boolean;
    /** The person left by a link or Back before the answer came. */
    leftByHand: boolean;
  } | null>(null);

  /*
    A save that is still waiting when this form unmounts either redirected to
    the record it saved (success) or was left by the person — a link, or Back.
    The second is noticed here, so it is recorded as abandoned, not as saved.
  */
  useEffect(() => {
    if (!timeSaves) return;
    const left = () => {
      if (saving.current) saving.current.leftByHand = true;
    };
    const onClick = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest?.("a[href]")) left();
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", left);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", left);
    };
  }, [timeSaves]);

  useEffect(() => {
    const timed = saving.current;
    if (timed && (state.status === "success" || state.status === "error")) {
      saving.current = null;
      timed.attempt.endWrite();
      const offline = timed.startedOffline ? "sent_after_offline" : null;
      afterPaint(() =>
        state.status === "success"
          ? complete(timed.attempt, "success", offline)
          : complete(timed.attempt, "refused", "not_saved"),
      );
    }
  }, [state]);

  // A save that redirected: this form is replaced by the record it saved.
  useEffect(
    () => () => {
      const timed = saving.current;
      if (!timed) return;
      saving.current = null;
      timed.attempt.endWrite();
      if (timed.leftByHand) {
        complete(timed.attempt, "abandoned");
        return;
      }
      afterPaint(() =>
        complete(timed.attempt, "success", timed.startedOffline ? "sent_after_offline" : null),
      );
    },
    [],
  );

  useEffect(() => {
    if (state.status === "success") {
      formRef.current?.reset();
      dirty.current = false;
    } else if (state.status === "error") {
      // A refused submission keeps what was typed, so it is still unsaved.
      dirty.current = true;
    }
  }, [state]);

  useEffect(() => {
    const form = formRef.current;
    if (!warnOnLeave || !form) return;

    const markDirty = () => {
      dirty.current = true;
    };

    // Reload and closing the tab: the browser shows its own wording here.
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirty.current) return;
      event.preventDefault();
      event.returnValue = "";
    };

    /*
      Links, in the capture phase so this runs before Next's <Link> handler,
      which checks defaultPrevented and stands down if this cancels. Only
      same-site navigation that would actually leave this page is asked about;
      new tabs, downloads and modified clicks leave the form where it is.
    */
    const onClick = (event: MouseEvent) => {
      if (!dirty.current || event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const link = (event.target as Element | null)?.closest?.("a[href]");
      if (!(link instanceof HTMLAnchorElement)) return;
      if (link.target === "_blank" || link.hasAttribute("download")) return;
      // A way forward the form itself offers — the conflict panel's "Open the
      // current version" — is the advice being followed, not an accident.
      if (link.closest("[data-leave-ok]")) return;

      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search)
        return;

      if (
        window.confirm(`${UNSAVED_CHANGES_TITLE}

${UNSAVED_CHANGES_MESSAGE}`)
      ) {
        dirty.current = false;
      } else {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    form.addEventListener("input", markDirty);
    form.addEventListener("change", markDirty);
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);

    return () => {
      form.removeEventListener("input", markDirty);
      form.removeEventListener("change", markDirty);
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [warnOnLeave]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    // The submitter's own name and value belong in the data, as they would on
    // a native submission.
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(event.currentTarget, submitter);

    /*
      Still unsaved until the server answers. Offline, the framework holds the
      submission in this page and retries it on reconnect — so a save pressed
      with no signal is exactly the unsaved work a reload or a link would
      throw away. A successful redirect is a programmatic navigation, which
      neither the link guard nor beforeunload sees, so it is never asked about.
    */
    if (timeSaves && !saving.current) {
      const attempt = beginAttempt("save_record");
      if (attempt) {
        attempt.startWrite();
        saving.current = { attempt, startedOffline: !navigator.onLine, leftByHand: false };
      }
    }
    startTransition(() => formAction(data));
  }

  return { state, formAction, pending, formRef, onSubmit };
}

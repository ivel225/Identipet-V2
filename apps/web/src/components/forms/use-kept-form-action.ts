"use client";

import { startTransition, useActionState, useEffect, useRef, type FormEvent } from "react";
import { IDLE_FORM_STATE, type FormState } from "@identipet/domain";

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
export function useKeptFormAction(action: ServerFormAction) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, IDLE_FORM_STATE);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state.status === "success") formRef.current?.reset();
  }, [state]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    // The submitter's own name and value belong in the data, as they would on
    // a native submission.
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(event.currentTarget, submitter);

    startTransition(() => formAction(data));
  }

  return { state, formAction, pending, formRef, onSubmit };
}

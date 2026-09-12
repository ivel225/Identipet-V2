"use client";

import { useKeptFormAction } from "@/components/forms/use-kept-form-action";
import { signIn } from "@/app/actions/auth";
import { FormMessage, PasswordField, TextField } from "@/components/forms/fields";

/**
 * The sign-in form.
 *
 * Uses the same field primitives as every other form in the application, so it
 * inherits the things that were fixed once and must not be re-litigated here:
 * a visible label rather than a placeholder, an error wired to the input with
 * `aria-describedby`, and a summary that TAKES FOCUS when a submit is refused.
 *
 * That last one matters more here than anywhere else. A failed sign-in is the
 * one error a person meets before they have any context for the interface, and
 * "nothing appeared to happen" is the worst possible first impression of a
 * system that holds household addresses.
 */
export function SignInForm() {
  const { state, formAction, pending, formRef, onSubmit } = useKeptFormAction(signIn);

  return (
    <form ref={formRef} action={formAction} onSubmit={onSubmit} className="space-y-4">
      <FormMessage status={state.status} message={state.message} />

      <fieldset className="space-y-4" disabled={pending}>
        <legend className="sr-only">Account details</legend>

        <TextField
          id="email"
          name="email"
          label="Email address"
          type="email"
          required
          autoComplete="username"
          errors={state.fieldErrors?.email}
        />

        <PasswordField
          id="password"
          name="password"
          label="Password"
          required
          autoComplete="current-password"
          errors={state.fieldErrors?.password}
        />
      </fieldset>

      <button
        type="submit"
        disabled={pending}
        className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover shadow-resting flex min-h-12 w-full items-center justify-center rounded-md px-4 text-[0.9375rem] font-medium transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.99] disabled:opacity-60"
      >
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}

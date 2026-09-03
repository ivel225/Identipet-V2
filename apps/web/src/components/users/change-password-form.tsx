"use client";

import { useActionState } from "react";
import { changePassword } from "@/app/actions/account";
import { FormMessage } from "@/components/forms/fields";
import { Card } from "@/components/ui/primitives";
import { IDLE_FORM_STATE, MIN_PASSWORD_LENGTH, type FormState } from "@identipet/domain";

/**
 * Change your own password.
 *
 * Two fields rather than one. Nobody can read back what they typed, and a
 * password set by a typo locks somebody out of the thing they were trying to
 * secure — on a municipal field phone, at the start of a shift, that is a
 * genuinely expensive mistake. The match is checked on the server too; this
 * one just fails faster.
 *
 * No "current password" field. The session is the proof of who this is, and
 * Supabase Auth is already deciding that on every request. Asking for it again
 * would be a second, weaker check in front of one that already holds.
 */
export function ChangePasswordForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(
    changePassword,
    IDLE_FORM_STATE,
  );

  return (
    <Card>
      <p className="font-medium">Change your password</p>
      <p className="text-text-muted mt-1 text-sm">
        If an administrator gave you a one-time password, replace it here. Until you do, anybody who
        saw it can sign in as you.
      </p>

      <form action={action} className="border-border-base mt-3 space-y-3 border-t pt-3">
        <FormMessage status={state.status} message={state.message} />

        <div>
          <label htmlFor="new-password" className="mb-1 block text-sm font-medium">
            New password
          </label>
          <p className="text-text-subtle mb-1 text-xs">
            At least {MIN_PASSWORD_LENGTH} characters. A short phrase you can remember beats a short
            one you cannot.
          </p>
          <input
            id="new-password"
            name="newPassword"
            type="password"
            autoComplete="new-password"
            aria-invalid={state.fieldErrors?.newPassword?.length ? true : undefined}
            className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
          />
          {state.fieldErrors?.newPassword?.length ? (
            <p className="text-danger mt-1 text-xs">{state.fieldErrors.newPassword.join(" ")}</p>
          ) : null}
        </div>

        <div>
          <label htmlFor="confirm-password" className="mb-1 block text-sm font-medium">
            Type it again
          </label>
          <input
            id="confirm-password"
            name="confirmPassword"
            type="password"
            autoComplete="new-password"
            aria-invalid={state.fieldErrors?.confirmPassword?.length ? true : undefined}
            className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
          />
          {state.fieldErrors?.confirmPassword?.length ? (
            <p className="text-danger mt-1 text-xs">
              {state.fieldErrors.confirmPassword.join(" ")}
            </p>
          ) : null}
        </div>

        <button
          type="submit"
          disabled={pending}
          className="bg-primary text-primary-fg hover:bg-primary-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium disabled:opacity-60"
        >
          {pending ? "Saving…" : "Change password"}
        </button>
      </form>
    </Card>
  );
}

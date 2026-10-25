"use client";

import { changePassword } from "@/app/actions/account";
import { FormMessage, PasswordField } from "@/components/forms/fields";
import { Card } from "@/components/ui/primitives";
import { MIN_PASSWORD_LENGTH } from "@identipet/domain";
import { useKeptFormAction } from "@/components/forms/use-kept-form-action";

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
  const { state, formAction, pending, formRef, onSubmit } = useKeptFormAction(changePassword);

  return (
    <Card>
      <p className="font-medium">Change your password</p>
      <p className="text-text-muted mt-1 text-sm">
        If an administrator gave you a one-time password, replace it here. Until you do, anybody who
        saw it can sign in as you.
      </p>

      <form
        ref={formRef}
        action={formAction}
        onSubmit={onSubmit}
        className="border-border-base mt-3 space-y-3 border-t pt-3"
      >
        <FormMessage status={state.status} message={state.message} />

        <PasswordField
          id="current-password"
          name="currentPassword"
          label="Current password"
          hint="The one you signed in with, or the one-time password you were given."
          autoComplete="current-password"
          errors={state.fieldErrors?.currentPassword}
        />

        <PasswordField
          id="new-password"
          name="newPassword"
          label="New password"
          hint={`At least ${MIN_PASSWORD_LENGTH} characters. A short phrase you can remember beats a short one you cannot.`}
          autoComplete="new-password"
          errors={state.fieldErrors?.newPassword}
        />

        <PasswordField
          id="confirm-password"
          name="confirmPassword"
          label="Type it again"
          autoComplete="new-password"
          errors={state.fieldErrors?.confirmPassword}
        />

        <button
          type="submit"
          disabled={pending}
          className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium disabled:opacity-60"
        >
          {pending ? "Saving…" : "Change password"}
        </button>
      </form>
    </Card>
  );
}

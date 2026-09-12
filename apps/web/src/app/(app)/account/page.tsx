import { PageHeader } from "@/components/ui/primitives";
import { ChangePasswordForm } from "@/components/users/change-password-form";
import { DATA_SOURCE } from "@/lib/data/source";
import { getViewer } from "@/lib/session/viewer";
import { ROLE_LABELS } from "@identipet/domain";

export const metadata = { title: "Your account" };

/**
 * Your own account.
 *
 * Gated on nothing but being signed in, unlike every other page under this
 * layout. Field Personnel cannot reach user management and must still be able
 * to change their own password — an administrator handing somebody a one-time
 * password and telling them to replace it only works if there is somewhere to
 * replace it.
 */
export default async function AccountPage() {
  const viewer = await getViewer();
  if (!viewer) return null;

  return (
    <>
      <PageHeader
        parent={{ href: "/", label: "Dashboard" }}
        title="Your account"
        description="Who you are signed in as, and your password."
      />

      <dl className="border-border-base bg-surface-raised shadow-resting mb-3 grid gap-x-6 gap-y-2 rounded-md border p-4 text-sm sm:grid-cols-2 sm:p-5">
        <div>
          <dt className="text-text-subtle text-xs font-medium tracking-wide uppercase">Name</dt>
          <dd className="mt-0.5 font-medium">{viewer.profile.displayName}</dd>
        </div>
        <div>
          <dt className="text-text-subtle text-xs font-medium tracking-wide uppercase">Role</dt>
          <dd className="mt-0.5 font-medium">{ROLE_LABELS[viewer.role]}</dd>
        </div>
      </dl>

      {/*
        Fixtures mode has no accounts, so the form would refuse everything.
        Saying so here beats letting somebody type a password twice and be told
        by the server that this backend has none — the same call the sign-in
        page makes for the same reason.
      */}
      {DATA_SOURCE === "supabase" ? (
        <ChangePasswordForm />
      ) : (
        <p className="border-border-base bg-surface-raised text-text-muted rounded-md border p-4 text-sm sm:p-5">
          This server runs on fixture data and has no accounts, so there is no password to change.
          The role switcher in the header is standing in for signing in.
        </p>
      )}

      <p className="text-text-subtle mt-4 text-xs">
        Changing your password signs out other devices you are signed in on. It does not sign you
        out here.
      </p>
    </>
  );
}

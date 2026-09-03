import { PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { CreateAccountForm, UserAdmin } from "@/components/users/user-admin";
import { listCapabilityGrants, listProfiles } from "@/lib/data/repository";
import { requireCapability } from "@/lib/session/guard";
import { getViewer } from "@/lib/session/viewer";

export const metadata = { title: "User Management" };

export default async function UsersPage() {
  const { allowed } = await requireCapability("manage_users");
  if (!allowed) return <PermissionDeniedState what="user management" />;

  const viewer = await getViewer();
  if (!viewer) return null;

  const [profiles, grants] = await Promise.all([listProfiles(), listCapabilityGrants()]);

  return (
    <>
      <PageHeader
        title="User management"
        description="Roles, activation, and per-person permission exceptions. Every change is audited."
      />

      <CreateAccountForm />

      <UserAdmin profiles={profiles} grants={grants} currentUserId={viewer.profile.id} />

      <p className="text-text-subtle mt-4 text-xs">
        Accounts are deactivated, never deleted — audit and scan history reference them. Exceptions
        are recorded in both directions, so a withheld permission is a record with a reason rather
        than an unexplained absence.
      </p>
    </>
  );
}

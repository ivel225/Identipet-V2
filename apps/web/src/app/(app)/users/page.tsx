import { PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { CreateAccountForm, UserAdmin } from "@/components/users/user-admin";
import { listCapabilityGrants, listProfiles, listTrustedDevices } from "@/lib/data/repository";
import { requireCapability } from "@/lib/session/guard";
import { getViewer } from "@/lib/session/viewer";

export const metadata = { title: "User Management" };

export default async function UsersPage() {
  const { allowed } = await requireCapability("manage_users");
  if (!allowed) return <PermissionDeniedState what="user management" />;

  const viewer = await getViewer();
  if (!viewer) return null;

  const [profiles, grants, devices] = await Promise.all([
    listProfiles(),
    listCapabilityGrants(),
    listTrustedDevices(),
  ]);

  return (
    <>
      <PageHeader
        title="User management"
        description="Roles, activation, and per-person permission exceptions. Every change is audited."
      />

      <CreateAccountForm />

      <UserAdmin
        profiles={profiles}
        grants={grants}
        devices={devices}
        currentUserId={viewer.profile.id}
      />
    </>
  );
}

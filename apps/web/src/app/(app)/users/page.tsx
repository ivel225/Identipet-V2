import { PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { CreateAccountForm, UserAdmin } from "@/components/users/user-admin";
import { listCapabilityGrants, listProfiles, listTrustedDevices } from "@/lib/data/repository";
import { requireCapability } from "@/lib/session/guard";
import { getViewer } from "@/lib/session/viewer";
import { pageArray } from "@/lib/data/array-page";
import { pageParam, pageSizeParam } from "@/lib/data/page-request";
import { Pagination } from "@/components/ui/pagination";

export const metadata = { title: "User management" };

export default async function UsersPage({ searchParams }: PageProps<"/users">) {
  const { allowed } = await requireCapability("manage_users");
  if (!allowed) return <PermissionDeniedState what="user management" />;

  const viewer = await getViewer();
  if (!viewer) return null;
  const params = await searchParams;
  const profilesPage = pageArray(await listProfiles(), {
    page: pageParam(params.page),
    pageSize: pageSizeParam(params.pageSize),
  });

  const [grants, devices] = await Promise.all([listCapabilityGrants(), listTrustedDevices()]);

  return (
    <>
      <PageHeader
        title="User management"
        description="Roles, activation, and per-person permission exceptions. Every change is audited."
      />

      <CreateAccountForm />

      <UserAdmin
        profiles={profilesPage.rows}
        grants={grants}
        devices={devices}
        currentUserId={viewer.profile.id}
      />
      <Pagination
        page={profilesPage}
        base="/users"
        params={{ pageSize: typeof params.pageSize === "string" ? params.pageSize : undefined }}
        noun={{ one: "user", many: "users" }}
      />
    </>
  );
}

import { Badge, Card, PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { listProfiles } from "@/lib/data/repository";
import { ROLE_LABELS } from "@/lib/domain/capabilities";
import { requireCapability } from "@/lib/session/guard";

export const metadata = { title: "User Management" };

export default async function UsersPage() {
  const { allowed } = await requireCapability("manage_users");
  if (!allowed) return <PermissionDeniedState what="user management" />;

  const profiles = await listProfiles();

  return (
    <>
      <PageHeader title="User management" description="Staff accounts and their roles." />

      <ul className="space-y-2">
        {profiles.map((profile) => (
          <li key={profile.id}>
            <Card>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium">{profile.displayName}</span>
                <Badge tone="primary">{ROLE_LABELS[profile.role]}</Badge>
                <Badge tone={profile.active ? "success" : "neutral"}>
                  {profile.active ? "Active" : "Deactivated"}
                </Badge>
              </div>
            </Card>
          </li>
        ))}
      </ul>

      <p className="text-text-subtle mt-3 text-xs">
        Role changes, activation and per-person capability exceptions are built in Chunk 20.
        Accounts are deactivated, never deleted — audit and scan history reference them.
      </p>
    </>
  );
}

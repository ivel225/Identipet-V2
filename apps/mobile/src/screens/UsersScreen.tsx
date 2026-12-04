import { useState } from "react";
import { View } from "react-native";
import { Text } from "../components/text";
import {
  ALL_CAPABILITIES,
  ROLE_LABELS,
  capabilitiesFor,
  grantExpiryDate,
  pilotDateOf,
  type Capability,
  type CapabilityGrant,
  type Profile,
  type TrustedDevice,
  type UserRole,
} from "@identipet/domain";
import {
  Badge,
  Banner,
  Button,
  Card,
  CardTitle,
  Chip,
  EmptyState,
  Field,
  Hint,
  PageHeader,
  SectionLabel,
  useStyles,
} from "../components/ui";
import { Select } from "../components/select";
import { fetchUserAdmin, userAction, type RequestIdentity, type UserActionResult } from "../api";
import { useBrowse, useIdentity } from "../use-register";
import { PageFooter } from "../components/page-footer";
import { useListView, useLocalPage } from "../use-list-view";
import { pageMetaIn, serverPageOf } from "../server-page";
import { useSession } from "../use-session";
import { UNSAVED_INPUT, useUnsavedChanges } from "../unsaved";

/**
 * Staff administration, on the phone.
 *
 * The console's /users page: every account, its effective permissions, its
 * exceptions and devices, and the same four panels — change role, deactivate
 * or reactivate, permission exception, reset password — plus creating an
 * account. Every action goes through /api/users, which calls the SAME rule
 * functions as the console's forms, so the guards that matter most hold here
 * exactly as there: an administrator cannot demote, deactivate, or remove
 * manage_users from themselves, and every change needs a reason and is audited.
 *
 * A new account's password, or a reset one, is shown once and never again.
 */

const ROLES: UserRole[] = ["administrator", "veterinary_staff", "field_personnel"];

type Note = { ok: boolean; text: string; secret?: { label: string; value: string } };

export function UsersScreen({ baseUrl, role }: { baseUrl: string; role: UserRole }) {
  const styles = useStyles();
  const identity = useIdentity(baseUrl, role);
  const { session } = useSession();
  // One page of staff, 20 to a page, asked of the server. Hooks before the early returns.
  const staffView = useListView("users:staff", "");
  const admin = useBrowse(
    async () => fetchUserAdmin(await identity(), staffView.page),
    [identity, staffView.page],
  );
  const [note, setNote] = useState<Note | null>(null);

  const report = (result: UserActionResult) => {
    if (result.kind === "done") {
      setNote({ ok: true, text: result.message, secret: result.oneTimeSecret });
      admin.reload();
      return true;
    }
    setNote({ ok: false, text: result.message });
    return false;
  };

  const staffPage = {
    ...serverPageOf(admin.data?.profiles ?? [], pageMetaIn(admin.data), staffView.page),
    setPage: staffView.setPage,
  };

  if (admin.problem && !admin.data) {
    return (
      <Banner
        tone={admin.problem.kind === "offline" ? "warn" : "bad"}
        title={admin.problem.kind === "offline" ? "No connection" : "Not available to you"}
      >
        <Text style={styles.bodyText}>{admin.problem.message}</Text>
      </Banner>
    );
  }
  if (!admin.data) return <EmptyState title="Loading staff…" />;

  const { grants, devices } = admin.data;

  return (
    <View style={{ gap: 16 }}>
      <PageHeader title="User management">
        Roles, access and permission exceptions. Every change needs a reason and is audited.
      </PageHeader>

      {note ? <NoteBanner note={note} onDismiss={() => setNote(null)} /> : null}

      <CreateAccount identity={identity} onDone={report} />

      <SectionLabel>Staff · {staffPage.total}</SectionLabel>
      {staffPage.rows.map((profile) => (
        <StaffCard
          key={profile.id}
          profile={profile}
          grants={grants.filter((g) => g.profileId === profile.id)}
          devices={devices
            .filter((d) => d.profileId === profile.id)
            .sort((a, b) => (a.registeredAt < b.registeredAt ? 1 : -1))}
          isSelf={session?.profileId === profile.id}
          identity={identity}
          onDone={report}
        />
      ))}
      <PageFooter
        page={staffPage.page}
        pageCount={staffPage.pageCount}
        total={staffPage.total}
        shown={staffPage.rows.length}
        onPage={staffPage.setPage}
      />
    </View>
  );
}

/** The outcome, and a one-time password when there is one — shown once. */
function NoteBanner({ note, onDismiss }: { note: Note; onDismiss: () => void }) {
  const styles = useStyles();
  return (
    <Banner tone={note.ok ? "ok" : "bad"} title={note.ok ? "Done" : "Not done"}>
      <Text style={styles.bodyText}>{note.text}</Text>
      {note.secret ? (
        <>
          <Text style={[styles.label, { marginTop: 8 }]}>{note.secret.label}</Text>
          <Text selectable style={{ fontFamily: "monospace", fontSize: 16, marginTop: 4 }}>
            {note.secret.value}
          </Text>
          <Hint>
            Shown this once and not stored. Give it to the person directly; they should change it in
            Settings after signing in.
          </Hint>
        </>
      ) : null}
      <Button label="Dismiss" variant="secondary" onPress={onDismiss} />
    </Banner>
  );
}

function CreateAccount({
  identity,
  onDone,
}: {
  identity: () => Promise<RequestIdentity>;
  onDone: (result: UserActionResult) => boolean;
}) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [newRole, setNewRole] = useState<UserRole>("field_personnel");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);

  useUnsavedChanges(open && (email !== "" || name !== "" || reason !== "") ? UNSAVED_INPUT : null);

  async function create() {
    setBusy(true);
    try {
      const result = await userAction(
        "create",
        { email, displayName: name, role: newRole, reason },
        await identity(),
      );
      setErrors(result.kind === "invalid" ? result.fieldErrors : {});
      if (onDone(result)) {
        setOpen(false);
        setEmail("");
        setName("");
        setReason("");
      }
    } finally {
      setBusy(false);
    }
  }

  if (!open)
    return <Button label="Create an account" icon="owners" onPress={() => setOpen(true)} />;

  return (
    <Card>
      <CardTitle>Create an account</CardTitle>
      <Field
        label="Email"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        autoCapitalize="none"
        error={errors.email?.join(" ")}
      />
      <Field
        label="Display name"
        value={name}
        onChangeText={setName}
        autoCapitalize="words"
        error={errors.displayName?.join(" ")}
      />
      <RoleChips value={newRole} onChange={setNewRole} />
      <Field
        label="Reason"
        value={reason}
        onChangeText={setReason}
        multiline
        error={errors.reason?.join(" ")}
      />
      <Button label="Create account" onPress={() => void create()} busy={busy} />
      <Button label="Cancel" variant="secondary" onPress={() => setOpen(false)} disabled={busy} />
    </Card>
  );
}

function RoleChips({ value, onChange }: { value: UserRole; onChange: (role: UserRole) => void }) {
  const styles = useStyles();
  return (
    <>
      <Text style={styles.label}>Role</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {ROLES.map((option) => (
          <Chip
            key={option}
            label={ROLE_LABELS[option]}
            active={value === option}
            onPress={() => onChange(option)}
          />
        ))}
      </View>
    </>
  );
}

type Panel = "none" | "role" | "activation" | "capability" | "password";

function StaffCard({
  profile,
  grants,
  devices,
  isSelf,
  identity,
  onDone,
}: {
  profile: Profile;
  grants: CapabilityGrant[];
  devices: TrustedDevice[];
  isSelf: boolean;
  identity: () => Promise<RequestIdentity>;
  onDone: (result: UserActionResult) => boolean;
}) {
  const styles = useStyles();
  const [panel, setPanel] = useState<Panel>("none");
  const [busy, setBusy] = useState(false);

  const effective = new Set(
    capabilitiesFor({
      role: profile.role,
      active: profile.active,
      grants: Object.fromEntries(grants.map((g) => [g.capability, g.granted])),
    }),
  );

  async function act(
    action: Parameters<typeof userAction>[0],
    fields: Record<string, string | boolean>,
  ) {
    setBusy(true);
    try {
      const result = await userAction(
        action,
        { profileId: profile.id, ...fields },
        await identity(),
      );
      if (onDone(result)) setPanel("none");
      return result;
    } finally {
      setBusy(false);
    }
  }

  /*
    Newest device first, numbered like every other list. This replaces the
    "Show N older devices" toggle, which was a "show more" by another name.
  */
  const devicePage = useLocalPage(devices);

  return (
    <Card>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text style={styles.listRowTitle}>{profile.displayName}</Text>
        <Badge tone="info" mark="dot">
          {ROLE_LABELS[profile.role]}
        </Badge>
        <Badge tone={profile.active ? "success" : "neutral"} mark="dot">
          {profile.active ? "Active" : "Deactivated"}
        </Badge>
        {isSelf ? <Hint>(you)</Hint> : null}
      </View>

      <Text style={[styles.sectionLabel, { marginTop: 10 }]}>Effective permissions</Text>
      {effective.size === 0 ? (
        <Hint>
          {profile.role === "field_personnel"
            ? "None. Field Personnel can still scan tags and view registered owners and pets; ask an administrator if exact household locations are needed."
            : "None. This account is deactivated."}
        </Hint>
      ) : (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
          {ALL_CAPABILITIES.filter((c) => effective.has(c)).map((capability) => (
            <Badge
              key={capability}
              tone={grants.some((g) => g.capability === capability) ? "info" : "neutral"}
              mark="ring"
            >
              {`${capability}${grants.some((g) => g.capability === capability) ? " · granted" : ""}`}
            </Badge>
          ))}
        </View>
      )}

      {grants.length > 0 ? (
        <>
          <Text style={[styles.sectionLabel, { marginTop: 10 }]}>Exceptions</Text>
          {grants.map((grant) => (
            <View key={grant.id} style={{ marginTop: 6 }}>
              <Text style={styles.bodyText}>
                {grant.capability} {grant.granted ? "granted" : "withheld"} · by{" "}
                {grant.grantedByName}
                {grant.expiresAt
                  ? ` · expires ${grantExpiryDate(grant.expiresAt)}`
                  : " · no expiry"}
              </Text>
              <Hint>{grant.reason}</Hint>
              <Button
                label="Remove exception"
                variant="secondary"
                busy={busy}
                onPress={() => void act("clear", { capability: grant.capability })}
              />
            </View>
          ))}
        </>
      ) : null}

      {devices.length > 0 ? (
        <>
          <Text style={[styles.sectionLabel, { marginTop: 10 }]}>Devices</Text>
          {devicePage.rows.map((device) => (
            <DeviceRow
              key={device.id}
              device={device}
              busy={busy}
              onRevoke={(reason) => act("revoke_device", { deviceId: device.id, reason })}
            />
          ))}
          <PageFooter
            page={devicePage.page}
            pageCount={devicePage.pageCount}
            total={devicePage.total}
            shown={devicePage.rows.length}
            onPage={devicePage.setPage}
          />
        </>
      ) : null}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
        {/* Spoken with the person's name: every card carries these same four. */}
        <Chip
          label="Change role"
          accessibilityLabel={`Change role for ${profile.displayName}`}
          active={panel === "role"}
          onPress={() => setPanel(panel === "role" ? "none" : "role")}
        />
        <Chip
          label={profile.active ? "Deactivate" : "Reactivate"}
          accessibilityLabel={`${profile.active ? "Deactivate" : "Reactivate"} ${profile.displayName}`}
          active={panel === "activation"}
          onPress={() => setPanel(panel === "activation" ? "none" : "activation")}
        />
        <Chip
          label="Set permission exception"
          accessibilityLabel={`Set permission exception for ${profile.displayName}`}
          active={panel === "capability"}
          onPress={() => setPanel(panel === "capability" ? "none" : "capability")}
        />
        <Chip
          label="Reset password"
          accessibilityLabel={`Reset password for ${profile.displayName}`}
          active={panel === "password"}
          onPress={() => setPanel(panel === "password" ? "none" : "password")}
        />
      </View>

      {panel === "role" ? (
        <RolePanel
          profile={profile}
          isSelf={isSelf}
          busy={busy}
          onSubmit={(fields) => act("role", fields)}
        />
      ) : null}
      {panel === "activation" ? (
        <ReasonPanel
          title={
            profile.active
              ? `Deactivate ${profile.displayName}`
              : `Reactivate ${profile.displayName}`
          }
          hint={
            profile.active
              ? isSelf
                ? "You cannot deactivate your own account."
                : "They will be signed out and cannot sign in. Their history is retained."
              : "They will be able to sign in again."
          }
          action={profile.active ? "Deactivate" : "Reactivate"}
          busy={busy}
          onSubmit={(reason) => act("active", { active: !profile.active, reason })}
        />
      ) : null}
      {panel === "capability" ? (
        <CapabilityPanel busy={busy} onSubmit={(fields) => act("grant", fields)} />
      ) : null}
      {panel === "password" ? (
        <ReasonPanel
          title={`Reset ${profile.displayName}'s password`}
          hint="They are signed out everywhere and need the one-time password shown afterwards."
          action="Reset password"
          busy={busy}
          onSubmit={(reason) => act("reset", { reason })}
        />
      ) : null}
    </Card>
  );
}

function DeviceRow({
  device,
  busy,
  onRevoke,
}: {
  device: TrustedDevice;
  busy: boolean;
  onRevoke: (reason: string) => Promise<UserActionResult>;
}) {
  const styles = useStyles();
  const [reason, setReason] = useState("");
  const [open, setOpen] = useState(false);

  return (
    <View style={{ marginTop: 6 }}>
      <Text style={styles.bodyText}>
        {device.label}
        {device.revokedAt
          ? ` · revoked ${pilotDateOf(device.revokedAt) ?? ""}${device.revokedByName ? ` by ${device.revokedByName}` : ""}`
          : ` · registered ${pilotDateOf(device.registeredAt) ?? ""}`}
      </Text>
      {device.revokedAt ? null : open ? (
        <>
          <Field
            label="Reason (optional)"
            value={reason}
            onChangeText={setReason}
            hint="Its next request is refused; a phone left switched off keeps what it has until opened."
          />
          <Button label="Revoke this device" busy={busy} onPress={() => void onRevoke(reason)} />
          <Button label="Cancel" variant="secondary" onPress={() => setOpen(false)} />
        </>
      ) : (
        <Button
          label="Revoke"
          // Every device row has one; say which device.
          accessibilityLabel={`Revoke ${device.label}`}
          variant="secondary"
          onPress={() => setOpen(true)}
        />
      )}
    </View>
  );
}

function RolePanel({
  profile,
  isSelf,
  busy,
  onSubmit,
}: {
  profile: Profile;
  isSelf: boolean;
  busy: boolean;
  onSubmit: (fields: Record<string, string>) => Promise<UserActionResult>;
}) {
  const [nextRole, setNextRole] = useState<UserRole>(profile.role);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  useUnsavedChanges(reason !== "" ? UNSAVED_INPUT : null);

  return (
    <View style={{ marginTop: 10 }}>
      {isSelf ? <Hint>You cannot demote yourself.</Hint> : null}
      <RoleChips value={nextRole} onChange={setNextRole} />
      <Field
        label="Reason"
        value={reason}
        onChangeText={setReason}
        multiline
        error={errors.reason?.join(" ")}
      />
      <Button
        label="Change role"
        busy={busy}
        onPress={async () => {
          const result = await onSubmit({ role: nextRole, reason });
          setErrors(result.kind === "invalid" ? result.fieldErrors : {});
          if (result.kind === "done") setReason("");
        }}
      />
    </View>
  );
}

function ReasonPanel({
  title,
  hint,
  action,
  busy,
  onSubmit,
}: {
  title: string;
  hint: string;
  action: string;
  busy: boolean;
  onSubmit: (reason: string) => Promise<UserActionResult>;
}) {
  const styles = useStyles();
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  useUnsavedChanges(reason !== "" ? UNSAVED_INPUT : null);

  return (
    <View style={{ marginTop: 10 }}>
      <Text style={styles.listRowTitle}>{title}</Text>
      <Hint>{hint}</Hint>
      <Field
        label="Reason"
        value={reason}
        onChangeText={setReason}
        multiline
        error={errors.reason?.join(" ")}
      />
      <Button
        label={action}
        busy={busy}
        onPress={async () => {
          const result = await onSubmit(reason);
          setErrors(result.kind === "invalid" ? result.fieldErrors : {});
          if (result.kind === "done") setReason("");
        }}
      />
    </View>
  );
}

function CapabilityPanel({
  busy,
  onSubmit,
}: {
  busy: boolean;
  onSubmit: (fields: Record<string, string | boolean>) => Promise<UserActionResult>;
}) {
  const styles = useStyles();
  const [capability, setCapability] = useState<Capability>(ALL_CAPABILITIES[0]!);
  const [granted, setGranted] = useState(true);
  const [reason, setReason] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  useUnsavedChanges(reason !== "" || expiresAt !== "" ? UNSAVED_INPUT : null);

  return (
    <View style={{ marginTop: 10, gap: 6 }}>
      <Text style={styles.label}>Permission</Text>
      <Select
        label="Permission"
        value={capability}
        options={ALL_CAPABILITIES.map((c) => ({ id: c, label: c }))}
        onChange={(value) => setCapability(value as Capability)}
      />
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Chip label="Grant" active={granted} onPress={() => setGranted(true)} />
        <Chip label="Withhold" active={!granted} onPress={() => setGranted(false)} />
      </View>
      <Field
        label="Reason"
        value={reason}
        onChangeText={setReason}
        multiline
        error={errors.reason?.join(" ")}
      />
      <Field
        label="Expires (optional)"
        value={expiresAt}
        onChangeText={setExpiresAt}
        placeholder="YYYY-MM-DD"
        autoCapitalize="none"
        hint="Leave blank for no expiry."
        error={errors.expiresAt?.join(" ")}
      />
      <Button
        label="Save exception"
        busy={busy}
        onPress={async () => {
          const result = await onSubmit({ capability, granted, reason, expiresAt });
          setErrors(result.kind === "invalid" ? result.fieldErrors : {});
          if (result.kind === "done") {
            setReason("");
            setExpiresAt("");
          }
        }}
      />
    </View>
  );
}

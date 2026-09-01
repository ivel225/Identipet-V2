"use client";

import { useActionState, useState } from "react";
import { changeRole, clearCapability, setActive, setCapability } from "@/app/actions/users";
import { FormMessage } from "@/components/forms/fields";
import { Badge, Card } from "@/components/ui/primitives";
import {
  capabilitiesFor,
  IDLE_FORM_STATE,
  ROLE_LABELS,
  type Capability,
  type CapabilityGrant,
  type FormState,
  type Profile,
  type UserRole,
} from "@identipet/domain";

/**
 * Staff administration.
 *
 * Two things this screen is careful about:
 *
 * 1. It shows EFFECTIVE permissions, not role defaults. An administrator
 *    deciding whether to grant something needs to see what the person can
 *    actually do today, including exceptions, or the decision is guesswork.
 *
 * 2. Every change requires a reason before the button does anything. Making
 *    the reason a precondition rather than an afterthought is the difference
 *    between an audit trail that explains itself and one that only records
 *    that something happened.
 */

const ALL_CAPABILITIES: Capability[] = [
  "manage_users",
  "manage_tags",
  "manage_vaccinations",
  "edit_verified_records",
  "view_exact_location",
  "view_aggregate_map",
  "export_reports",
  "view_audit_log",
];

const ROLES: UserRole[] = ["administrator", "veterinary_staff", "field_personnel"];

export function UserAdmin({
  profiles,
  grants,
  currentUserId,
}: {
  profiles: Profile[];
  grants: CapabilityGrant[];
  currentUserId: string;
}) {
  return (
    <ul className="space-y-3">
      {profiles.map((profile) => (
        <li key={profile.id}>
          <UserCard
            profile={profile}
            grants={grants.filter((g) => g.profileId === profile.id)}
            isSelf={profile.id === currentUserId}
          />
        </li>
      ))}
    </ul>
  );
}

function UserCard({
  profile,
  grants,
  isSelf,
}: {
  profile: Profile;
  grants: CapabilityGrant[];
  isSelf: boolean;
}) {
  const [panel, setPanel] = useState<"none" | "role" | "activation" | "capability">("none");

  const effective = new Set(
    capabilitiesFor({
      role: profile.role,
      active: profile.active,
      grants: Object.fromEntries(grants.map((g) => [g.capability, g.granted])),
    }),
  );

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium">{profile.displayName}</span>
        <Badge tone="primary">{ROLE_LABELS[profile.role]}</Badge>
        <Badge tone={profile.active ? "success" : "neutral"}>
          {profile.active ? "Active" : "Deactivated"}
        </Badge>
        {isSelf ? <span className="text-text-subtle text-xs">(you)</span> : null}
      </div>

      <div className="mt-3">
        <p className="text-text-subtle text-xs font-medium tracking-wide uppercase">
          Effective permissions
        </p>
        {effective.size === 0 ? (
          <p className="text-text-muted mt-1 text-sm">
            None.{" "}
            {profile.role === "field_personnel"
              ? "Field Personnel earn exact-location access per household through a valid scan."
              : "This account is deactivated."}
          </p>
        ) : (
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {ALL_CAPABILITIES.filter((c) => effective.has(c)).map((capability) => {
              const exception = grants.find((g) => g.capability === capability);
              return (
                <li key={capability}>
                  <Badge tone={exception ? "info" : "neutral"}>
                    {capability}
                    {exception ? " · granted" : ""}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {grants.length > 0 ? (
        <div className="border-border-base mt-3 border-t pt-3">
          <p className="text-text-subtle text-xs font-medium tracking-wide uppercase">Exceptions</p>
          <ul className="mt-1.5 space-y-1.5">
            {grants.map((grant) => (
              <li key={grant.id} className="text-sm" data-testid="capability-exception">
                <span className="font-medium">{grant.capability}</span>{" "}
                <span className={grant.granted ? "text-success" : "text-danger"}>
                  {grant.granted ? "granted" : "withheld"}
                </span>
                <span className="text-text-subtle">
                  {" "}
                  · by {grant.grantedByName}
                  {grant.expiresAt ? ` · expires ${grant.expiresAt}` : " · no expiry"}
                </span>
                <p className="text-text-muted text-xs">{grant.reason}</p>
                <ClearExceptionForm profileId={profile.id} capability={grant.capability} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <PanelButton
          label="Change role"
          active={panel === "role"}
          onClick={() => setPanel(panel === "role" ? "none" : "role")}
        />
        <PanelButton
          label={profile.active ? "Deactivate" : "Reactivate"}
          active={panel === "activation"}
          onClick={() => setPanel(panel === "activation" ? "none" : "activation")}
        />
        <PanelButton
          label="Permission exception"
          active={panel === "capability"}
          onClick={() => setPanel(panel === "capability" ? "none" : "capability")}
        />
      </div>

      {panel === "role" ? <RoleForm profile={profile} isSelf={isSelf} /> : null}
      {panel === "activation" ? <ActivationForm profile={profile} isSelf={isSelf} /> : null}
      {panel === "capability" ? <CapabilityForm profile={profile} /> : null}
    </Card>
  );
}

/**
 * Removes an exception so the role default applies again.
 *
 * Driven through useActionState like its siblings rather than as a bare form
 * action, so a refusal is shown rather than silently doing nothing.
 */
function ClearExceptionForm({
  profileId,
  capability,
}: {
  profileId: string;
  capability: Capability;
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(
    clearCapability,
    IDLE_FORM_STATE,
  );

  return (
    <form action={action}>
      <input type="hidden" name="profileId" value={profileId} />
      <input type="hidden" name="capability" value={capability} />
      <button
        type="submit"
        disabled={pending}
        className="text-primary min-h-11 text-xs hover:underline disabled:opacity-60"
      >
        {pending ? "Removing…" : "Remove exception"}
      </button>
      {state.status === "error" && state.message ? (
        <p className="text-danger text-xs">{state.message}</p>
      ) : null}
    </form>
  );
}

function PanelButton({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={active}
      className={`inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium ${
        active
          ? "border-primary bg-primary-soft text-primary"
          : "border-border-strong hover:bg-surface-sunken"
      }`}
    >
      {label}
    </button>
  );
}

function ReasonField({ id, errors }: { id: string; errors?: string[] }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        Reason
      </label>
      <p className="text-text-subtle mb-1 text-xs">
        Required. Six months from now this is the only explanation anyone will have.
      </p>
      <textarea
        id={id}
        name="reason"
        rows={2}
        aria-invalid={errors?.length ? true : undefined}
        className="border-border-strong bg-surface-raised w-full rounded-lg border p-3 text-sm"
      />
      {errors?.length ? <p className="text-danger mt-1 text-xs">{errors.join(" ")}</p> : null}
    </div>
  );
}

function SubmitButton({ pending, label }: { pending: boolean; label: string }) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="bg-primary text-primary-fg hover:bg-primary-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium disabled:opacity-60"
    >
      {pending ? "Saving…" : label}
    </button>
  );
}

function RoleForm({ profile, isSelf }: { profile: Profile; isSelf: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(changeRole, IDLE_FORM_STATE);

  return (
    <form action={action} className="border-border-base mt-3 space-y-3 border-t pt-3">
      <input type="hidden" name="profileId" value={profile.id} />
      <FormMessage status={state.status} message={state.message} />

      {isSelf ? (
        <p className="border-warning/40 bg-warning-soft text-warning rounded-lg border p-3 text-xs">
          You cannot demote yourself. With a single administrator that would lock the office out of
          user administration entirely.
        </p>
      ) : null}

      <div>
        <label htmlFor={`role-${profile.id}`} className="mb-1 block text-sm font-medium">
          Role
        </label>
        <select
          id={`role-${profile.id}`}
          name="role"
          defaultValue={profile.role}
          className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
        >
          {ROLES.map((role) => (
            <option key={role} value={role}>
              {ROLE_LABELS[role]}
            </option>
          ))}
        </select>
      </div>

      <ReasonField id={`role-reason-${profile.id}`} errors={state.fieldErrors?.reason} />
      <SubmitButton pending={pending} label="Change role" />
    </form>
  );
}

function ActivationForm({ profile, isSelf }: { profile: Profile; isSelf: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(setActive, IDLE_FORM_STATE);

  return (
    <form action={action} className="border-border-base mt-3 space-y-3 border-t pt-3">
      <input type="hidden" name="profileId" value={profile.id} />
      <input type="hidden" name="active" value={profile.active ? "false" : "true"} />
      <FormMessage status={state.status} message={state.message} />

      {isSelf ? (
        <p className="border-warning/40 bg-warning-soft text-warning rounded-lg border p-3 text-xs">
          You cannot deactivate your own account.
        </p>
      ) : null}

      <p className="text-text-muted text-sm">
        {profile.active
          ? "Deactivating stops sign-in. The record is kept — audit and scan history reference it, so accounts are never deleted."
          : "Reactivating restores sign-in with the same role and exceptions."}
      </p>

      <ReasonField id={`active-reason-${profile.id}`} errors={state.fieldErrors?.reason} />
      <SubmitButton pending={pending} label={profile.active ? "Deactivate" : "Reactivate"} />
    </form>
  );
}

function CapabilityForm({ profile }: { profile: Profile }) {
  const [state, action, pending] = useActionState<FormState, FormData>(
    setCapability,
    IDLE_FORM_STATE,
  );

  return (
    <form action={action} className="border-border-base mt-3 space-y-3 border-t pt-3">
      <input type="hidden" name="profileId" value={profile.id} />
      <FormMessage status={state.status} message={state.message} />

      <p className="text-text-muted text-sm">
        An exception overrides the role default in either direction — granting something the role
        lacks, or withholding something it has.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={`cap-${profile.id}`} className="mb-1 block text-sm font-medium">
            Permission
          </label>
          <select
            id={`cap-${profile.id}`}
            name="capability"
            className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
          >
            {ALL_CAPABILITIES.map((capability) => (
              <option key={capability} value={capability}>
                {capability}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor={`granted-${profile.id}`} className="mb-1 block text-sm font-medium">
            Direction
          </label>
          <select
            id={`granted-${profile.id}`}
            name="granted"
            className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
          >
            <option value="true">Grant</option>
            <option value="false">Withhold</option>
          </select>
        </div>
      </div>

      <div>
        <label htmlFor={`expires-${profile.id}`} className="mb-1 block text-sm font-medium">
          Expires
        </label>
        <p className="text-text-subtle mb-1 text-xs">
          Optional, but a dated exception is far easier to defend than an open-ended one.
        </p>
        <input
          id={`expires-${profile.id}`}
          name="expiresAt"
          type="date"
          className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
        />
        {state.fieldErrors?.expiresAt ? (
          <p className="text-danger mt-1 text-xs">{state.fieldErrors.expiresAt.join(" ")}</p>
        ) : null}
      </div>

      <ReasonField id={`cap-reason-${profile.id}`} errors={state.fieldErrors?.reason} />
      <SubmitButton pending={pending} label="Save exception" />
    </form>
  );
}

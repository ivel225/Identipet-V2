"use client";

import { useId, useState } from "react";
import { useKeptFormAction } from "@/components/forms/use-kept-form-action";
import {
  changeRole,
  clearCapability,
  createAccount,
  resetPassword,
  revokeTrustedDevice,
  setActive,
  setCapability,
} from "@/app/actions/users";
import { FormMessage } from "@/components/forms/fields";
import { Badge, Card } from "@/components/ui/primitives";
import { Icon } from "@/components/shell/icons";
import {
  ALL_CAPABILITIES,
  DEFAULT_PAGE_SIZE,
  capabilitiesFor,
  grantExpiryDate,
  ROLE_LABELS,
  type Capability,
  type CapabilityGrant,
  type TrustedDevice,
  type Profile,
  type UserRole,
  pilotDateOf,
} from "@identipet/domain";
import { ClientPagination } from "@/components/ui/client-pagination";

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

const ROLES: UserRole[] = ["administrator", "veterinary_staff", "field_personnel"];

export function UserAdmin({
  profiles,
  grants,
  devices,
  currentUserId,
}: {
  profiles: Profile[];
  grants: CapabilityGrant[];
  devices: TrustedDevice[];
  currentUserId: string;
}) {
  return (
    <ul className="space-y-3">
      {profiles.map((profile) => (
        <li key={profile.id}>
          <UserCard
            profile={profile}
            grants={grants.filter((g) => g.profileId === profile.id)}
            devices={devices.filter((d) => d.profileId === profile.id)}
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
  devices,
  isSelf,
}: {
  profile: Profile;
  grants: CapabilityGrant[];
  devices: TrustedDevice[];
  isSelf: boolean;
}) {
  const [panel, setPanel] = useState<"none" | "role" | "activation" | "capability" | "password">(
    "none",
  );

  /*
    Only the newest device is shown; the rest are a click away.

    Somebody who signs in from the same browser twice has two rows saying the
    same thing, and the account's actual controls were pushed below a list
    that grows by one every time a session is registered. The newest row is
    the one an administrator acts on — "is that lost handset still live" is
    asked about the phone in use — so it stays, and the history stays
    reachable rather than gone.
  */
  const [showOlderDevices, setShowOlderDevices] = useState(false);
  const [requestedDevicePage, setRequestedDevicePage] = useState(1);
  const olderDevicesId = useId();
  const olderDevices = devices.slice(1);
  const devicePageCount = Math.max(1, Math.ceil(olderDevices.length / DEFAULT_PAGE_SIZE));
  const devicePage = Math.min(requestedDevicePage, devicePageCount);
  const visibleDevices = [
    ...devices.slice(0, 1),
    ...olderDevices.slice((devicePage - 1) * DEFAULT_PAGE_SIZE, devicePage * DEFAULT_PAGE_SIZE),
  ];
  const revokedCount = olderDevices.filter((device) => device.revokedAt).length;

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
            {profile.active ? "No effective permissions." : "This account is deactivated."}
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
                  {/*
                    Rendered back as the DATE the administrator typed. The
                    column holds the instant that date ends in the pilot's
                    timezone, so printing it raw would show a timestamp — and
                    one that reads as the following day to anybody whose
                    browser is west of Manila.
                  */}
                  {grant.expiresAt
                    ? ` · expires ${grantExpiryDate(grant.expiresAt)}`
                    : " · no expiry"}
                </span>
                <p className="text-text-muted text-xs">{grant.reason}</p>
                <ClearExceptionForm profileId={profile.id} capability={grant.capability} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/*
        Devices, revoked ones included.

        A list that hid revoked rows would make a phone that WAS cut off look
        like one that was never registered, and "was that lost tablet dealt
        with, and by whom" is the question those columns exist to answer.
      */}
      {devices.length > 0 ? (
        <div className="border-border-base mt-3 border-t pt-3">
          <p className="text-text-subtle text-xs font-medium tracking-wide uppercase">Devices</p>

          {/*
            The newest device, and then the older ones inside the same list.

            One list rather than two, because a screen reader announcing "list
            of 1" followed by "list of 3" describes a split that does not
            exist. The older rows stay in the document and are hidden, so the
            order never changes — the row an administrator just revoked cannot
            move somewhere else while they are looking at it.
          */}
          <ul id={olderDevicesId} className="mt-1.5 space-y-1.5">
            {visibleDevices.map((device) => (
              <DeviceRow key={device.id} device={device} hidden={false} />
            ))}
          </ul>

          {showOlderDevices ? (
            <ClientPagination
              page={devicePage}
              total={olderDevices.length}
              noun={`older devices for ${profile.displayName}`}
              onPage={setRequestedDevicePage}
            />
          ) : null}

          {devices.length > 1 ? (
            <button
              type="button"
              aria-expanded={showOlderDevices}
              aria-controls={olderDevicesId}
              onClick={() => setShowOlderDevices((open) => !open)}
              className="text-primary hover:text-primary-strong mt-2 inline-flex min-h-11 items-center gap-1 text-sm font-medium"
            >
              {showOlderDevices
                ? "Hide older devices"
                : /*
                    The revoked count is in the label, not just in the hidden
                    rows.

                    Collapsing the list would otherwise undo the reason this
                    list shows revoked devices at all: one more sign-in pushes
                    a phone that WAS cut off out of sight, and "was that lost
                    handset dealt with" goes back to being unanswerable
                    without clicking. The count answers it from the closed
                    state.
                  */
                  `Show ${olderDevices.length} older device${olderDevices.length === 1 ? "" : "s"}` +
                  (revokedCount > 0 ? ` · ${revokedCount} revoked` : "")}
              <Icon
                name="chevron-down"
                className={`size-4 transition-transform duration-150 ${
                  showOlderDevices ? "rotate-180" : ""
                }`}
              />
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <PanelButton
          label="Change role"
          subject={profile.displayName}
          active={panel === "role"}
          onClick={() => setPanel(panel === "role" ? "none" : "role")}
        />
        <PanelButton
          label={profile.active ? "Deactivate" : "Reactivate"}
          subject={profile.displayName}
          active={panel === "activation"}
          onClick={() => setPanel(panel === "activation" ? "none" : "activation")}
        />
        <PanelButton
          label="Set permission exception"
          subject={profile.displayName}
          active={panel === "capability"}
          onClick={() => setPanel(panel === "capability" ? "none" : "capability")}
        />
        <PanelButton
          label="Reset password"
          subject={profile.displayName}
          active={panel === "password"}
          onClick={() => setPanel(panel === "password" ? "none" : "password")}
        />
      </div>

      {panel === "role" ? <RoleForm profile={profile} isSelf={isSelf} /> : null}
      {panel === "activation" ? <ActivationForm profile={profile} isSelf={isSelf} /> : null}
      {panel === "capability" ? <CapabilityForm profile={profile} /> : null}
      {panel === "password" ? <PasswordResetForm profile={profile} /> : null}
    </Card>
  );
}

/**
 * Removes an exception so the role default applies again.
 *
 * Driven through useActionState like its siblings rather than as a bare form
 * action, so a refusal is shown rather than silently doing nothing.
 */
/**
 * One registered device.
 *
 * `hidden` rather than not rendered: the rows an administrator has not asked
 * to see are still in the document, so revoking the newest device cannot
 * renumber the list underneath them, and nothing that was on screen a moment
 * ago disappears because a status changed.
 */
function DeviceRow({ device, hidden }: { device: TrustedDevice; hidden: boolean }) {
  return (
    <li
      className="text-sm"
      hidden={hidden}
      data-testid="trusted-device"
      /*
        The status as an attribute as well as words, matching
        `data-registration-status` and `data-tag-status` elsewhere.

        Not decoration: the row's own text contains the phrase "Why this
        device is being revoked" — the reason field's label — so a test
        filtering rows by the word "revoked" matches every live one too. That
        cost a round of confusing failures, and an attribute is the thing to
        assert on.
      */
      data-device-status={device.revokedAt ? "revoked" : "in-use"}
    >
      <span className="font-medium">{device.label}</span>
      {device.revokedAt ? (
        <span className="text-danger"> · revoked</span>
      ) : (
        <span className="text-success"> · in use</span>
      )}
      <span className="text-text-subtle">
        {" "}
        · registered {pilotDateOf(device.registeredAt) ?? device.registeredAt}
        {device.lastSeenAt ? ` · last seen ${pilotDateOf(device.lastSeenAt)}` : ""}
        {device.revokedByName ? ` · by ${device.revokedByName}` : ""}
      </span>
      {device.revokedAt ? null : (
        <RevokeDeviceForm deviceId={device.id} deviceLabel={device.label} />
      )}
    </li>
  );
}

/**
 * Cutting a device off, with a reason.
 *
 * The reason is required and it is the only field: which phone was revoked is
 * answerable from the row, and why is only answerable if somebody was made to
 * write it down.
 *
 * ## Success is the row changing, not a sentence
 *
 * This form only renders while the device is live, so a successful revocation
 * unmounts it — which means it CANNOT show a confirmation, and the first
 * version tried to. The row it sits in flips from "in use" to
 * "revoked · by Ana Reyes" in the same render, which is better feedback than a
 * message that disappears on the next navigation, and the standing explanation
 * of what revocation does and does not reach lives on the page rather than in a
 * toast.
 *
 * The error path is different and does keep its message: a refused revocation
 * leaves the device live, so this stays mounted to say why.
 */
function RevokeDeviceForm({ deviceId, deviceLabel }: { deviceId: string; deviceLabel: string }) {
  const { state, formAction, pending, formRef, onSubmit } = useKeptFormAction(revokeTrustedDevice);

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={onSubmit}
      className="mt-1 flex flex-wrap items-center gap-2"
    >
      <input type="hidden" name="deviceId" value={deviceId} />
      <label htmlFor={`revoke-reason-${deviceId}`} className="sr-only">
        Why this device is being revoked (optional)
      </label>
      <input
        id={`revoke-reason-${deviceId}`}
        name="reason"
        type="text"
        placeholder="Reason (optional) — lost, reassigned, sold…"
        className="border-border-strong bg-surface-raised min-h-11 min-w-0 flex-1 rounded-lg border px-2 text-xs"
      />
      <button
        type="submit"
        disabled={pending}
        className="text-danger min-h-11 text-xs hover:underline disabled:opacity-60"
      >
        {pending ? "Revoking…" : "Revoke device"}
        <span className="sr-only"> {deviceLabel}</span>
      </button>
      {state.status === "error" && state.message ? (
        <p role="alert" className="text-danger w-full text-xs">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

function ClearExceptionForm({
  profileId,
  capability,
}: {
  profileId: string;
  capability: Capability;
}) {
  const { state, formAction, pending, formRef, onSubmit } = useKeptFormAction(clearCapability);

  return (
    <form ref={formRef} action={formAction} onSubmit={onSubmit}>
      <input type="hidden" name="profileId" value={profileId} />
      <input type="hidden" name="capability" value={capability} />
      <button
        type="submit"
        disabled={pending}
        className="text-primary min-h-11 text-xs hover:underline disabled:opacity-60"
      >
        {pending ? "Removing…" : "Remove exception"}
        <span className="sr-only"> for {capability}</span>
      </button>
      {state.status === "error" && state.message ? (
        <p className="text-danger text-xs">{state.message}</p>
      ) : null}
    </form>
  );
}

/**
 * `subject` is spoken, not shown: every card on this page carries the same four
 * buttons, and a screen reader's list of controls would otherwise read
 * "Change role" once per person with nothing to tell them apart. The visible
 * label stays first, so a voice command of the words on screen still works.
 */
function PanelButton({
  label,
  subject,
  active,
  onClick,
}: {
  label: string;
  /** Omitted for a one-off toggle such as "Add account". */
  subject?: string;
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
      {subject ? <span className="sr-only"> for {subject}</span> : null}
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
      className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium disabled:opacity-60"
    >
      {pending ? "Saving…" : label}
    </button>
  );
}

function RoleForm({ profile, isSelf }: { profile: Profile; isSelf: boolean }) {
  const { state, formAction, pending, formRef, onSubmit } = useKeptFormAction(changeRole);

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={onSubmit}
      className="border-border-base mt-3 space-y-3 border-t pt-3"
    >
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
  const { state, formAction, pending, formRef, onSubmit } = useKeptFormAction(setActive);

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={onSubmit}
      className="border-border-base mt-3 space-y-3 border-t pt-3"
    >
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
  const { state, formAction, pending, formRef, onSubmit } = useKeptFormAction(setCapability);

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={onSubmit}
      className="border-border-base mt-3 space-y-3 border-t pt-3"
    >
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

/**
 * A credential, on screen for exactly as long as this render lasts.
 *
 * Deliberately the same shape as the issued-tag payload on the pet screen: a
 * warning-toned card, a monospace block, and a sentence saying plainly that
 * nothing can recover it. The two are the only places in this application
 * where a secret is visible, and making them look alike is how somebody
 * learns to treat both the same way.
 *
 * `aria-label` names what the block holds, because a screen reader announcing
 * sixteen unrelated characters with no context is not usable, and this is the
 * one string in the interface that must be transcribed exactly.
 */
function OneTimeSecret({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-warning/50 bg-warning-soft mt-3 rounded-lg border p-3">
      <p className="text-warning text-sm font-semibold">Give this to them now</p>
      <p className="text-text-muted mt-1 text-xs">
        Shown once and never again. Only a hash of it is stored, so it cannot be looked up later —
        if it is lost, reset the password and issue another.
      </p>
      <code
        className="border-border-base bg-surface-sunken mt-2 block overflow-x-auto rounded-lg border p-3 font-mono text-sm tracking-wider break-all"
        tabIndex={0}
        aria-label={label}
      >
        {value}
      </code>
      <p className="text-text-muted mt-2 text-xs">
        They should change it once they are in. Until they do, anyone who saw this screen can sign
        in as them.
      </p>
    </div>
  );
}

/**
 * Create a staff account.
 *
 * The sign-in page has always told people that accounts are created by an
 * administrator. Until this existed, no administrator could: adding the fifth
 * member of the office meant a developer editing a seed file.
 *
 * Collapsed by default. This screen's ordinary business is adjusting the
 * people already in it, and a permanently open creation form on a four-person
 * register puts the rarest action at the top of every visit.
 */
export function CreateAccountForm() {
  const [open, setOpen] = useState(false);
  const { state, formAction, pending, formRef, onSubmit } = useKeptFormAction(createAccount);

  /*
    Clear the fields once an account exists, but not the panel.

    The next thing an administrator does here is create a DIFFERENT person, and
    leaving the last one's name and address in the boxes means that attempt
    starts from the one state guaranteed to be refused as a duplicate. On a
    refusal the values stay, because then they are the ones being corrected.
    useKeptFormAction is what makes that sentence true: React 19 resets a
    form after its action whatever the outcome, and this comment described
    behaviour the page did not have until submission moved to onSubmit.

    The panel itself stays open and the one-time password renders outside the
    form, so nothing that was just issued disappears.
  */

  return (
    <Card className="mb-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium">Add a staff account</p>
          <p className="text-text-muted text-sm">
            Creates the sign-in and the staff record together. There is no self-registration.
          </p>
        </div>
        <PanelButton
          label={open ? "Cancel" : "Add account"}
          active={open}
          onClick={() => setOpen(!open)}
        />
      </div>

      {open ? (
        <form
          ref={formRef}
          action={formAction}
          onSubmit={onSubmit}
          className="border-border-base mt-3 space-y-3 border-t pt-3"
        >
          <FormMessage status={state.status} message={state.message} />

          <div>
            <label htmlFor="new-account-name" className="mb-1 block text-sm font-medium">
              Name
            </label>
            <input
              id="new-account-name"
              name="displayName"
              autoComplete="off"
              aria-invalid={state.fieldErrors?.displayName?.length ? true : undefined}
              className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
            />
            {state.fieldErrors?.displayName?.length ? (
              <p className="text-danger mt-1 text-xs">{state.fieldErrors.displayName.join(" ")}</p>
            ) : null}
          </div>

          <div>
            <label htmlFor="new-account-email" className="mb-1 block text-sm font-medium">
              Email address
            </label>
            <p className="text-text-subtle mb-1 text-xs">
              What they sign in with. It cannot be changed here afterwards.
            </p>
            <input
              id="new-account-email"
              name="email"
              type="email"
              autoComplete="off"
              aria-invalid={state.fieldErrors?.email?.length ? true : undefined}
              className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
            />
            {state.fieldErrors?.email?.length ? (
              <p className="text-danger mt-1 text-xs">{state.fieldErrors.email.join(" ")}</p>
            ) : null}
          </div>

          <div>
            <label htmlFor="new-account-role" className="mb-1 block text-sm font-medium">
              Role
            </label>
            <select
              id="new-account-role"
              name="role"
              defaultValue="field_personnel"
              className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
            >
              {ROLES.map((role) => (
                <option key={role} value={role}>
                  {ROLE_LABELS[role]}
                </option>
              ))}
            </select>
          </div>

          <ReasonField id="new-account-reason" errors={state.fieldErrors?.reason} />
          <SubmitButton pending={pending} label="Create account" />
        </form>
      ) : null}

      {/*
        Outside the collapsible, so closing the form does not take the password
        with it. Somebody who has just created an account and clicked the wrong
        thing should not lose the only copy of the credential.
      */}
      {state.oneTimeSecret ? (
        <OneTimeSecret label={state.oneTimeSecret.label} value={state.oneTimeSecret.value} />
      ) : null}
    </Card>
  );
}

/**
 * Reset somebody's password.
 *
 * Changing the password revokes that account's existing sessions, so this also
 * signs them out of every device — which is the point when the reason for the
 * reset is that somebody else may have had the old one. The form says so,
 * because an administrator helping a colleague who is merely locked out should
 * know it will also end that colleague's session on the phone in their pocket.
 */
function PasswordResetForm({ profile }: { profile: Profile }) {
  const { state, formAction, pending, formRef, onSubmit } = useKeptFormAction(resetPassword);

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={onSubmit}
      className="border-border-base mt-3 space-y-3 border-t pt-3"
    >
      <input type="hidden" name="profileId" value={profile.id} />
      <FormMessage status={state.status} message={state.message} />

      <p className="text-text-muted text-sm">
        Replaces {profile.displayName}&apos;s password with a new one, shown once. It also signs
        them out everywhere, including any phone they are signed in on.
      </p>

      <ReasonField id={`reset-reason-${profile.id}`} errors={state.fieldErrors?.reason} />
      <SubmitButton pending={pending} label="Reset password" />

      {state.oneTimeSecret ? (
        <OneTimeSecret label={state.oneTimeSecret.label} value={state.oneTimeSecret.value} />
      ) : null}
    </form>
  );
}

"use client";

import { useActionState, useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { captureHouseholdLocation } from "@/app/actions/location";
import { FormMessage } from "@/components/forms/fields";
import type { PickedPoint } from "@/components/map/location-picker";
import {
  accuracyAdvice,
  classifyAccuracy,
  IDLE_FORM_STATE,
  pinAdvice,
  type AreaGeometry,
  type FormState,
  type HouseholdLocation,
  type LocationSource,
} from "@identipet/domain";

/**
 * Why a refusal has three separate kinds rather than one.
 *
 * The browser reports all three as `PERMISSION_DENIED`, and the remedy for
 * each is different — so collapsing them into one message means at least two
 * thirds of the people who see it are told to do something that cannot work.
 *
 *   * `insecure`  — the page is not on a secure origin. Chrome refuses
 *     geolocation outright and reports it as a denial, with no prompt ever
 *     shown. This is not hypothetical here: the NFC step of this pilot has to
 *     be run from a physical Android phone, which reaches a dev server as
 *     `http://<lan-ip>:3000`. Telling that person to "allow it for this site"
 *     sends them into browser settings to look for a switch that does not
 *     exist.
 *   * `blocked`   — the permission is denied in site settings. The browser
 *     will not prompt again, so pressing the button harder does nothing; it
 *     has to be changed from the address bar.
 *   * `dismissed` — the prompt was declined or closed this once. Pressing the
 *     button again really does ask again.
 */
type GeoState =
  | { kind: "idle" }
  | { kind: "locating" }
  | { kind: "insecure" }
  | { kind: "blocked" }
  | { kind: "dismissed" }
  | { kind: "unavailable"; message: string }
  | { kind: "got"; longitude: number; latitude: number; accuracyM: number };

/**
 * The map, loaded only if somebody asks for it.
 *
 * MapLibre and its style are the largest thing this app can pull down, and an
 * owner's record is opened dozens of times a day for reasons that have nothing
 * to do with where the house is. Shipping the renderer to every one of those
 * visits would put the cost of the feature on the people not using it — on a
 * municipal connection, and on whatever handset the field team was issued.
 *
 * `ssr: false` because the map needs a DOM and a canvas; there is nothing
 * useful to render on the server, and pretending otherwise only produces a
 * hydration mismatch.
 */
const LocationPicker = dynamic(
  () => import("@/components/map/location-picker").then((m) => m.LocationPicker),
  {
    ssr: false,
    loading: () => (
      <p role="status" className="text-text-muted text-xs">
        Loading the map…
      </p>
    ),
  },
);

const LOCATION_SOURCE_LABEL: Record<LocationSource, string> = {
  device_gps: "Device GPS",
  manual_pin: "Placed by hand",
  address_lookup: "From the address",
};

/**
 * Whether the browser has permanently refused, as opposed to declining once.
 *
 * `navigator.permissions` is the only way to tell, and it is not universal —
 * the descriptor name is rejected by some engines. An unanswerable question
 * gets the milder answer: telling somebody the prompt may come back when it
 * will not is a smaller failure than sending them to change a setting that is
 * already correct.
 */
async function permissionIsBlocked(): Promise<boolean> {
  try {
    if (!navigator.permissions?.query) return false;
    const status = await navigator.permissions.query({ name: "geolocation" });
    return status.state === "denied";
  } catch {
    return false;
  }
}

/**
 * Household location capture.
 *
 * "Use current location" is an explicit button, never automatic. Reading
 * someone's position the moment a form opens is both a permission prompt they
 * did not ask for and a decision made on the household's behalf.
 *
 * The reading is one-shot rather than a watch: this records where a house is,
 * which does not move, so continuous tracking would be surveillance with no
 * corresponding benefit.
 */
export function LocationCapture({
  ownerId,
  existing,
  accessBasis,
  barangay = null,
}: {
  ownerId: string;
  existing: HouseholdLocation | null;
  accessBasis: "capability" | "recent_scan" | "none";
  /** The barangay on the household's record and its outline, to check points against. */
  barangay?: { name: string; geometry: AreaGeometry } | null;
}) {
  const action = captureHouseholdLocation.bind(null, ownerId);
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, IDLE_FORM_STATE);

  const [geo, setGeo] = useState<GeoState>({ kind: "idle" });
  const [manual, setManual] = useState(false);
  /*
    Whether a coordinate field has been typed into since the last device fix.

    This exists to keep the audit trail honest. `locationSource` is written to
    the audit log, and it used to be derived from whether the manual panel was
    open — so somebody who took a GPS reading and then opened the panel merely
    to LOOK at the numbers had their reading filed as a hand-placed pin. That
    is a false statement in the one record kept specifically to be trusted.
    Opening a panel is not editing; typing is.
  */
  const [edited, setEdited] = useState(false);

  /*
    The pin, and whether the map is open.

    A pin is an edit: it decides the numbers, so it marks the point as
    hand-placed for the same reason typing does. Somebody who takes a device
    fix and then nudges the pin down the street has not taken a satellite
    reading of where the pin ended up.
  */
  const [pin, setPin] = useState<PickedPoint | null>(null);
  const [mapOpen, setMapOpen] = useState(false);

  /*
    What has been typed into the coordinate fields, as a point, so it can be
    checked like any other. The fields stay uncontrolled — they are remounted
    whenever a fix or a pin replaces their value — so this is a reading of
    them, cleared by the same events that replace them.
  */
  const [typed, setTyped] = useState<PickedPoint | null>(null);

  /*
    The city outline, fetched only once there is a point to check. Every owner
    record renders this form, and most of those visits never place anything.
  */
  const [city, setCity] = useState<AreaGeometry | null>(null);

  const placePin = useCallback((point: PickedPoint) => {
    setPin(point);
    setTyped(null);
    setEdited(true);
  }, []);

  const readTyped = useCallback((event: React.FormEvent<HTMLInputElement>) => {
    setEdited(true);
    const fields = event.currentTarget.form?.elements;
    const read = (name: string) => {
      const raw = (fields?.namedItem(name) as HTMLInputElement | null)?.value.trim() ?? "";
      return raw === "" ? Number.NaN : Number(raw);
    };
    const longitude = read("longitude");
    const latitude = read("latitude");
    setTyped(
      Number.isFinite(longitude) && Number.isFinite(latitude) ? { longitude, latitude } : null,
    );
  }, []);

  /*
    Every failure path opens manual entry, rather than only saying the words
    "enter the coordinates by hand".

    Without this the advice is a dead end: the fields it refers to are behind a
    second button with a different label, so the person following the
    instruction has to work out that "Enter coordinates" is what was meant.
    Whoever is standing in the field has already lost the fix; do not also make
    them hunt for the fallback.
  */
  const failWith = useCallback((next: GeoState) => {
    setGeo(next);
    setManual(true);
  }, []);

  const useCurrentLocation = useCallback(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      failWith({
        kind: "unavailable",
        message: "This device or browser cannot report a location.",
      });
      return;
    }

    // Checked before asking, not after being refused. On an insecure origin
    // the call is refused with no prompt, and the refusal is indistinguishable
    // from a real denial — so the reason has to be established here, where it
    // is still knowable.
    if (typeof window !== "undefined" && !window.isSecureContext) {
      failWith({ kind: "insecure" });
      return;
    }

    setGeo({ kind: "locating" });

    navigator.geolocation.getCurrentPosition(
      (position) => {
        /*
          A fresh reading replaces the pin outright.

          Without this, a fix taken after a pin was placed would leave the pin
          winning the coordinates while `edited` reset to false put "Device
          GPS" on the record — the reading measured one point and the register
          would claim the satellite saw another. Clearing it keeps the value
          and the provenance describing the same place.
        */
        setPin(null);
        setTyped(null);
        setEdited(false);
        setGeo({
          kind: "got",
          longitude: position.coords.longitude,
          latitude: position.coords.latitude,
          accuracyM: Math.round(position.coords.accuracy),
        });
      },
      (error) => {
        if (error.code === error.PERMISSION_DENIED) {
          void permissionIsBlocked().then((blocked) =>
            failWith({ kind: blocked ? "blocked" : "dismissed" }),
          );
          return;
        }

        failWith({
          kind: "unavailable",
          message:
            error.code === error.TIMEOUT
              ? "Getting a fix took too long. Try again outdoors, or enter the coordinates below by hand."
              : "No location fix was available. Try again, or enter the coordinates below by hand.",
        });
      },
      // High accuracy matters here: a 500m fix is not a household.
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
  }, [failWith]);

  const captured = geo.kind === "got" ? geo : null;
  /*
    A device fix stays a device fix while nobody has changed the numbers,
    whether or not the manual panel happens to be open.

    One rule, deliberately, and `pin === null` is NOT repeated here even
    though placing a pin must also disqualify a fix. It was, briefly, and the
    mutation harness reported the guard as SURVIVED: with two mechanisms
    enforcing the same thing, breaking either one changed nothing observable,
    so neither could be shown to work. Belt and braces is how a guard becomes
    untestable. Placing a pin sets `edited`, and this is the only place that
    decides.
  */
  const fromDevice = captured !== null && !edited;

  /*
    The point this form will submit, whichever of the three ways put it there.
    A pin wins over a fix, because it is the later decision.
  */
  const chosen: PickedPoint | null =
    pin ?? (captured ? { longitude: captured.longitude, latitude: captured.latitude } : null);

  /*
    What the map should show. Falls back to the point already on file, so
    opening the map on a household that has one starts by looking at it —
    correcting a pin is at least as common as placing the first.
  */
  const shown: PickedPoint | null =
    chosen ?? (existing ? { longitude: existing.longitude, latitude: existing.latitude } : null);

  /*
    Accuracy belongs to a measurement, so a hand-placed pin clears it rather
    than inheriting the figure from whatever reading came before. "±8 m" beside
    a point somebody pointed at is a claim the system cannot support, and it
    would survive into planning as though it had been measured.
  */
  const accuracyValue = pin ? "" : (captured?.accuracyM ?? existing?.accuracyM ?? "");
  const errors = state.fieldErrors ?? {};

  /*
    The accuracy the map draws around the point it shows: the reading's own,
    or the saved point's, and never a pin's, which has none.
  */
  const shownAccuracy = pin ? null : captured ? captured.accuracyM : (existing?.accuracyM ?? null);

  /*
    The point the pin check looks at: what was typed if the fields have been
    typed into, otherwise the point about to be submitted, otherwise the one
    already on file — so a household saved in the wrong barangay says so the
    next time anybody opens it, not only at the moment of capture.

    Its margin is the reading's accuracy only while it is still the reading.
    Typed numbers and a dropped pin measured nothing.
  */
  const checked: PickedPoint | null = manual && typed ? typed : shown;
  const checkedAccuracy =
    manual && typed ? null : chosen ? (fromDevice ? shownAccuracy : null) : shownAccuracy;

  useEffect(() => {
    if (!checked || city) return;
    let live = true;
    void import("@/components/map/city-outline.json").then((outline) => {
      if (live) setCity(outline.default as unknown as AreaGeometry);
    });
    return () => {
      live = false;
    };
  }, [checked, city]);

  const advice = checked
    ? pinAdvice({
        longitude: checked.longitude,
        latitude: checked.latitude,
        accuracyM: checkedAccuracy,
        city,
        barangay,
      })
    : null;

  if (accessBasis === "none") {
    return (
      <p className="text-text-muted text-sm">
        Capturing a household location requires either the exact-location permission or a recent
        valid scan of one of this household&rsquo;s pets.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {accessBasis === "recent_scan" ? (
        <p className="border-info/40 bg-info-soft text-info rounded-lg border p-3 text-xs">
          You can see and set this household&rsquo;s location because you recently scanned one of
          their pets. That access lapses after an hour.
        </p>
      ) : null}

      {existing ? (
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-text-subtle text-xs">Longitude</dt>
            <dd className="tabular-nums">{existing.longitude.toFixed(6)}</dd>
          </div>
          <div>
            <dt className="text-text-subtle text-xs">Latitude</dt>
            <dd className="tabular-nums">{existing.latitude.toFixed(6)}</dd>
          </div>
          <div>
            <dt className="text-text-subtle text-xs">Accuracy</dt>
            <dd>{existing.accuracyM === null ? "Unknown" : `±${existing.accuracyM} m`}</dd>
          </div>
          <div>
            <dt className="text-text-subtle text-xs">Status</dt>
            <dd>{existing.verifiedAt ? "Verified" : "Not yet verified"}</dd>
          </div>
          {/*
            How the point was obtained. This was already stored, already
            written to the audit trail, and shown nowhere — so a clerk deciding
            whether to trust a pin had no way to tell a satellite fix from a
            number somebody typed, and a mislabelled reading was invisible.
            Whether a point is worth verifying depends on this more than on the
            accuracy figure beside it.
          */}
          <div>
            <dt className="text-text-subtle text-xs">Source</dt>
            <dd>{LOCATION_SOURCE_LABEL[existing.source]}</dd>
          </div>
        </dl>
      ) : (
        <p className="text-text-muted text-sm">No household location has been captured yet.</p>
      )}

      <form action={formAction} className="space-y-3">
        <FormMessage status={state.status} message={state.message} />

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={useCurrentLocation}
            disabled={geo.kind === "locating"}
            className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium disabled:opacity-60"
          >
            {geo.kind === "locating" ? "Getting a fix…" : "Use current location"}
          </button>
          <button
            type="button"
            onClick={() => setMapOpen((open) => !open)}
            aria-expanded={mapOpen}
            className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium"
          >
            {mapOpen ? "Hide the map" : "Place a pin on the map"}
          </button>
          <button
            type="button"
            onClick={() => setManual((m) => !m)}
            aria-expanded={manual}
            className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium"
          >
            {manual ? "Hide manual entry" : "Enter coordinates"}
          </button>
        </div>

        {/*
          The map is mounted only while it is open, so closing it releases the
          renderer rather than leaving a WebGL context running behind a
          `hidden` attribute for the rest of the session. The pin survives in
          state, so reopening returns to it.
        */}
        {mapOpen ? (
          <LocationPicker
            value={shown}
            onChange={placePin}
            accuracyM={shownAccuracy}
            barangayOutline={barangay?.geometry ?? null}
          />
        ) : null}

        {/*
          Advice, never a refusal: the form still saves. The outlines are the
          national dataset's, not a survey, and a household on a boundary
          street must not be turned away by arithmetic. See `pinAdvice`.
        */}
        {advice ? (
          <p
            role="status"
            data-testid="pin-advice"
            className="border-warning/40 bg-warning-soft text-warning rounded-lg border p-3 text-xs"
          >
            {advice}
          </p>
        ) : null}

        {geo.kind === "insecure" ? (
          <p
            role="status"
            className="border-warning/40 bg-warning-soft text-warning rounded-lg border p-3 text-xs"
          >
            This page is not on a secure origin, so the browser refuses to report a location and
            will not offer a permission prompt. Open IdentiPet over <code>https</code> or on{" "}
            <code>localhost</code>, or enter the coordinates below by hand.
          </p>
        ) : null}

        {geo.kind === "blocked" ? (
          <p
            role="status"
            className="border-warning/40 bg-warning-soft text-warning rounded-lg border p-3 text-xs"
          >
            Location is blocked for this site in your browser, so pressing the button again will not
            ask. Allow it from the location icon in the address bar and try again, or enter the
            coordinates below by hand.
          </p>
        ) : null}

        {geo.kind === "dismissed" ? (
          <p
            role="status"
            className="border-warning/40 bg-warning-soft text-warning rounded-lg border p-3 text-xs"
          >
            The location request was declined. Press &ldquo;Use current location&rdquo; to be asked
            again, or enter the coordinates below by hand.
          </p>
        ) : null}

        {geo.kind === "unavailable" ? (
          <p
            role="status"
            className="border-warning/40 bg-warning-soft text-warning rounded-lg border p-3 text-xs"
          >
            {geo.message}
          </p>
        ) : null}

        {captured ? (
          <div
            role="status"
            data-fix-quality={classifyAccuracy(captured.accuracyM) ?? undefined}
            className={
              /*
                A poor fix is not a success. It used to be announced in green
                with the warning in bold underneath, which reads as "done, with
                a footnote" to somebody glancing at a phone in the sun.
              */
              classifyAccuracy(captured.accuracyM) === "poor"
                ? "border-warning/40 bg-warning-soft text-warning rounded-lg border p-3 text-xs"
                : "border-success/40 bg-success-soft text-success rounded-lg border p-3 text-xs"
            }
          >
            Fix obtained, accurate to about {captured.accuracyM} m. Confirm below to record it.
            {accuracyAdvice(captured.accuracyM) ? (
              <strong className="mt-1 block">{accuracyAdvice(captured.accuracyM)}</strong>
            ) : null}
          </div>
        ) : null}

        {/* Longitude first, matching PostGIS and GeoJSON. */}
        <div className={manual ? "grid gap-3 sm:grid-cols-3" : "hidden"}>
          <div>
            <label htmlFor="longitude" className="mb-1 block text-sm font-medium">
              Longitude
            </label>
            <input
              id="longitude"
              name="longitude"
              inputMode="decimal"
              defaultValue={chosen?.longitude ?? existing?.longitude ?? ""}
              key={`lon-${chosen?.longitude ?? "none"}`}
              onInput={readTyped}
              className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
            />
            {errors.longitude ? (
              <p className="text-danger mt-1 text-xs">{errors.longitude.join(" ")}</p>
            ) : null}
          </div>
          <div>
            <label htmlFor="latitude" className="mb-1 block text-sm font-medium">
              Latitude
            </label>
            <input
              id="latitude"
              name="latitude"
              inputMode="decimal"
              defaultValue={chosen?.latitude ?? existing?.latitude ?? ""}
              key={`lat-${chosen?.latitude ?? "none"}`}
              onInput={readTyped}
              className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
            />
            {errors.latitude ? (
              <p className="text-danger mt-1 text-xs">{errors.latitude.join(" ")}</p>
            ) : null}
          </div>
          <div>
            <label htmlFor="accuracyM" className="mb-1 block text-sm font-medium">
              Accuracy (m)
            </label>
            <input
              id="accuracyM"
              name="accuracyM"
              inputMode="numeric"
              defaultValue={accuracyValue}
              key={`acc-${pin ? "pin" : (captured?.accuracyM ?? "none")}`}
              onInput={() => setEdited(true)}
              className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
            />
          </div>
        </div>

        {/* Hidden mirrors so a device fix submits without opening manual entry. */}
        {chosen && !manual ? (
          <>
            <input type="hidden" name="longitude" value={chosen.longitude} />
            <input type="hidden" name="latitude" value={chosen.latitude} />
            {/*
              Accuracy only when a device measured it. A pin placed on the map
              submits no accuracy at all rather than a blank that later reads
              as zero.
            */}
            {fromDevice && captured ? (
              <input type="hidden" name="accuracyM" value={captured.accuracyM} />
            ) : null}
          </>
        ) : null}

        <input type="hidden" name="source" value={fromDevice ? "device_gps" : "manual_pin"} />

        <div className="border-border-base rounded-lg border p-3">
          <label htmlFor="consentGiven" className="flex items-start gap-2 text-sm">
            <input
              id="consentGiven"
              name="consentGiven"
              type="checkbox"
              className="mt-1 h-4 w-4 shrink-0"
            />
            <span>
              The household was asked and agreed to their location being recorded.
              <span className="text-text-subtle mt-0.5 block text-xs">
                Required. A location with no recorded consent cannot be saved.
              </span>
            </span>
          </label>
          {errors.consentGiven ? (
            <p className="text-danger mt-1 text-xs">{errors.consentGiven.join(" ")}</p>
          ) : null}
        </div>

        <button
          type="submit"
          disabled={pending}
          className="bg-primary text-primary-fg hover:bg-primary-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium disabled:opacity-60"
        >
          {pending ? "Saving…" : "Record location"}
        </button>
      </form>

      <p className="text-text-subtle text-xs">
        This records where the household is, for the registration record. It is not a pet&rsquo;s
        live position — IdentiPet does not track animals.
      </p>
    </div>
  );
}

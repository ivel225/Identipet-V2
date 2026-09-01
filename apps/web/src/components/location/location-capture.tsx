"use client";

import { useActionState, useCallback, useState } from "react";
import { captureHouseholdLocation } from "@/app/actions/location";
import { FormMessage } from "@/components/forms/fields";
import { IDLE_FORM_STATE, type FormState, type HouseholdLocation } from "@identipet/domain";

type GeoState =
  | { kind: "idle" }
  | { kind: "locating" }
  | { kind: "denied" }
  | { kind: "unavailable"; message: string }
  | { kind: "got"; longitude: number; latitude: number; accuracyM: number };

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
}: {
  ownerId: string;
  existing: HouseholdLocation | null;
  accessBasis: "capability" | "recent_scan" | "none";
}) {
  const action = captureHouseholdLocation.bind(null, ownerId);
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, IDLE_FORM_STATE);

  const [geo, setGeo] = useState<GeoState>({ kind: "idle" });
  const [manual, setManual] = useState(false);

  const useCurrentLocation = useCallback(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGeo({
        kind: "unavailable",
        message: "This device or browser cannot report a location.",
      });
      return;
    }

    setGeo({ kind: "locating" });

    navigator.geolocation.getCurrentPosition(
      (position) => {
        setGeo({
          kind: "got",
          longitude: position.coords.longitude,
          latitude: position.coords.latitude,
          accuracyM: Math.round(position.coords.accuracy),
        });
      },
      (error) => {
        if (error.code === error.PERMISSION_DENIED) {
          setGeo({ kind: "denied" });
        } else {
          setGeo({
            kind: "unavailable",
            message:
              error.code === error.TIMEOUT
                ? "Getting a fix took too long. Try again outdoors, or enter the coordinates by hand."
                : "No location fix was available. Try again, or enter the coordinates by hand.",
          });
        }
      },
      // High accuracy matters here: a 500m fix is not a household.
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
  }, []);

  const captured = geo.kind === "got" ? geo : null;
  const errors = state.fieldErrors ?? {};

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
            onClick={() => setManual((m) => !m)}
            aria-expanded={manual}
            className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium"
          >
            {manual ? "Hide manual entry" : "Enter coordinates"}
          </button>
        </div>

        {geo.kind === "denied" ? (
          <p className="border-warning/40 bg-warning-soft text-warning rounded-lg border p-3 text-xs">
            Location permission was refused. Allow it for this site, or enter the coordinates by
            hand.
          </p>
        ) : null}

        {geo.kind === "unavailable" ? (
          <p className="border-warning/40 bg-warning-soft text-warning rounded-lg border p-3 text-xs">
            {geo.message}
          </p>
        ) : null}

        {captured ? (
          <div
            role="status"
            className="border-success/40 bg-success-soft text-success rounded-lg border p-3 text-xs"
          >
            Fix obtained, accurate to about {captured.accuracyM} m. Confirm below to record it.
            {captured.accuracyM > 100 ? (
              <strong className="mt-1 block">
                That is a poor fix for a household. Consider retrying outdoors.
              </strong>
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
              defaultValue={captured?.longitude ?? existing?.longitude ?? ""}
              key={`lon-${captured?.longitude ?? "none"}`}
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
              defaultValue={captured?.latitude ?? existing?.latitude ?? ""}
              key={`lat-${captured?.latitude ?? "none"}`}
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
              defaultValue={captured?.accuracyM ?? existing?.accuracyM ?? ""}
              key={`acc-${captured?.accuracyM ?? "none"}`}
              className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
            />
          </div>
        </div>

        {/* Hidden mirrors so a device fix submits without opening manual entry. */}
        {captured && !manual ? (
          <>
            <input type="hidden" name="longitude" value={captured.longitude} />
            <input type="hidden" name="latitude" value={captured.latitude} />
            <input type="hidden" name="accuracyM" value={captured.accuracyM} />
          </>
        ) : null}

        <input
          type="hidden"
          name="source"
          value={captured && !manual ? "device_gps" : "manual_pin"}
        />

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

"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { requestDeviceFix, type DeviceFix } from "@/components/location/device-fix";
import type { PickedPoint } from "@/components/map/location-picker";
import { accuracyAdvice, classifyAccuracy } from "@identipet/domain";

/**
 * The household's location, while the household is being registered.
 *
 * Optional, and deliberately so. A registration must not depend on knowing
 * where the house is: a clerk at a counter has a name and an address, and the
 * point is best captured later by somebody standing at the gate. Left alone,
 * this section submits nothing and the record is created without a location —
 * the owners list already has a "No household location" state for exactly that
 * record, and the capture panel on the record fills it in afterwards.
 *
 * What it adds is the case the old flow had no answer for: somebody who DOES
 * know where the house is, and had to register the household, open it, and
 * find the location panel to say so.
 *
 * ## The same three ways in as the capture panel
 *
 * A fix from the device, a pin on the map, or coordinates typed by hand. They
 * are not alternatives for the sake of choice: a device fix needs the phone to
 * be at the house and the sky to cooperate, a pin needs somebody who can point
 * at a map, and typed coordinates need somebody who already has them. Each one
 * is the only usable option for some real person, and the map in particular is
 * a pointing device — which is not available to everybody.
 *
 * All three write into one point, and one hidden set of fields, so what a
 * keyboard user types and what a mouse user drops take the same path.
 *
 * ## Provenance is never invented
 *
 * A reading from the device is filed as `device_gps` with the accuracy it
 * reported. Anything placed or typed by hand is `manual_pin` with NO accuracy:
 * a dropped pin has no measurable one, and "±10 m" beside a point somebody
 * guessed is worse than an admitted blank, because it survives into planning
 * as though it were measured.
 *
 * ## Why the map is not mounted until it is asked for
 *
 * MapLibre and its style are the largest thing this application can pull down,
 * and most registrations will not use it. Mounting it with the form would put
 * the cost on everybody who does not, over a municipal connection, on whatever
 * handset the field team was issued.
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

type Geo = { kind: "idle" } | { kind: "locating" } | DeviceFix;

const BUTTON =
  "border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium disabled:opacity-60";

const WARNING = "border-warning/40 bg-warning-soft text-warning rounded-lg border p-3 text-xs";

export function OwnerLocationField({ errors }: { errors?: Record<string, string[]> }) {
  const [mapOpen, setMapOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [point, setPoint] = useState<PickedPoint | null>(null);
  /** Only ever set by a device reading; a pin and a typed pair have none. */
  const [accuracyM, setAccuracyM] = useState<number | null>(null);
  const [fromDevice, setFromDevice] = useState(false);
  const [geo, setGeo] = useState<Geo>({ kind: "idle" });
  /** What is in the two boxes, which is not a point until both parse. */
  const [typed, setTyped] = useState({ longitude: "", latitude: "" });

  function placeByHand(next: PickedPoint | null) {
    setPoint(next);
    setFromDevice(false);
    setAccuracyM(null);
  }

  function readTyped(longitude: string, latitude: string) {
    setTyped({ longitude, latitude });
    const lon = Number(longitude.trim());
    const lat = Number(latitude.trim());
    placeByHand(
      longitude.trim() !== "" &&
        latitude.trim() !== "" &&
        Number.isFinite(lon) &&
        Number.isFinite(lat)
        ? { longitude: lon, latitude: lat }
        : null,
    );
  }

  function useCurrentLocation() {
    setGeo({ kind: "locating" });
    void requestDeviceFix().then((fix) => {
      setGeo(fix);
      if (fix.kind !== "got") {
        // Every failure opens manual entry rather than only naming it: the
        // person following "enter them by hand" should not have to find it.
        setManualOpen(true);
        return;
      }
      setPoint({ longitude: fix.longitude, latitude: fix.latitude });
      setAccuracyM(fix.accuracyM);
      setFromDevice(true);
      setTyped({ longitude: String(fix.longitude), latitude: String(fix.latitude) });
    });
  }

  const advice = accuracyM === null ? null : accuracyAdvice(accuracyM);

  return (
    <div className="border-border-base rounded-lg border p-3">
      <p className="text-sm font-medium">
        Household location <span className="text-text-subtle font-normal">(optional)</span>
      </p>
      <p className="text-text-muted mt-1 text-xs">
        Record it now if you know where the house is. You can leave this empty and add it later from
        the household&rsquo;s record — a point captured at the gate is better than one guessed at a
        desk.
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={useCurrentLocation}
          disabled={geo.kind === "locating"}
          className={BUTTON}
        >
          {geo.kind === "locating" ? "Getting a fix…" : "Use current location"}
        </button>
        <button
          type="button"
          onClick={() => setMapOpen((open) => !open)}
          aria-expanded={mapOpen}
          className={BUTTON}
        >
          {mapOpen ? "Hide the map" : "Place a pin on the map"}
        </button>
        <button
          type="button"
          onClick={() => setManualOpen((open) => !open)}
          aria-expanded={manualOpen}
          className={BUTTON}
        >
          {manualOpen ? "Hide manual entry" : "Enter coordinates"}
        </button>
      </div>

      {geo.kind === "insecure" ? (
        <p role="status" className={`${WARNING} mt-3`}>
          This page is not on a secure origin, so the browser refuses to report a location and will
          not offer a permission prompt. Open IdentiPet over <code>https</code>, place a pin on the
          map, or enter the coordinates by hand.
        </p>
      ) : null}
      {geo.kind === "blocked" ? (
        <p role="status" className={`${WARNING} mt-3`}>
          Location is blocked for this site in your browser, so pressing the button again will not
          ask. Allow it from the location icon in the address bar, or enter the coordinates by hand.
        </p>
      ) : null}
      {geo.kind === "dismissed" ? (
        <p role="status" className={`${WARNING} mt-3`}>
          The location request was declined. Press &ldquo;Use current location&rdquo; to be asked
          again, or enter the coordinates by hand.
        </p>
      ) : null}
      {geo.kind === "unavailable" ? (
        <p role="status" className={`${WARNING} mt-3`}>
          {geo.message}
        </p>
      ) : null}

      {/*
        Mounted only while open, so closing it releases the renderer rather
        than leaving a WebGL context running behind a `hidden` attribute. The
        point survives in state, so reopening returns to it.
      */}
      {mapOpen ? (
        <div className="mt-3">
          <LocationPicker value={point} onChange={placeByHand} accuracyM={accuracyM} />
        </div>
      ) : null}

      {manualOpen ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="ownerLongitude" className="mb-1 block text-sm font-medium">
              Longitude
            </label>
            <input
              id="ownerLongitude"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={typed.longitude}
              onChange={(event) => readTyped(event.target.value, typed.latitude)}
              placeholder="124.6459"
              className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
            />
          </div>
          <div>
            <label htmlFor="ownerLatitude" className="mb-1 block text-sm font-medium">
              Latitude
            </label>
            <input
              id="ownerLatitude"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={typed.latitude}
              onChange={(event) => readTyped(typed.longitude, event.target.value)}
              placeholder="8.4772"
              className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
            />
          </div>
        </div>
      ) : null}

      {point ? (
        <div className="mt-3 space-y-3">
          {/*
            Read back as numbers, because the map may have been closed and the
            boxes may never have been opened. Six decimal places is the
            register's stored precision — past what a dropped pin means, but
            not something to round away in the one place it is shown.
          */}
          <p className="text-text-muted text-xs">
            {fromDevice ? "Device reading" : "Placed by hand"} at {point.latitude.toFixed(6)},{" "}
            {point.longitude.toFixed(6)}
            {accuracyM === null ? ", with no accuracy recorded" : ` · ±${accuracyM} m`}.{" "}
            <button
              type="button"
              onClick={() => {
                placeByHand(null);
                setTyped({ longitude: "", latitude: "" });
                setGeo({ kind: "idle" });
              }}
              className="text-primary underline underline-offset-2"
            >
              Clear the location
            </button>
          </p>

          {advice && classifyAccuracy(accuracyM) === "poor" ? (
            <p role="status" className={WARNING}>
              {advice}
            </p>
          ) : null}

          <input type="hidden" name="longitude" value={point.longitude} />
          <input type="hidden" name="latitude" value={point.latitude} />
          <input
            type="hidden"
            name="locationSource"
            value={fromDevice ? "device_gps" : "manual_pin"}
          />
          {accuracyM === null ? null : <input type="hidden" name="accuracyM" value={accuracyM} />}

          <label htmlFor="locationConsent" className="flex items-start gap-2 text-sm">
            <input
              id="locationConsent"
              name="locationConsent"
              type="checkbox"
              className="mt-0.5 size-5 shrink-0"
            />
            <span>
              The household was asked and agreed to their location being recorded.
              <span className="text-text-subtle mt-0.5 block text-xs">
                Required once a location is set. A location with no recorded consent cannot be
                saved.
              </span>
            </span>
          </label>
          {errors?.consentGiven ? (
            <p className="text-danger text-xs">{errors.consentGiven.join(" ")}</p>
          ) : null}
          {errors?.longitude ? (
            <p className="text-danger text-xs">{errors.longitude.join(" ")}</p>
          ) : null}
          {errors?.latitude ? (
            <p className="text-danger text-xs">{errors.latitude.join(" ")}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

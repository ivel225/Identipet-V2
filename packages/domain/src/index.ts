/**
 * @identipet/domain — business rules shared by the web app and the mobile app.
 *
 * What belongs here: anything that must behave identically on both platforms —
 * the permission matrix, the tag payload format, derived clinical values, and
 * validation schemas.
 *
 * What does NOT belong here: anything platform-specific. No React, no
 * next/*, no react-native, no DOM, no filesystem. This package is consumed by
 * a Next.js server, a browser bundle, and Metro, so it must be plain
 * TypeScript that runs anywhere.
 *
 * Duplicating any of this into a second codebase is how the two apps quietly
 * start disagreeing about who may see an exact household address.
 */

export * from "./types";
export * from "./pet-sex";
export * from "./capabilities";
export * from "./derive";
export * from "./missing-info";
export * from "./labels";
export * from "./vaccines";
export * from "./device-contract";
export * from "./offline-register-contract";
export * from "./similarity";
export * from "./image-sanitise";
export * from "./tag-token";
export * from "./registrations";
export * from "./performance";
export * from "./schemas";
export * from "./scan-contract";
export * from "./sync-contract";
export * from "./sync-log-contract";
export * from "./location-quality";
export * from "./rate-limit";
export * from "./temporary-password";
export * from "./barangay-order";
export * from "./barangays";
export * from "./pagination";
export * from "./option-filter";
export * from "./pilot-time";
export * from "./grant-expiry";
export * from "./pin-check";
export * from "./tag-label";

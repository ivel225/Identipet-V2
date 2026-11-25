/** Browser-only cookies. The notice token can only request a revocation message. */
export const DEVICE_COOKIE = "identipet_device";
export const DEVICE_NOTICE_COOKIE = "identipet_device_notice";

export const DEVICE_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: 365 * 24 * 60 * 60,
} as const;

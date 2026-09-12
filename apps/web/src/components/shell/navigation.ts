import type { Capability } from "@identipet/domain";

export interface NavItem {
  href: string;
  label: string;
  /** Short label for the mobile bottom bar, where space is tight. */
  shortLabel: string;
  /**
   * Capability required to SEE this item.
   *
   * Visibility only. The route itself is protected server-side and the data
   * behind it is protected by RLS — omitting a link is a courtesy, never a
   * control.
   */
  capability?: Capability;
  /** Show in the mobile bottom bar (max 5 to stay tappable). */
  primary?: boolean;
  icon: NavIcon;
}

export type NavIcon =
  | "dashboard"
  | "scan"
  | "pets"
  | "owners"
  | "map"
  | "vaccinations"
  | "tags"
  | "archive"
  | "reports"
  | "users"
  | "audit"
  | "search";

export const NAV_ITEMS: readonly NavItem[] = [
  { href: "/", label: "Dashboard", shortLabel: "Home", icon: "dashboard", primary: true },
  { href: "/scan", label: "Scan Tag", shortLabel: "Scan", icon: "scan", primary: true },
  /*
    One box across the whole register.

    Not in the bottom bar: that holds five, and every one of them is
    somewhere people go all day. Search is what you reach for when you know a
    name and not which list it is in — a sidebar and account-menu errand.
  */
  { href: "/search", label: "Search", shortLabel: "Search", icon: "search" },
  { href: "/pets", label: "Pets", shortLabel: "Pets", icon: "pets", primary: true },
  { href: "/owners", label: "Owners", shortLabel: "Owners", icon: "owners", primary: true },
  {
    href: "/map",
    label: "Household Map",
    shortLabel: "Map",
    icon: "map",
    capability: "view_aggregate_map",
    primary: true,
  },
  {
    href: "/tags",
    label: "Tag Storage",
    shortLabel: "Tags",
    icon: "tags",
    capability: "manage_tags",
  },
  {
    /*
      Everything archived or removed, in one place, with Restore. Nothing in
      this system is deleted, so this is where "I removed the wrong one" gets
      undone. Shown to whoever may archive records; the page itself shows each
      section only to somebody allowed to restore what is in it.
    */
    href: "/archive",
    label: "Archive",
    shortLabel: "Archive",
    icon: "archive",
    capability: "edit_verified_records",
  },
  {
    href: "/reports",
    label: "Reports",
    shortLabel: "Reports",
    icon: "reports",
    capability: "export_reports",
  },
  {
    href: "/audit",
    label: "Scan & Audit Log",
    shortLabel: "Audit",
    icon: "audit",
    capability: "view_audit_log",
  },
  {
    href: "/users",
    label: "User Management",
    shortLabel: "Users",
    icon: "users",
    capability: "manage_users",
  },
];

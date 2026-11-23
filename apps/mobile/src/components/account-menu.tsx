import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { signOutWithWarning } from "../unsent";
import { Text } from "./text";
import { useMemo } from "react";
import { ROLE_LABELS, type Capability } from "@identipet/domain";
import { Icon, type Glyph } from "./icons";
import { useSession } from "../use-session";
import { sessionCan } from "../auth";
import { useTheme } from "../use-theme";
import type { Theme } from "../theme";

/**
 * The console's account menu, on a phone.
 *
 * The web app's bottom bar holds five destinations and its account menu holds
 * the rest: Search, Tag storage, Archive, Reports, the Scan & Audit log and
 * User management, each shown only to somebody who holds the capability for
 * it. The field app had five tabs and nothing else, so those six simply did
 * not exist on the phone — which is most of what "there are still missing
 * buttons" meant.
 *
 * ## Why some entries here say where they are instead of opening
 *
 * Because the honest answer differs per destination, and hiding the ones a
 * phone cannot do would repeat exactly the mistake that hid tap-to-scan.
 *
 * Search and Tag storage are here and work — the device endpoints behind them
 * exist. Reports, Archive, the audit log and user management are not screens
 * on this device: an export is a file, restoring an archived record needs the
 * reasons and the trail that go with it, and creating a member of staff is not
 * something anybody should do from a doorstep. They are listed, greyed, and
 * say so — so a field officer knows the function exists and where it lives,
 * rather than concluding the app forgot it.
 *
 * The capability still decides whether an entry appears at all, exactly as the
 * console's navigation does. This is a menu, not an authorization boundary:
 * every endpoint behind it checks for itself.
 */

export type MenuAction =
  | "signin"
  | "search"
  | "tags"
  | "due"
  | "archive"
  | "capture"
  | "queue"
  | "settings"
  | "signout"
  | "reports"
  | "audit"
  | "users";

interface Entry {
  action: MenuAction;
  label: string;
  meta?: string;
  icon: Glyph;
  capability?: Capability;
  /** Listed, explained, and not tappable. */
  consoleOnly?: boolean;
}

const ENTRIES: Entry[] = [
  { action: "search", label: "Search", meta: "Owners and pets at once", icon: "search" },
  {
    action: "tags",
    label: "Tag storage",
    meta: "Blank tags waiting to be linked",
    icon: "tags",
    capability: "manage_tags",
  },
  /*
    "Vaccinations due" is reached from the dashboard only, as on the console:
    it is a daily list to start from, not a destination to navigate to.
  */
  {
    action: "archive",
    label: "Archive",
    meta: "Restore anything put away by mistake",
    icon: "clock",
    capability: "edit_verified_records",
  },
  { action: "capture", label: "Register owner", meta: "Works offline", icon: "owners" },
  { action: "queue", label: "Queue", meta: "What this device has not sent", icon: "clock" },
  { action: "settings", label: "Settings", meta: "Server, appearance, sign-in", icon: "user" },

  /*
    These three were listed greyed out as "in the console". They are here now,
    on the same server rules as the console, so the two apps offer the same
    functions — the capability still decides whether each appears at all.
  */
  {
    action: "reports",
    label: "Reports",
    meta: "CSV export",
    icon: "tags",
    capability: "export_reports",
  },
  {
    action: "audit",
    label: "Scan & audit log",
    meta: "Who changed what, and every scan",
    icon: "alert",
    capability: "view_audit_log",
  },
  {
    action: "users",
    label: "User management",
    meta: "Roles, access and accounts",
    icon: "owners",
    capability: "manage_users",
  },
];

export function AccountMenu({
  open,
  onClose,
  onAction,
}: {
  open: boolean;
  onClose: () => void;
  onAction: (action: MenuAction) => void;
}) {
  const theme = useTheme();
  const styles = useMemo(() => makeMenuStyles(theme), [theme.scheme]);
  const { session, signOut } = useSession();

  /*
    Signed out, only the entries with no capability are shown. The development
    role does not stand in for one here: it selects which seeded person a
    request is attributed to, and pretending it grants Tag storage would put a
    door on screen that the server then refuses.
  */
  const visible = ENTRIES.filter((e) => !e.capability || sessionCan(session, e.capability));

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => {}}>
          <View style={styles.head}>
            <View style={styles.avatar}>
              <Text style={styles.avatarLetter}>
                {(session?.displayName ?? "?").trim().charAt(0).toUpperCase() || "?"}
              </Text>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.role}>
                {session ? ROLE_LABELS[session.role] : "Not signed in"}
              </Text>
              <Text style={styles.name} numberOfLines={1}>
                {session?.displayName ?? "Sign in from Settings"}
              </Text>
            </View>
          </View>

          <ScrollView bounces={false}>
            {visible.map((entry) => (
              <Pressable
                key={entry.action}
                disabled={entry.consoleOnly}
                onPress={() => {
                  onClose();
                  onAction(entry.action);
                }}
                accessibilityRole="button"
                accessibilityState={{ disabled: Boolean(entry.consoleOnly) }}
                style={({ pressed }) => [
                  styles.row,
                  pressed && !entry.consoleOnly && styles.rowPressed,
                ]}
              >
                <Icon
                  name={entry.icon}
                  size={20}
                  color={entry.consoleOnly ? theme.color.textSubtle : theme.color.text}
                />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[styles.rowLabel, entry.consoleOnly && styles.rowLabelMuted]}>
                    {entry.label}
                  </Text>
                  {entry.meta ? <Text style={styles.rowMeta}>{entry.meta}</Text> : null}
                </View>
                {entry.consoleOnly ? null : <Icon name="chevron-right" size={16} />}
              </Pressable>
            ))}

            {session ? (
              <Pressable
                onPress={() => {
                  onClose();
                  signOutWithWarning(signOut);
                }}
                accessibilityRole="button"
                style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
              >
                <Icon name="chevron-left" size={20} color={theme.color.danger} />
                <Text style={[styles.rowLabel, { color: theme.color.danger }]}>Sign out</Text>
              </Pressable>
            ) : (
              /*
                Somebody who chose to continue without an account has no other
                way back to the form — the shell only shows it before the first
                launch decision. This is that way back.
              */
              <Pressable
                onPress={() => {
                  onClose();
                  onAction("signin");
                }}
                accessibilityRole="button"
                style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
              >
                <Icon name="user" size={20} color={theme.color.primary} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[styles.rowLabel, { color: theme.color.primary }]}>Sign in</Text>
                  <Text style={styles.rowMeta}>Work against real records</Text>
                </View>
              </Pressable>
            )}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function makeMenuStyles(theme: Theme) {
  return StyleSheet.create({
    scrim: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.45)" },
    sheet: {
      maxHeight: "80%",
      paddingBottom: theme.space(6),
      borderTopLeftRadius: theme.radius.xl,
      borderTopRightRadius: theme.radius.xl,
      borderTopWidth: 1,
      borderColor: theme.color.border,
      backgroundColor: theme.color.surfaceRaised,
    },
    head: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.space(3),
      padding: theme.space(4),
      borderBottomWidth: 1,
      borderBottomColor: theme.color.border,
    },
    avatar: {
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.color.primary,
    },
    avatarLetter: { color: theme.color.primaryFg, fontSize: 15, fontWeight: "700" },
    role: { ...theme.label, color: theme.color.textSubtle },
    name: { fontSize: 15, fontWeight: "700", color: theme.color.text },

    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.space(3),
      minHeight: theme.touchTarget + 6,
      paddingHorizontal: theme.space(4),
    },
    rowPressed: { backgroundColor: theme.color.surfaceSunken },
    rowLabel: { fontSize: 15, fontWeight: "600", color: theme.color.text },
    rowLabelMuted: { color: theme.color.textSubtle, fontWeight: "500" },
    rowMeta: { fontSize: 12, color: theme.color.textMuted, marginTop: 1 },
  });
}

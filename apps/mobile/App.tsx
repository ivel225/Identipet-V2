import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PerformanceCard } from "./src/components/performance-card";
import { loadPerfSettings } from "./src/perf";
import { ignoreTagsUnlessScanning } from "./src/nfc";
import {
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Pressable,
  RefreshControl,
  ScrollView,
  StatusBar,
  StyleSheet,
  View,
} from "react-native";
import { Text } from "./src/components/text";
/*
  Insets from the platform, rather than guessed.

  react-native's own SafeAreaView is deprecated AND applies insets on iOS only
  — on Android it renders as a plain View, which is why the header sat on top
  of the clock and the signal icons on a real phone. This package reports the
  real insets on both, including the gesture bar at the foot of the screen that
  the tab bar was ignoring.
*/
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import {
  ROLE_LABELS,
  type Capability,
  type UserRole,
  UNSAVED_CHANGES_TITLE,
} from "@identipet/domain";

import { Banner, Card, CardTitle, Chip, Hint } from "./src/components/ui";
import { BrandMark, Icon, type Glyph } from "./src/components/icons";
import { THEME_CHOICES } from "./src/theme-choice";
import { CaptureScreen } from "./src/screens/CaptureScreen";
import { LocationCaptureScreen } from "./src/screens/LocationCaptureScreen";
import { PetCaptureScreen } from "./src/screens/PetCaptureScreen";
import { HomeScreen } from "./src/screens/HomeScreen";
import { MapScreen } from "./src/screens/MapScreen";
import { OwnersScreen } from "./src/screens/OwnersScreen";
import { PetForHouseholdScreen } from "./src/screens/PetForHouseholdScreen";
import { PetsScreen } from "./src/screens/PetsScreen";
import { OwnerRecordScreen, PetRecordScreen } from "./src/screens/RecordScreens";
import { SearchScreen } from "./src/screens/SearchScreen";
import { SignInScreen } from "./src/screens/SignInScreen";
import { ArchiveScreen } from "./src/screens/ArchiveScreen";
import { DueScreen } from "./src/screens/DueScreen";
import { AuditScreen } from "./src/screens/AuditScreen";
import { ReportsScreen } from "./src/screens/ReportsScreen";
import { UsersScreen } from "./src/screens/UsersScreen";
import { RevisionProvider } from "./src/use-register";
import { OutboxSnapshotProvider, findOwnerDraft, retargetOpenRecords } from "./src/local-records";
import { ScrollTopProvider } from "./src/scroll-top";
import { UnsavedProvider } from "./src/unsaved";
import { PasswordCard } from "./src/components/password-card";
import { TagStorageScreen } from "./src/screens/TagStorageScreen";
import { AccountMenu } from "./src/components/account-menu";
import { QueueScreen } from "./src/screens/QueueScreen";
import { ScanScreen } from "./src/screens/ScanScreen";
import { STATUS_TEXT, useOutbox } from "./src/useOutbox";
import { ThemeProvider, useTheme, useThemeChoice } from "./src/use-theme";
import { greetingName, ROLE_SHORT } from "./src/greeting-name";
import { viewerCan } from "./src/auth";
import { SessionProvider, useSession } from "./src/use-session";
import { ServerAddressCard, useServerAddress } from "./src/server-address";
import { SignInCard } from "./src/components/sign-in";
import { setQueueOwner } from "./src/queue-owner";
import { setGuestDeployment } from "./src/outbox";
import type { Theme } from "./src/theme";

const ROLES: UserRole[] = ["administrator", "veterinary_staff", "field_personnel"];

/**
 * The five the bottom bar carries, and the three it does not.
 *
 * The console's phone layout has exactly these five, in this order, and the
 * field app now matches it — somebody who has used one should not have to
 * learn where things are in the other.
 *
 * Capture, Queue and Settings are not among them, and that is not an
 * oversight. Five is the ceiling for a bottom bar that stays tappable
 * one-handed, and the three left out are not destinations in the same sense:
 * Capture is an action started from Home, Queue is a state the status strip
 * already reports and links to, and Settings hangs off the account pill, which
 * is precisely where the web app keeps it. Each opens over the current tab and
 * returns to it, so nothing became unreachable.
 */
type Tab = "home" | "scan" | "pets" | "owners" | "map";

/** Opened over a tab, and closed back to it. */
type Overlay =
  | "addPet"
  | "archive"
  | "audit"
  | "capture"
  | "due"
  | "location"
  | "pet"
  | "queue"
  | "reports"
  | "search"
  | "settings"
  | "tags"
  | "users";

/**
 * A record opened from a list, and the ones opened from it.
 *
 * Named `OpenRecord` because `Record` is TypeScript's own utility type, which
 * `OVERLAY_TITLE` above uses — a local type of that name compiles until the
 * moment something else in the file wants the real one.
 *
 * A stack rather than a single value, because the two records point at each
 * other: an animal names its household and a household lists its animals. One
 * value would make "back" from the second record land on the list rather than
 * on the first, which is the sort of navigation people describe as the app
 * losing their place.
 */
type OpenRecord = { kind: "pet" | "owner"; id: string };

const TABS: { id: Tab; label: string; icon: Glyph; capability?: Capability }[] = [
  { id: "home", label: "Home", icon: "dashboard" },
  { id: "scan", label: "Scan", icon: "scan" },
  { id: "pets", label: "Pets", icon: "pets" },
  { id: "owners", label: "Owners", icon: "owners" },
  { id: "map", label: "Map", icon: "map", capability: "view_aggregate_map" },
];

const OVERLAY_TITLE: Record<Overlay, string> = {
  addPet: "Register a pet",
  archive: "Archive",
  due: "Vaccinations due",
  audit: "Scan & audit log",
  reports: "Reports",
  users: "User management",
  capture: "Register owner",
  location: "Record household location",
  pet: "Register a pet",
  search: "Search",
  tags: "Tag storage",
  queue: "Queue",
  settings: "Settings",
};

/*
  Pages that open with their own `PageHeader` (title plus a line saying what
  the page is). The frame shows only the way back on these: printing
  OVERLAY_TITLE as well put the same title on screen twice, one under the
  other. The rest have no header of their own, so the frame's title is theirs.
*/
const OWN_HEADER: ReadonlySet<Overlay> = new Set<Overlay>([
  "archive",
  "due",
  "audit",
  "reports",
  "users",
  "search",
  "tags",
]);

/**
 * Light / Dark / System.
 *
 * `System` is one of the three, not the absence of the other two: following
 * the phone is the behaviour anybody gets who never opens this screen, and a
 * two-state toggle would take it away permanently the first time somebody
 * pressed either button.
 *
 * The chips are radios rather than a switch for the same reason — a switch has
 * two positions and this has three, and dressing a three-way choice as a
 * two-way one is how "System" ends up unreachable.
 */
function AppearanceCard() {
  const { choice, setChoice } = useThemeChoice();
  const theme = useTheme();

  return (
    <Card>
      <CardTitle>Appearance</CardTitle>
      <Hint>
        System follows your phone&apos;s own light or dark setting, which is what this app does
        until you choose otherwise.
      </Hint>

      <View
        accessibilityRole="radiogroup"
        accessibilityLabel="Colour theme"
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          gap: theme.space(2),
          marginTop: theme.space(3),
        }}
      >
        {THEME_CHOICES.map(({ value, label }) => (
          <Chip
            key={value}
            label={label}
            active={choice === value}
            onPress={() => setChoice(value)}
          />
        ))}
      </View>
    </Card>
  );
}

function FieldApp() {
  const theme = useTheme();
  /*
    Rebuilt only when the appearance changes. The shell used to call
    StyleSheet.create once at module scope with the light palette baked in, so
    a phone set to dark got a light app — which is the single most visible way
    a field tool reads as unfinished beside the web app it belongs to.
  */
  const styles = useMemo(() => makeAppStyles(theme), [theme.scheme]);

  const [tab, setTab] = useState<Tab>("home");
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [records, setRecords] = useState<OpenRecord[]>([]);
  const [menu, setMenu] = useState(false);

  /*
    Whether somebody has chosen to work without an account this launch.

    Deliberately not persisted. A phone that remembered the choice would open
    straight past the sign-in screen forever, which is how a shared device ends
    up attributing a day's captures to nobody.
  */
  const [guest, setGuest] = useState(false);

  const openRecord = (record: OpenRecord) => setRecords((stack) => [...stack, record]);
  const closeRecord = () => setRecords((stack) => stack.slice(0, -1));

  /*
    What a finished save says, on the screen it returns to.

    A capture is queued on the phone, so the new record may not be in the list
    yet when the screen comes back — it appears once the sync lands. Without a
    sentence saying so, returning to a list that does not contain the thing just
    saved reads as a save that failed. Clears itself, as a snackbar does.
  */
  const [notice, setNotice] = useState<string | null>(null);
  // Performance testing's switch, read once so the first scan already knows it.
  useEffect(() => {
    void loadPerfSettings();
  }, []);

  // A tag touched to the phone does nothing unless "Scan a tag" was pressed.
  useEffect(() => {
    void ignoreTagsUnlessScanning();
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 7000);
    return () => clearTimeout(timer);
  }, [notice]);

  /* Pull to refresh: bumps the revision every register read depends on. */
  const [pulled, setPulled] = useState(0);
  const [pulling, setPulling] = useState(false);
  const [viewport, setViewport] = useState(0);

  /* "Show on the map" and "Record location" from an owner's record. */
  const [mapFocus, setMapFocus] = useState<string | null>(null);
  const [locationFor, setLocationFor] = useState<{ id: string; name: string } | null>(null);

  /*
    Every new page opens at its top, as a console page does. The body is one
    ScrollView shared by all tabs, so without this Home reopened halfway down
    with its greeting and first tiles out of sight.
  */
  const scroller = useRef<ScrollView>(null);
  const scrollToTop = useMemo(() => () => scroller.current?.scrollTo({ y: 0, animated: true }), []);
  useEffect(() => {
    scroller.current?.scrollTo({ y: 0, animated: false });
  }, [tab, overlay, records.length]);
  const record = records[records.length - 1] ?? null;
  const [role, setRole] = useState<UserRole>("field_personnel");

  const { session, scope: staffScope, loading: sessionLoading, token, signOut } = useSession();
  // Changing the server signs out first; see src/server-address.tsx.
  const server = useServerAddress(staffScope, signOut);
  const baseUrl = server.baseUrl;
  const canRegister = viewerCan(session, role, "register_records");
  const canEditRecords = viewerCan(session, role, "edit_verified_records");
  const canViewAggregateMap = viewerCan(session, role, "view_aggregate_map");
  const visibleTabs = useMemo(
    () => TABS.filter((t) => !t.capability || viewerCan(session, role, t.capability)),
    [session, role],
  );

  useEffect(() => {
    setQueueOwner(
      session ? { profileId: session.profileId, baseUrl, displayName: session.displayName } : null,
    );
    // Development guest mode (fixtures, no session) keeps its own queue per server.
    setGuestDeployment(baseUrl);
  }, [session, baseUrl]);
  const outbox = useOutbox({
    baseUrl,
    role,
    getToken: token,
    profileId: session?.profileId,
    scope: staffScope,
  });

  /*
    A record opened from its local id follows its capture to the server id once
    it syncs, so the open screen never ends up naming a draft the Queue cleared.
  */
  useEffect(() => {
    setRecords((stack) => retargetOpenRecords(stack, outbox.snapshot.items) as OpenRecord[]);
  }, [outbox.snapshot.items]);

  const locationOwnerDraft = locationFor
    ? findOwnerDraft(outbox.snapshot.items, locationFor.id)
    : undefined;
  const locationOwnerTarget = locationFor
    ? locationOwnerDraft && !locationOwnerDraft.entityId
      ? ({ kind: "draft", clientOperationId: locationOwnerDraft.localId } as const)
      : ({ kind: "registered", id: locationOwnerDraft?.entityId ?? locationFor.id } as const)
    : null;
  const canOpenLocation = canEditRecords || (Boolean(locationOwnerDraft) && canRegister);

  useEffect(() => {
    if (tab === "map" && !canViewAggregateMap) {
      setTab("home");
    }
    if (
      (!canRegister && (overlay === "capture" || overlay === "pet" || overlay === "addPet")) ||
      (!canOpenLocation && overlay === "location")
    ) {
      setOverlay(null);
    }
  }, [tab, overlay, canViewAggregateMap, canRegister, canOpenLocation]);

  /*
    After a capture: send it NOW, and say what happened.

    This used to call `outbox.refresh()`, which only recounts the local queue.
    The record then sat on the phone until the next 15-second poll, while the
    list the person had just returned to had already loaded without it — and
    nothing reloaded it afterwards. `syncNow` sends straight away, and the
    revision it moves is what makes that list reload when the record lands.
  */
  /*
    Unsaved work on screen, by the form that holds it. See `src/unsaved.ts`.

    A ref, not state: reporting must not re-render the whole shell on every
    keystroke, and it is only ever read at the moment somebody tries to leave.
  */
  const unsaved = useRef(new Map<string, string>());
  const reportUnsaved = useCallback((id: string, message: string | null) => {
    if (message) unsaved.current.set(id, message);
    else unsaved.current.delete(id);
  }, []);

  /** Run a navigation, asking first if leaving would lose unsaved work. */
  const confirmLeave = (leave: () => void) => {
    const message = [...unsaved.current.values()][0];
    if (!message) {
      leave();
      return;
    }
    Alert.alert(UNSAVED_CHANGES_TITLE, message, [
      { text: "Keep editing", style: "cancel" },
      {
        text: "Discard",
        style: "destructive",
        onPress: () => {
          unsaved.current.clear();
          leave();
        },
      },
    ]);
  };

  const afterSave = (summary: string | null) => {
    const sending = outbox.syncNow();
    if (!summary) return;

    const kept = `${summary} Saved on this phone; it will be sent when there is signal.`;
    if (!outbox.online) {
      setNotice(kept);
      return;
    }

    /*
      A network is not a server. On a captive hotspot, or with the office
      unreachable, the phone reports itself online and the send still fails —
      so "Sending now" is corrected by what the attempt actually did.
    */
    const optimistic = `${summary} Sending to the office now.`;
    setNotice(optimistic);
    void sending.then((after) => {
      if (after.needsAttention > 0) {
        setNotice((current) => (current === optimistic ? null : current));
        return;
      }
      if (after.pending + after.syncing + after.failed > 0) {
        setNotice((current) => (current === optimistic ? kept : current));
      }
    });
  };

  /*
    Leaving an overlay, by the back link or the Android back button.

    "Add pet" and "Record location" are opened FROM a household's record, so
    leaving them returns to that record — as the console's Cancel does —
    rather than dropping to whatever tab happened to be underneath.
  */
  const returnsToHousehold = overlay === "addPet" || overlay === "location";
  const closeOverlay = () => {
    const household = returnsToHousehold ? locationFor : null;
    setOverlay(null);
    if (household) openRecord({ kind: "owner", id: household.id });
  };

  const onPull = async () => {
    setPulling(true);
    try {
      await outbox.syncNow();
    } finally {
      setPulled((n) => n + 1);
      setPulling(false);
    }
  };

  /*
    Android's back button.

    Nothing handled it, so it went straight to the system — which closes the
    app. Pressing back on a half-filled form, the most natural thing a person
    does on Android, threw the form away and put them on the home screen. It
    now walks back the way the app's own back link does: menu, then the open
    record, then the overlay, then Home. Only from Home does it leave.
  */
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!session && !guest) return false; // the sign-in screen: leave
      if (menu) {
        setMenu(false);
        return true;
      }
      if (records.length > 0) {
        confirmLeave(() => setRecords((stack) => stack.slice(0, -1)));
        return true;
      }
      if (overlay !== null) {
        confirmLeave(closeOverlay);
        return true;
      }
      if (tab !== "home") {
        confirmLeave(() => setTab("home"));
        return true;
      }
      return false;
    });
    return () => subscription.remove();
    // No dependency list, on purpose: the handler must read the CURRENT
    // navigation state, and re-subscribing per render costs nothing.
  });

  const statusTone =
    outbox.status === "online"
      ? theme.color.success
      : outbox.status === "offline" || outbox.status === "pending"
        ? theme.color.warning
        : outbox.status === "syncing"
          ? theme.color.primary
          : theme.color.danger;

  // Failed already includes those needing attention; photos and tags wait too.
  const queueCount =
    outbox.snapshot.pending +
    outbox.snapshot.syncing +
    outbox.snapshot.failed +
    outbox.totals.photos +
    outbox.totals.tagLinks +
    outbox.totals.offlineTags;

  /*
    Signed in, this is the person. Signed out, it is still the role the device
    is acting as, which is the honest thing to show: the header is not a
    greeting, it is a statement of what this device may currently do.
  */
  /*
    The console's phone pill: a short role badge ("Admin") over the first name,
    in capitals — not the full role and full name, which crowded the header.
  */
  const identity = {
    role: ROLE_SHORT[session?.role ?? role],
    fullRole: ROLE_LABELS[session?.role ?? role],
    name: session ? greetingName(session.displayName) : "Not signed in",
    initial: (session?.displayName ?? "?").trim().charAt(0).toUpperCase() || "?",
  };

  /*
    Signed out, the app is the sign-in screen — as the console is. It waits for
    the stored session to be read first, so a signed-in phone does not flash a
    login form on every launch.
  */
  if (!sessionLoading && !session && !guest) {
    return (
      <SafeAreaView style={styles.screen} edges={["top", "bottom", "left", "right"]}>
        <StatusBar
          barStyle={theme.scheme === "dark" ? "light-content" : "dark-content"}
          backgroundColor={theme.color.surface}
        />
        <SignInScreen
          baseUrl={baseUrl}
          onSkip={() => setGuest(true)}
          onUseBuiltIn={server.builtIn ? undefined : () => void server.resetToBuiltIn()}
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screen} edges={["top", "bottom", "left", "right"]}>
      {/*
        The status bar follows the surface behind it, which is the app's own
        rather than a block of accent colour. That makes the pairing the
        obvious one: dark scheme, light icons.

        It used to be inverted, and the comment here explained why — the header
        was a solid band of primary, light enough in dark mode that white icons
        on it vanished. The band is gone, and so is the exception.
      */}
      <StatusBar
        barStyle={theme.scheme === "dark" ? "light-content" : "dark-content"}
        backgroundColor={theme.color.surface}
      />

      {/*
        The same bar the web app carries on a phone: the mark and wordmark on
        the left, who you are on the right. The mark is the launcher icon file
        rather than a redrawing of it — this app has no SVG renderer, and a paw
        approximated out of Views would be one more place for the drawing to
        drift away from the other four.

        Signed out, the identity still shows a role, because the role is real
        either way: it is the development switch below, and it decides what the
        server will let this device do.
      */}
      <View style={styles.header}>
        <View style={styles.brand}>
          <View style={styles.brandMark}>
            <BrandMark size={22} />
          </View>
          <Text style={styles.brandWord}>IdentiPet</Text>
        </View>

        {/*
          The account control, which opens Settings — the same thing the web
          app's account pill does, rather than a decoration that happens to
          show a name.
        */}
        <Pressable
          onPress={() => setMenu(true)}
          accessibilityRole="button"
          accessibilityLabel={
            session
              ? `Signed in as ${identity.name}. Open the account menu.`
              : "Not signed in. Open the account menu."
          }
          style={({ pressed }) => [styles.identity, pressed && styles.identityPressed]}
        >
          <View style={styles.avatar}>
            <Text style={styles.avatarLetter}>{identity.initial}</Text>
          </View>
          <View style={styles.identityText}>
            <View style={styles.identityBadge} accessibilityLabel={identity.fullRole}>
              <Text style={styles.identityRole} numberOfLines={1}>
                {identity.role.toUpperCase()}
              </Text>
            </View>
            <Text style={styles.identityName} numberOfLines={1}>
              {identity.name.toUpperCase()}
            </Text>
          </View>
        </Pressable>
      </View>

      {/*
        Connectivity is shown persistently, not only on the Queue tab. Someone
        capturing households needs to know at a glance whether their work has
        left the device — finding out at the end of the day is too late.
      */}
      <Pressable
        onPress={() => setOverlay("queue")}
        accessibilityRole="button"
        accessibilityLabel={`${STATUS_TEXT[outbox.status]}. ${queueCount} waiting to send. Open the queue.`}
        style={({ pressed }) => [
          styles.statusBar,
          { borderBottomColor: statusTone },
          pressed && styles.statusBarPressed,
        ]}
      >
        <View style={[styles.statusDot, { backgroundColor: statusTone }]} />
        <Text style={styles.statusText}>{STATUS_TEXT[outbox.status]}</Text>
        {queueCount > 0 ? <Text style={styles.statusCount}>{queueCount} queued</Text> : null}
      </Pressable>

      {/*
        Every tab, the map included, scrolls in one body — the console's phone
        layout. The map's WebView keeps the pan for a drag that starts on it.
      */}
      {/*
        The keyboard used to cover whatever field was being typed in.

        Expo SDK 57 draws edge to edge, and in that mode Android no longer
        shrinks the window when the keyboard opens — so the body kept its full
        height and every field in the lower half of a form sat behind the keys,
        typed into blind. Padding by the keyboard's height gives the ScrollView
        a viewport that ends above it, and the focused field scrolls into view.
        Only the body is wrapped: the tab bar below stays behind the keyboard
        rather than riding up on top of it.
      */}
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView
          ref={scroller}
          /*
            One pixel taller than the viewport, always.

            Android's ScrollView will not start a drag when its content fits on
            the screen — so pull to refresh worked on a long Pets list and did
            nothing on an Owners list of two. A short page is exactly where
            somebody pulls to see whether anything new has arrived.
          */
          onLayout={(event) => setViewport(event.nativeEvent.layout.height)}
          contentContainerStyle={[styles.body, viewport > 0 ? { minHeight: viewport + 1 } : null]}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={pulling}
              onRefresh={() => void onPull()}
              /*
                Not on the map: a downward drag there is a pan, and a refresh
                firing under somebody's finger mid-pan is the wrong answer.
              */
              enabled={!(tab === "map" && overlay === null && record === null)}
              colors={[theme.color.primary]}
              tintColor={theme.color.primary}
              progressBackgroundColor={theme.color.surfaceRaised}
            />
          }
        >
          <RevisionProvider value={outbox.revision + pulled}>
            <OutboxSnapshotProvider value={outbox.snapshot}>
              <ScrollTopProvider value={scrollToTop}>
                <UnsavedProvider value={reportUnsaved}>
                  {notice ? (
                    <View style={{ marginBottom: 12 }}>
                      <Banner tone="ok" title="Saved">
                        <Text style={{ fontSize: 13, lineHeight: 19, color: theme.color.text }}>
                          {notice}
                        </Text>
                      </Banner>
                    </View>
                  ) : null}
                  {/*
            The way back, on every overlay.

            An overlay with no visible exit is one a user escapes by guessing.
            It names the tab it returns to rather than saying "Back", for the
            reason the web app's parent links do: where you will land is more
            useful than which direction you are going.
          */}
                  {record ? (
                    <View style={{ gap: 12, marginBottom: 4 }}>
                      <Pressable
                        onPress={() => confirmLeave(closeRecord)}
                        accessibilityRole="button"
                        style={({ pressed }) => [styles.backRow, pressed && styles.backRowPressed]}
                      >
                        <Icon name="chevron-left" size={18} color={theme.color.primary} />
                        <Text style={styles.backLabel}>
                          {/*
                    Names what it returns to, which is the record underneath
                    when there is one and the list otherwise.
                  */}
                          {records.length > 1
                            ? records[records.length - 2].kind === "pet"
                              ? "Pet"
                              : "Household"
                            : (TABS.find((t) => t.id === tab)?.label ?? "Back")}
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}

                  {record?.kind === "pet" ? (
                    <PetRecordScreen
                      id={record.id}
                      baseUrl={baseUrl}
                      role={role}
                      onOpenOwner={(ownerId) => openRecord({ kind: "owner", id: ownerId })}
                      onSyncNow={() => void outbox.refresh().then(() => outbox.syncNow())}
                      onRemoved={(summary) => {
                        closeRecord();
                        afterSave(null);
                        setNotice(summary);
                      }}
                    />
                  ) : null}
                  {record?.kind === "owner" ? (
                    <OwnerRecordScreen
                      id={record.id}
                      baseUrl={baseUrl}
                      role={role}
                      onOpenPet={(petId) => openRecord({ kind: "pet", id: petId })}
                      onOpenOwner={(ownerId) => openRecord({ kind: "owner", id: ownerId })}
                      onShowOnMap={
                        canViewAggregateMap
                          ? (ownerId) => {
                              setRecords([]);
                              setOverlay(null);
                              setMapFocus(ownerId);
                              setTab("map");
                            }
                          : undefined
                      }
                      onRecordLocation={
                        canEditRecords || canRegister
                          ? (ownerId, name) => {
                              setLocationFor({ id: ownerId, name });
                              setRecords([]);
                              setOverlay("location");
                            }
                          : undefined
                      }
                      onAddPet={
                        canRegister
                          ? (ownerId, name) => {
                              setLocationFor({ id: ownerId, name });
                              setRecords([]);
                              setOverlay("addPet");
                            }
                          : undefined
                      }
                      onSyncNow={() => void outbox.refresh().then(() => outbox.syncNow())}
                      onRemoved={(summary) => {
                        closeRecord();
                        afterSave(null);
                        setNotice(summary);
                      }}
                    />
                  ) : null}

                  {overlay && record === null ? (
                    <View style={{ gap: 12, marginBottom: 4 }}>
                      <Pressable
                        onPress={() => confirmLeave(closeOverlay)}
                        accessibilityRole="button"
                        style={({ pressed }) => [styles.backRow, pressed && styles.backRowPressed]}
                      >
                        <Icon name="chevron-left" size={18} color={theme.color.primary} />
                        <Text style={styles.backLabel}>
                          {returnsToHousehold && locationFor
                            ? locationFor.name
                            : TABS.find((t) => t.id === tab)?.label}
                        </Text>
                      </Pressable>
                      {OWN_HEADER.has(overlay) ? null : (
                        <Text style={styles.overlayTitle}>{OVERLAY_TITLE[overlay]}</Text>
                      )}
                    </View>
                  ) : null}

                  {overlay === null && record === null && tab === "home" ? (
                    <HomeScreen
                      baseUrl={baseUrl}
                      role={role}
                      onOpenOwner={(ownerId) => openRecord({ kind: "owner", id: ownerId })}
                      onOpenPet={(petId) => openRecord({ kind: "pet", id: petId })}
                      /*
                A quick action goes to a TAB where the console has a tab, and
                opens an overlay where it does not. Sending everything to an
                overlay would leave the bottom bar showing Home while the
                screen showed Pets.
              */
                      onGo={(destination) => {
                        if (visibleTabs.some((t) => t.id === destination)) {
                          setOverlay(null);
                          setTab(destination as Tab);
                        } else if (
                          (destination === "capture" && !canRegister) ||
                          (destination === "map" && !canViewAggregateMap)
                        ) {
                          return;
                        } else {
                          setOverlay(destination as Overlay);
                        }
                      }}
                    />
                  ) : null}
                  {overlay === null && record === null && tab === "scan" ? (
                    <ScanScreen
                      baseUrl={baseUrl}
                      role={role}
                      onOpenPet={(petId) => openRecord({ kind: "pet", id: petId })}
                      onOpenOwner={(ownerId) => openRecord({ kind: "owner", id: ownerId })}
                      onScanLogged={() => void outbox.refresh().then(() => outbox.syncNow())}
                    />
                  ) : null}
                  {/*
            The map scrolls with the page, filters above and notes below, as
            the console's phone layout does. The map itself keeps its own pan:
            the WebView takes a drag that starts on it.
          */}
                  {overlay === null && record === null && tab === "map" && canViewAggregateMap ? (
                    <MapScreen
                      baseUrl={baseUrl}
                      role={role}
                      focusOwnerId={mapFocus}
                      onOpenOwner={(ownerId) => openRecord({ kind: "owner", id: ownerId })}
                    />
                  ) : null}
                  {overlay === null && record === null && tab === "pets" ? (
                    <PetsScreen
                      baseUrl={baseUrl}
                      role={role}
                      onRegister={canRegister ? () => setOverlay("pet") : undefined}
                      onOpen={(petId) => openRecord({ kind: "pet", id: petId })}
                    />
                  ) : null}
                  {overlay === null && record === null && tab === "owners" ? (
                    <OwnersScreen
                      baseUrl={baseUrl}
                      role={role}
                      onRegister={canRegister ? () => setOverlay("capture") : undefined}
                      onOpen={(ownerId) => openRecord({ kind: "owner", id: ownerId })}
                    />
                  ) : null}

                  {overlay === "capture" && record === null && canRegister ? (
                    <CaptureScreen
                      baseUrl={baseUrl}
                      role={role}
                      onCaptured={() => void outbox.syncNow()}
                      onDone={(summary) => {
                        setOverlay(null);
                        afterSave(summary);
                      }}
                      onOpenOwner={(ownerId) => {
                        setOverlay(null);
                        openRecord({ kind: "owner", id: ownerId });
                      }}
                    />
                  ) : null}
                  {overlay === "addPet" && record === null && locationOwnerTarget && canRegister ? (
                    <PetCaptureScreen
                      baseUrl={baseUrl}
                      role={role}
                      owner={locationOwnerTarget}
                      householdName={locationFor?.name ?? ""}
                      onDone={(animals) => {
                        setOverlay(null);
                        // Back to the household the animal was added to.
                        if (locationFor) openRecord({ kind: "owner", id: locationFor.id });
                        afterSave(animals.length > 0 ? `${animals.join(", ")} saved.` : null);
                      }}
                    />
                  ) : null}
                  {overlay === "location" &&
                  record === null &&
                  locationOwnerTarget &&
                  canOpenLocation ? (
                    <LocationCaptureScreen
                      owner={locationOwnerTarget}
                      householdName={locationFor?.name ?? ""}
                      onDone={() => {
                        setOverlay(null);
                        // Back to the household whose location this was, as Add pet
                        // already did. It used to drop to the Owners list.
                        if (locationFor) openRecord({ kind: "owner", id: locationFor.id });
                        afterSave(null);
                      }}
                    />
                  ) : null}
                  {overlay === "pet" && record === null && canRegister ? (
                    <PetForHouseholdScreen
                      baseUrl={baseUrl}
                      role={role}
                      onDone={(summary) => {
                        setOverlay(null);
                        afterSave(summary);
                      }}
                    />
                  ) : null}
                  {overlay === "queue" && record === null ? (
                    <QueueScreen
                      outbox={outbox}
                      role={role}
                      baseUrl={baseUrl}
                      onOpenOwner={(ownerId) => {
                        setOverlay(null);
                        openRecord({ kind: "owner", id: ownerId });
                      }}
                      onOpenPet={(petId) => {
                        setOverlay(null);
                        openRecord({ kind: "pet", id: petId });
                      }}
                    />
                  ) : null}
                  {overlay === "search" && record === null ? (
                    <SearchScreen
                      baseUrl={baseUrl}
                      role={role}
                      onOpenPet={(petId) => openRecord({ kind: "pet", id: petId })}
                      onOpenOwner={(ownerId) => openRecord({ kind: "owner", id: ownerId })}
                      onGo={(destination) => {
                        if (destination === "due") {
                          setOverlay("due");
                        } else {
                          setOverlay(null);
                          setTab(destination);
                        }
                      }}
                    />
                  ) : null}
                  {overlay === "tags" && record === null ? (
                    <TagStorageScreen baseUrl={baseUrl} role={role} />
                  ) : null}
                  {overlay === "audit" && record === null ? (
                    <AuditScreen baseUrl={baseUrl} role={role} />
                  ) : null}
                  {overlay === "reports" && record === null ? (
                    <ReportsScreen baseUrl={baseUrl} role={role} />
                  ) : null}
                  {overlay === "users" && record === null ? (
                    <UsersScreen baseUrl={baseUrl} role={role} />
                  ) : null}
                  {overlay === "due" && record === null ? (
                    <DueScreen
                      baseUrl={baseUrl}
                      role={role}
                      onOpenPet={(petId) => openRecord({ kind: "pet", id: petId })}
                    />
                  ) : null}
                  {overlay === "archive" && record === null ? (
                    <ArchiveScreen
                      baseUrl={baseUrl}
                      role={role}
                      onOpenPet={(petId) => openRecord({ kind: "pet", id: petId })}
                      onOpenOwner={(ownerId) => openRecord({ kind: "owner", id: ownerId })}
                    />
                  ) : null}
                  {overlay === "settings" && record === null ? (
                    <View style={{ gap: 16 }}>
                      <AppearanceCard />

                      <PerformanceCard />

                      <ServerAddressCard
                        baseUrl={baseUrl}
                        signedIn={session !== null}
                        onChange={server.change}
                      />

                      <SignInCard baseUrl={baseUrl} />

                      {/*
                Only with a session. The development role header is not a
                credential and cannot change a password — the server says so
                outright rather than failing somewhere deeper — so offering the
                card to a signed-out device would be offering a refusal.
              */}
                      {session ? <PasswordCard baseUrl={baseUrl} role={role} /> : null}

                      {/*
              The role switcher survives, and only while nobody is signed in.

              It selects which seeded person a request is attributed to on a
              server running fixture data, and the server ignores it entirely
              once real records are behind it. Leaving it visible beside a real
              session would suggest somebody can change their own role by
              tapping a chip, which is the opposite of what the capability
              matrix is for.
            */}
                      {session ? null : (
                        <Card>
                          <CardTitle>Development role</CardTitle>
                          <Hint>
                            Used only against a server running fixture data. Sign in above to work
                            against real records — a real server ignores this entirely.
                          </Hint>
                          <View style={styles.roleRow}>
                            {ROLES.map((r) => (
                              <Chip
                                key={r}
                                label={ROLE_LABELS[r]}
                                active={r === role}
                                onPress={() => setRole(r)}
                              />
                            ))}
                          </View>
                        </Card>
                      )}
                    </View>
                  ) : null}
                </UnsavedProvider>
              </ScrollTopProvider>
            </OutboxSnapshotProvider>
          </RevisionProvider>
        </ScrollView>
      </KeyboardAvoidingView>

      {/*
        The console's account menu. Every entry it shows is gated by the same
        capability the web navigation gates it with, and the four that are
        console work say so rather than being hidden — hiding a function is
        what made tap-to-scan look missing.
      */}
      <AccountMenu
        open={menu}
        role={role}
        onClose={() => setMenu(false)}
        onAction={(action) => {
          if (action === "signin") {
            // Back to the form. The shell renders it whenever there is no
            // session and nobody has chosen to work without one.
            setGuest(false);
            return;
          }

          if (action === "signout") {
            // The menu performs the sign-out itself; this puts the shell back
            // to the form rather than leaving the tabs up with no account.
            setGuest(false);
            return;
          }

          confirmLeave(() => {
            setRecords([]);
            setOverlay(action as Overlay);
          });
        }}
      />

      <View style={styles.tabBar}>
        {visibleTabs.map((t) => {
          const active = t.id === tab;
          return (
            <Pressable
              key={t.id}
              /*
                Choosing a destination closes whatever is open over the current
                one. Without this, tapping Owners while the capture form is up
                switches the tab underneath and leaves the form on screen — the
                app looks stuck on a screen the user has just navigated away
                from, and the only way out is the back row they were trying not
                to use.
              */
              onPress={() =>
                confirmLeave(() => {
                  setOverlay(null);
                  setRecords([]);
                  // A tab chosen by hand opens plainly, not on a household.
                  setMapFocus(null);
                  setTab(t.id);
                })
              }
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              style={[styles.tab, active && styles.tabActive]}
            >
              {/*
                No queue count here any more.

                It used to hang off a Queue tab that the console has no
                equivalent of. The count has not gone anywhere — the status
                strip above states it continuously and opens the queue when
                tapped, which is a better place for it: it is a fact about
                this device's connection, not a fifth destination.
              */}
              <Icon
                name={t.icon}
                size={20}
                color={active ? theme.color.primary : theme.color.textSubtle}
              />
              <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>{t.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

function makeAppStyles(theme: Theme) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.surface },

    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: theme.space(3),
      backgroundColor: theme.color.surface,
      borderBottomWidth: 1,
      borderBottomColor: theme.color.border,
      paddingHorizontal: theme.space(4),
      paddingVertical: theme.space(2),
    },

    brand: { flexDirection: "row", alignItems: "center", gap: theme.space(2.5) },
    brandMark: {
      width: 34,
      height: 34,
      borderRadius: theme.radius.md,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.color.primary,
    },
    brandWord: { color: theme.color.text, fontSize: 18, fontWeight: "700" },

    identity: {
      flexShrink: 1,
      flexDirection: "row",
      alignItems: "center",
      gap: theme.space(2),
      paddingLeft: theme.space(1),
      paddingRight: theme.space(3),
      paddingVertical: theme.space(1),
      borderWidth: 1,
      borderColor: theme.color.border,
      // A pill, which is what `rounded-full` gives the web's account control.
      borderRadius: 999,
    },
    avatar: {
      width: 30,
      height: 30,
      borderRadius: 15,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.color.primary,
    },
    avatarLetter: { color: theme.color.primaryFg, fontSize: 13, fontWeight: "700" },
    identityPressed: { backgroundColor: theme.color.surfaceSunken },
    identityText: { flexShrink: 1, alignItems: "flex-start", gap: 2 },
    identityBadge: {
      borderWidth: 1,
      borderColor: theme.color.borderStrong,
      borderRadius: 4,
      paddingHorizontal: 4,
      paddingVertical: 1,
    },
    identityRole: {
      fontSize: 10,
      fontWeight: "700",
      letterSpacing: 0.8,
      color: theme.color.textMuted,
    },
    identityName: { color: theme.color.text, fontSize: 12, fontWeight: "700", letterSpacing: 0.5 },

    statusBar: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.space(2),
      paddingHorizontal: theme.space(4),
      paddingVertical: theme.space(2),
      backgroundColor: theme.color.surfaceRaised,
      borderBottomWidth: 2,
    },
    statusBarPressed: { backgroundColor: theme.color.surfaceSunken },
    statusDot: { width: 8, height: 8, borderRadius: 4 },
    statusText: { fontSize: 12, color: theme.color.text, flex: 1 },
    statusCount: { fontSize: 12, fontWeight: "600", color: theme.color.textMuted },

    body: { padding: theme.space(4), paddingBottom: theme.space(10) },

    backRow: {
      flexDirection: "row",
      alignItems: "center",
      alignSelf: "flex-start",
      gap: theme.space(1),
      minHeight: theme.touchTarget,
      paddingRight: theme.space(3),
    },
    backRowPressed: { opacity: 0.6 },
    backChevron: { fontSize: 24, lineHeight: 26, color: theme.color.primary },
    backLabel: { fontSize: 15, fontWeight: "600", color: theme.color.primary },
    overlayTitle: { fontSize: 24, fontWeight: "700", color: theme.color.text },

    roleRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: theme.space(2),
      marginTop: theme.space(3),
    },

    tabBar: {
      flexDirection: "row",
      gap: theme.space(1),
      padding: theme.space(1.5),
      borderTopWidth: 1,
      borderTopColor: theme.color.border,
      backgroundColor: theme.color.surfaceRaised,
    },
    tab: {
      flex: 1,
      gap: 3,
      minHeight: theme.touchTarget,
      paddingVertical: theme.space(1),
      alignItems: "center",
      justifyContent: "center",
      borderRadius: theme.radius.md,
    },
    // The filled chip the web app puts behind the tab you are on.
    tabActive: { backgroundColor: theme.color.primarySoft },
    tabLabel: { fontSize: 12, color: theme.color.textSubtle },
    tabLabelActive: { color: theme.color.primary, fontWeight: "700" },
  });
}

/**
 * The provider has to sit ABOVE everything that reads the theme.
 *
 * `useTheme` inside the same component as the provider would read the context
 * it is itself creating and get the fallback, so the app it wraps is a
 * separate component rather than the same one.
 */
export default function App() {
  return (
    /*
      Above the theme, because the insets it measures are a property of the
      window rather than of the palette, and everything below needs both.
    */
    <SafeAreaProvider>
      <ThemeProvider>
        <SessionProvider>
          <FieldApp />
        </SessionProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

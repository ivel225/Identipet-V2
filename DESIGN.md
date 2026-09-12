# Design

> Source of truth for typography, colour, motion, layout and component tokens.
> **Read this before touching the UI in any subsequent session.**
> If generated UI contradicts this file, the UI is wrong — not this file.

## Aesthetic direction

**A precision civic instrument, in navy and electric blue.** A municipal record system holding
household names, contact numbers, photographs and exact coordinates, operated by clinic staff at a
desk and by field personnel one-handed in daylight. Deep navy panels, one blue accent, outline
icons, 16px cards; the dark theme is the reference look and the light theme is the same system with
the lights on. It should still read like instrument software — calm, high contrast, the interface
disappearing behind the data.

**It must not look generated.** Decoration is spent in exactly one place: the faint glow behind
the dashboard's collar. No glowing button shadows, no gradient text, no gradient fills on
controls, no emoji, no pill-shaped everything. Radii are fixed per role (controls 10–12px, cards
16px, the two shell panels 20px), and every icon is drawn to one 24-unit grid at one stroke.

The test for any change: does it help someone find a record faster, or does it decorate?

## Dials

- DESIGN_VARIANCE: **6** / 10 — asymmetric where it carries meaning, never for its own sake.
  Lower than the skill's default 8 on purpose: this is a records system, and a broken grid in a
  vaccination register is a hazard, not a flourish.
- MOTION_INTENSITY: **3** / 10 — feedback only. See Motion.
- VISUAL_DENSITY: **5** / 10 — dense in the data, airy around it.

## Rules the interface follows

Four decisions that are not about tokens, and so are not in the colour rules further down. They are
also the ones most easily undone by someone tidying up, which is why the reasoning is here rather
than only in a code comment.

### A slow page shows its shape, not the previous page

Every route is `force-dynamic` — the CSP nonce requires it — so each navigation is a server
round trip. With no Suspense boundary, Next holds the page you came FROM on screen until the
whole payload lands, and a tap looks like it did nothing. `/owners`, `/pets` and `/audit`
render their header and controls immediately and stream their records behind `ListSkeleton`,
keyed on the query so a new search re-suspends instead of leaving stale results up.

The skeleton mirrors the row it replaces — uneven name bars, a detail line, a chevron. One that
does not match produces a jump at the moment content lands, which reads as the layout breaking
rather than as loading finishing. It carries `aria-busy` and a "Loading…" text alternative, so
the wait is audible as well as visible.

`/users`, `/map` and `/reports` deliberately have no boundary: a handful of staff, a handful of
barangays, and no list at all. Adding one for consistency would be ceremony.

### A badge's mark names which axis it belongs to

A pet carries three independent statuses — registration, vaccination standing, and collar-tag
state — drawn as identical pills from one
palette. So a row can read "Verified" beside "Up to date", two green badges, or "Pending" beside
"Due soon", two amber ones. The shared palette actively misleads: it implies the two are the same
kind of thing.

A **filled dot** marks a decided state of the record — registration, tag. A **ring** marks a
standing that lapses with time, which is exactly what a vaccination schedule does. Learnable in
one sitting rather than guessed, and it survives colour-blindness because it is a shape.

Each badge is also preceded by visually hidden text naming its axis, so a screen reader hears
"Registration: Verified" and "Vaccination: Due soon" rather than two bare adjectives.

**That hidden text sits OUTSIDE the badge element, and must stay there.** Putting it inside
changes the badge's own text content, and the suite locates these with
`getByText(label, { exact: true })` — four end-to-end tests failed the first time it went in.
`tests/unit/status-badges.test.tsx` holds the whole contract, and both halves are
mutation-tested.

### A dropdown is sized to the screen it opens on

No panel that opens under a field may assume it opens downwards, or that a fixed height of it will
be visible. The bottom bar is `fixed` over the foot of the viewport, so a list that dropped a flat
`max-h-64` from a field low on a form ended up underneath it: the last options were unreachable, and
the list read as cut off rather than as scrollable. Eighty barangays behind that bar was the worst
case, and it shipped.

`ui/drop-placement.ts` measures the gap between the field and the bar's own top edge — the
viewport's foot where the bar is hidden, as it is on a desktop — and returns a height and a
direction. Opening upwards happens only when downwards cannot hold a couple of options AND there is
genuinely more room the other way; a panel that flips about while somebody types is worse than a
short one. The pet chooser, the barangay/owner combobox and the account menu all go through it, and
anything new that drops a panel must too.

### Every page that is not a destination says what it sits under

The shell lists top-level destinations and nothing else: a sidebar on a desktop, five slots on a
phone. From a record, an edit form or the account page the only way out was the browser's own back
gesture — which works, and is invisible.

So `PageHeader` takes a `parent`, and every page that is not in the navigation passes one. It is a
LINK UPWARDS, never a button that calls history back. The two look identical and differ exactly
where it matters here: a form that submitted and redirected leaves a stale form one step back, and a
resolved scan leaves a flow that is finished. The parent always exists and always says what it is.

A top-level page passes nothing. A control that appears on every screen stops being read on any of
them.

## Type stack

- Display, body, UI **and all quantities**: **Geist** (`next/font/google`, variable)
- **Geist Mono only for strings read character by character**: tag tokens, error digests, raw
  coordinates, anything meant to be compared or copied.

  The dividing line is how the figure is read, not whether it is a number. A count of pets is read
  as a _quantity_ — it belongs in the same family as the label above it. A 32-character tag token
  is read as a _sequence_ — mono earns its place there. Mono was originally used for the dashboard
  counts and it was wrong twice over: it put a visibly second typeface beside sans labels, and
  Geist Mono's slashed zero made a count of none look like an error code.

- No stylistic set is enabled. `ss01` was applied to `body` on the reasoning that its letterforms
  read better small; compared side by side at the sizes this interface actually uses, they did not.
  An alternate set changes every glyph in the application and needs a stronger reason than taste.
- Both faces declare an explicit `fallback` stack. `next/font/google` fetches at BUILD time, so a
  build without network access silently ships an application with no webfont; without a stack the
  fallback is the browser default, which on Windows is a serif.
- Tabular lining figures on every numeric surface (`.tabular-nums`, `table`, `time`, `code`,
  `.font-mono`). Every figure here is a count, a date, a coordinate or an identifier, and all four
  are read in columns — proportional digits make the column jitter as values change. This is what
  actually bought the column stability that mono was being used for.

Two families, no more. **Banned:** Inter, Roboto, Arial, system-ui, and any serif — this is a
dashboard.

## Colour tokens

Full definitions in `apps/web/src/app/globals.css`. Neutrals carry a **navy tint (hue 262–268)**;
the single accent is **electric blue at 263**.

The accent is TWO tokens, because no single blue passes both jobs on the dark navy: light enough to
read as link text (4.5:1 on the surfaces) and dark enough to carry a near-white label (4.5:1 under
it). `--primary` is the text and outline blue; `--primary-solid` is the fill a label sits on —
buttons, the active theme choice, avatars. `bg-primary` is no longer used as a fill anywhere.

```css
/* light */
--surface: oklch(0.972 0.007 262); /* page                         */
--surface-raised: oklch(0.993 0.002 262); /* cards — NOT #fff             */
--primary: oklch(0.5 0.17 263); /* links, outlines             */
--primary-solid: oklch(0.52 0.19 263); /* fills under a label          */
/* dark — the reference look */
--surface: oklch(0.155 0.03 268); /* page                         */
--surface-raised: oklch(0.2 0.036 266); /* cards and panels             */
--surface-sunken: oklch(0.25 0.045 265); /* icon wells, hover            */
--primary: oklch(0.76 0.12 262); /* link text on navy            */
--primary-solid: oklch(0.54 0.2 263); /* button fill, white label     */
```

Three rules the tokens encode:

1. **Semantic, never literal.** Components reference `surface` / `border` / `danger`. The dark
   theme is ~20 redefinitions, not an audit of every component.
2. **Nothing is pure.** No `#fff`, no `#000`. Every neutral carries the slate hue.
3. **Colour is never the only signal.** Every status badge carries a text label as well as a tone.

**Two hard-won constraints:**

- **`--border-strong` must clear 3:1** against `surface-raised`. On an input, the border is the
  only thing identifying the control (WCAG 1.4.11). `--border` stays light because a divider is
  not a control.
- **Every token must be inside the sRGB gamut.** OKLCH can express colours no display can show,
  and the browser then gamut-maps them to something lighter. Two badges were certified at 4.9:1 and
  rendered at 4.2:1 for exactly this reason. `pnpm check:contrast --fit` prints in-gamut
  replacements.

**Banned:** purple→blue gradients, pure `#000`/`#FFF`, a second accent, untinted shadows, glow
shadows on controls, gradient text.

## Shadows

Two levels, tinted toward the neutral hue. Depth is a scarce signal — when every panel is raised,
none of them is.

```css
--shadow-resting: 0 1px 2px -1px oklch(0.35 0.03 250 / 0.06), 0 1px 3px oklch(0.35 0.03 250 / 0.05);
--shadow-lifted:
  0 1px 2px -1px oklch(0.35 0.03 250 / 0.05), 0 12px 28px -12px oklch(0.3 0.04 250 / 0.16);
```

`<Card elevation="flat" | "resting" | "lifted" />`. `lifted` only where elevation means something:
a popover, a menu, the map.

## Motion

**Feedback only. There is no entrance animation, and adding one is a regression.**

Two reasons, and the second settles it. A field officer opens the owners list dozens of times in a
shift — a 200ms stagger is a flourish the first time and an obstacle the fortieth. And it made the
accessibility audit unreliable: axe samples computed colour at whatever opacity an element is
holding, so mid-animation it measured a badge at 1.33:1 and reported 42 contrast failures that do
not exist at rest.

- Spring curve: `cubic-bezier(0.16, 1, 0.3, 1)` — fast departure, long settle, **no overshoot**
- Durations: `120ms` fast, `220ms` base
- Only `transform` and `opacity`. Never `width` / `height`, never `transition-all`
- Press feedback: `active:scale-[0.985]`
- `prefers-reduced-motion` collapses everything to an instant state change
- **Banned:** bounce, elastic, linear easing on UI motion, perpetual loops

No animation library. Every transition here is CSS on the element that owns it.

## Layout

- Shell, desktop: two floating panels on the page — a sticky `16rem` sidebar (mark, profile card
  with the greeting and account menu, navigation, Appearance) and the content panel beside it.
- Shell, phone: a top bar with the account chip (its menu holds the theme control, Account, the
  destinations the bottom bar cannot hold, and Sign out), the page, and a five-slot bottom bar
  whose current item is a filled pill.
- Reading width: `max-w-[65ch]` on all prose
- Radius by role: controls `10–12px`, cards `16px` (`rounded-2xl`), shell panels `20px`. Larger
  corners read as a toy in a records system; square corners read as unfinished.
- Full-height sections: `min-h-[100dvh]`, never `h-screen`
- Mobile collapses to one column with `px-4`

**Record lists are one container with `divide-y` rows — never one card per record.** A register is
a single list; boxing every row says the opposite and makes the eye step over six borders to read
a column of names. Applies to owners, pets, scans, audit entries, queue items.

**The dashboard is two arrangements of one set of facts.** A desktop leads with the title and its
two actions, then the identification card, the registry overview and the scan status side by side,
then recent scans beside quick actions. A phone leads with the greeting and a full-width Scan a tag,
then the figures as tiles (Awaiting check turns amber with "Needs review" only when non-zero) and a
week's scans as a line. Each arrangement hides at the other's breakpoint, so one `h1` is on screen.

## Component inventory

Custom only. No shadcn, no component library.

- `ui/primitives.tsx` — `Card`, `PageHeader`, `SectionLabel`, `Badge`, `ButtonLink`, `Field`,
  and the status badges (`RegistrationBadge`, `VaccinationBadge`, `TagBadge`)
- `ui/states.tsx` — `EmptyState`, `NoResultsState`, `PermissionDeniedState`, `ErrorState`,
  `OfflineState`. Every list and detail screen must handle all of them; a blank screen is never an
  acceptable answer to "there is nothing here".
- `ui/icons.tsx` — hand-drawn glyphs, 24×24, stroke 1.5, `currentColor`, `aria-hidden`
- `ui/drop-placement.ts` — `useDropPlacement`, `useActiveOptionInView`. Every panel that opens
  under a field measures the screen through these; see the rule above
- `shell/paw-mark.tsx` — the mark on its own, shared by the shell's `Brand` and the sign-in page,
  so the drawing cannot drift between them
- `shell/back-to-top.tsx` — appears after about a screen of scrolling, clears the bottom bar and
  the home-indicator inset, and honours `prefers-reduced-motion`
- `ui/copy-button.tsx` — for values read off hardware and typed elsewhere; says "Copied" only
  after the write resolved

**Micro-label treatment** (`SectionLabel`, `Field` labels, strip labels) is one voice:
`text-[0.6875rem] font-semibold tracking-[0.12em] uppercase text-text-subtle`.

## The field app

`apps/mobile` is the same system on a phone, and it has to look like it. It is used by the same
staff, on the same records, sometimes minutes apart from the web app — so the two disagreeing about
their own brand colour is not a detail nobody notices, it is the first thing anybody notices.

### One palette, converted rather than re-picked

`apps/mobile/src/palette.ts` holds the exact sRGB rendering of every token in `globals.css`, in
both schemes. React Native's StyleSheet cannot read OKLCH and cannot consume Tailwind variables,
so the values are duplicated — but they are _derived_, not chosen again. If they drift far enough
to matter the fix is a token package that generates both, not a runtime shim.

It was previously stock Tailwind slate and teal: close enough to look deliberate in a screenshot,
and wrong in the two ways that count. `surfaceRaised` was `#ffffff`, which the "nothing is pure"
rule above forbids for the web and had never been applied here; and the accent was a different
teal entirely.

### Dark mode is not optional on the phone

There was no dark palette at all. Field personnel work at doorsteps in daylight and in a clinic
back office at night, and a phone honouring the system setting everywhere except the app the
office issued reads as unfinished.

The dark values are the web's dark theme, **not a mechanical inversion**. An inversion gets the
greys right and every accent wrong: `#027369` on `#161c26` is 1.6:1 — a shape, not text. Resolve
it through `useTheme()`; a `StyleSheet.create` at module scope bakes in whichever palette was
imported and silently ignores the setting, which is exactly what it used to do.

`useColorScheme` returns null before the setting is known. Light is the answer then — this is used
outdoors in Cagayan de Oro daylight, where a dark screen is the harder one to read.

### What the two platforms share, precisely

- **The micro-label voice.** 11px, semibold, 1.3 letter-spacing, uppercase, `textSubtle`. The
  single most recognisable thing about either screen, and so the one treatment that must match
  exactly.
- **The radius scale.** 4 / 6 / 10 / 14, with 10 the working default and 16 for a card — the
  web's `rounded-2xl`.
- **The shell.** The header is a surface-coloured bar carrying the mark, the wordmark and an
  account pill, and the bottom bar holds the same five destinations in the same order, the current
  one in a filled chip. The phone app used to have a solid blue header and four tabs of its own,
  which is the version of "matching the web" that matches the colours and nothing else.
- **The two register badges.** Same wording, same tones, and the same filled-dot-versus-hollow-ring
  distinction — which exists so the two badges sitting side by side in one colour are still
  distinguishable to somebody who cannot tell green from amber.
- **Press feedback as a scale**, not an opacity fade. A control that dims under the thumb reads as
  disabled, which on a phone in daylight is the one thing it must not.

### What they deliberately do NOT share

**What is behind the account pill.** The web app's menu holds sign-out and staff management; the
phone's holds the server address, appearance and sign-in. Same corner, same gesture, different
contents, because the two devices are configured for different things.

**The Map tab's renderer.** The console draws MapLibre directly; the phone draws the same MapLibre
style inside a WebView, because the native alternatives need either an API key this project may not
create or a development build nobody has. It looks identical and is built differently, which is the
right way round — the reverse, a native map with Google's tiles, would have looked wrong while
being technically neater.

**The minimum touch target.** The web's 44px is WCAG's rule. Android's is 48dp, and Android is the
only real deployment target — Web NFC and the NFC dev build both require it. Copying one
platform's minimum to the other because the numbers look tidy is how a control ends up 4dp too
small for the thumb of somebody holding a dog with their other hand.
`tests/theme.test.ts` asserts they are never the same number.

### The floor is enforced, not asserted

`apps/mobile/tests/palette.test.ts` is the phone's `check:contrast`: it computes WCAG contrast for
every text-on-surface pair in both schemes, holds control boundaries to 3:1, refuses any pure
black or white, and fails if the two palettes share a single value — which is what a "dark theme"
that is really the light one behind a flag looks like. All four assertions are mutation-checked.

## Project-specific bans

- **No emojis.** Seven were replaced with `ui/icons.tsx`; they rendered differently on every
  platform, sat at a different baseline in every browser, and could not take the text colour.
- No `h-screen` — geolocation, camera, NFC and service workers all already depend on getting the
  viewport right on iOS
- No generic data. Fixtures are invented households on **real Cagayan de Oro streets** (Corrales
  Avenue, Velez Street, Hayes Street) in **real barangays** (Carmen, Lapasan, Macasandig,
  Kauswagan). Never "Acme", never "John Doe".
- No card inside a card

## Brand voice

Direct, plain, slightly formal — a public-sector record, not a product. Say what happened and what
to do about it.

- "Archived. The record is retained and still referenced by its history." — not "Success!"
- "This household still has 1 registered animal. Archive or reassign it first."
- "Step outside, wait a moment, and try again." — the reader is at a doorstep, not a debugger
- Button labels are specific verbs: "Record a vaccination", "Link tag" — never "Submit"
- **Banned:** elevate, seamless, unleash, next-gen, revolutionary

## Accessibility floor

Not aspirational — enforced by two automated checks and a browser audit.

- WCAG 2.1 AA (4.5:1) on all text; 3:1 on control boundaries
- `pnpm check:contrast` computes every declared token pair from the stylesheet, in both themes,
  and flags out-of-gamut tokens. Self-tested against the WCAG `#767676` reference.
- 22 rendered states audited with axe on desktop and Pixel 7, including four reachable only by
  interacting
- Focus-visible ring on every interactive element, drawn in the accent so it reads on any surface
- 44px minimum touch targets
- Status is never carried by colour alone

## Constraint that outranks aesthetics

**387 end-to-end tests assert on accessible names, roles and testids.** A visual change must not
alter them. Restyle freely; renaming a button or dropping a `data-testid` is a breaking change.

## Verification

Three checks, plus one audit that has to be run by hand.

- `pnpm check:contrast` — every declared token pair, both themes, ~1s. Flags out-of-gamut tokens
  and refuses to score them. `--fit` prints reachable replacements.
- `pnpm test:e2e` — 22 rendered states audited with axe on desktop and Pixel 7, plus a test that
  the CSP does not refuse the application's own scripts.
- `e2e/routes.spec.ts` — every route, on both device projects: it answers 200, logs no error,
  fails no same-origin request, and does not scroll sideways. This is the manual sweep turned into
  a test, after that sweep found the one defect the suite could not — `/offline` was statically
  prerendered, so its build-time HTML had no nonce for the per-request CSP to match and **every
  script on it was refused**. The markup still read correctly, which is why nothing failed.

  It judges by origin and status, not by the console line. Chromium logs "Failed to load resource"
  with no URL, so a tile the map host does not have at some zoom is indistinguishable there from a
  broken asset of our own — and failing the build on someone else's missing tile is how a sweep
  becomes something people re-run instead of read.

**Any new statically prerendered page has this problem.** If you add one, either make it dynamic or
exclude it from the proxy matcher.

## Last updated

2026-09-12 — Built the server address into the app instead of asking for it. The sign-in screen
had a field for it, which was solving the problem in the wrong place: Metro already tells the app
which machine served the bundle, so the address is derived from that and the screen merely states
which server it will use. Settings keeps the override, with a reset to the built-in value, because
a laptop's address changes. The unconditional escape past the login went at the same time — the
fixture-data path is now offered only after the server itself answers 501.

2026-09-12 — Gave the field app the console's sign-in page. The form existed, buried in Settings
three taps from the screen the app opens on, so a phone started signed out, said so in the corner
and gave no indication of where to fix it. It is now the first screen, with the same lock-up,
sentence and footnote the browser's page carries, plus the server address a phone needs and a
browser does not. The fixture-data path is offered only when the server itself
answers 501 — it has no accounts — because an unconditional `Continue without signing in` gave
pilot staff an app in which every read comes back 401. Fields gained Android
autofill hints, which they never had — without them a password manager has nothing to match on, and
a shared office phone gets a memorable password instead.

2026-09-12 — Closed the last of the console's surface. Register rows open records — a chevron that
promised a record and did nothing was worse than no chevron — and the two records link to each
other through a back stack that returns to the record underneath rather than to the list. The
account pill now opens the console's account menu with its capability gates intact, including the
four entries that are console work and say so. Home's quick actions are the console's own list.
Pressable rows announce as buttons, which they did not: the chevron spoke to everybody who could
see it and to nobody who could not.

2026-09-12 — Closed the rest of the gap between the two apps. The field app had no icons at all,
which was the largest remaining difference: the tab bar was five words, register rows had nothing
saying they lead anywhere, and the dashboard tiles were numbers under labels. It now draws the
console's own glyphs from the same path data through `react-native-svg`, including the paw mark in
its blue square — the header had been showing the launcher PNG, which cannot take the app's colour.
Added the page title and one-line description every console page opens with, the sparkline (its
week now travels with the summary), tile glyphs, leading glyphs and a chevron on rows, a quick
actions card with its heading inside the box, an inline register button per register page, and
filter dropdowns with a Search beside them in place of a wrapping row of chips.

2026-09-12 — Drove the field app in a browser and fixed what that found: the bottom tabs did not
close an open overlay, Home had no primary action where the console has its one big button, and the
Owners and Pets tabs had no register button at all. The map was blank for a reason no test could
see — MapLibre 6 is ESM-only and the page was asking for a UMD build that 404s — so it now imports
the module, reports a failed import rather than showing an empty frame, and says plainly that the
browser build has no WebView instead of printing the library's own sentence about platforms.

2026-09-12 — Gave the field app the console's shell and its five destinations. The header lost its
solid blue band for a surface bar with the mark, the wordmark and an account pill that opens
Settings; the tab bar became Home / Scan / Pets / Owners / Map with the current tab in a filled
chip; cards moved to the web's 16px corner; and the register badges were carried over wording,
tone and mark. Capture and Queue are reached from Home and from the connection strip rather than
from tabs of their own — five is the ceiling for a one-handed bottom bar, and neither is a
destination in the same sense. Three read-only endpoints were added for the new tabs, each
mirroring exactly one web page and carrying no field its screen does not render.

2026-09-12 — A second pass driven by screenshots from a real phone, which caught three things no
test here could see: a `<datalist>` that Chrome for Android draws with no affordance at all, so the
tag-from-storage fields are comboboxes now; a map popup rendering white text on MapLibre's white
panel in the dark theme; and a footer that became a third COLUMN on a desktop, because the shell's
root is a row. Added the small things a long register needs — back to the top, a copyable tag ID,
and a footer naming the office and the pilot — and one search box across households, animals and
tags.

2026-09-12 — Sized every dropdown to the screen and gave every sub-page a way up. Added the two
rules above and `ui/drop-placement.ts` behind them. The sign-in page became the same panel the rest
of the application is built from: it was the only screen with no card, no mark and no edge, so the
first thing anybody saw of IdentiPet looked like a different product. The household map now shows
one bubble per barangay below street level — count inside, district name under it — and merges
neighbouring districts as the view widens, which is a visual answer to "how many households in
WHICH barangay" that a screen of overlapping pins could not give. Registration gained an optional
household location with the same three ways in as the capture panel. The device list on a staff
account shows the newest device and collapses the rest, with the number of revoked ones still
reported in the toggle, because a phone that WAS cut off must not become invisible behind a
collapse.

2026-09-12 — Redesigned both platforms in navy and electric blue from the supplied mockups: floating
sidebar and content panels on a desktop, a top bar with an account menu and a pill bottom bar on a
phone, a new dashboard for each, outline icons, and 16px cards. The accent is now split into
`--primary` (text) and `--primary-solid` (fills), because no one blue clears contrast for both on
navy. The field app's palette is the new tokens converted to hex. `check:contrast` passes all 50
pairs in both themes.

2026-09-03 — Added a Light / Dark / System control to both platforms. `System` is one of the three
rather than the absence of the other two: following the operating system is what everybody gets who
never touches the control, and a two-state toggle would remove that permanently on first use. On the
web, `system` REMOVES `data-theme` so the media query keeps deciding — the page follows a laptop that
dims at dusk with no listener anywhere. An inline nonce'd script in <head> stamps the choice before
paint; `color-scheme` is now declared too, which it never was, so scrollbars and native controls stop
rendering light against the dark theme. The dark palette is necessarily written twice — CSS cannot
share a block across a media boundary — and `check:contrast` now fails if the two copies disagree.

2026-09-03 — Added tap-to-scan to the field app. The card leads where the phone can scan and is not
rendered at all where it cannot, matching the web's rule rather than showing a permanent notice
above the control that works. Unpinned `userInterfaceStyle`, which was `"light"` in app.json and
would have overridden the dark palette entirely.

2026-09-03 — Brought the field app onto the web's palette and gave it dark mode. Its colours were
stock Tailwind in one scheme; they are now the exact sRGB rendering of every `globals.css` token in
both, resolved per-render through `useTheme()` so the app follows the system setting. Added the
shared micro-label voice, scale-based press feedback, and `tests/palette.test.ts` as the phone's
contrast gate. On the web, fixed the dashboard strip's `first:pl-0` — it zeroed the padding on the
first grid CHILD, so "Owners" was the only row-leading label out of line once the grid wrapped —
and gave the archive section a hairline so record pages end rather than stop.

2026-09-02 — Reworked the scan screen so the usable path leads: the NFC card is rendered only
where NFC can work, and the code entry takes primary weight where it cannot.

2026-09-02 — Aligned owner detail, the audit log and pet detail to the record-list and
micro-label rules after a visual sweep found them drifting; made `/offline` dynamic so the CSP
stops refusing its scripts; made the axe helper wait for a settled document.

2026-09-02 — Established the design system. Moved the palette to OKLCH with gamut checking, added
an elevation and radius scale, replaced seven emojis with a drawn icon set, converted the owners
and pets registers and the dashboard overview from card grids to ruled rows, removed entrance
animation, and added `pnpm check:contrast`.

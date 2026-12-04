import { View } from "react-native";
import { Text } from "../components/text";
import type { UserRole } from "@identipet/domain";
import {
  Badge,
  Banner,
  EmptyState,
  Field,
  List,
  ListRow,
  PageHeader,
  RegistrationBadge,
  SectionLabel,
  VaccinationBadge,
  useStyles,
} from "../components/ui";
import { fetchOwners, fetchPets } from "../api";
import { useBrowse, useDebounced, useIdentity } from "../use-register";
import { useSession } from "../use-session";
import { rememberRecent } from "../recents";
import { SearchStart } from "../components/search-start";
import { PageFooter, Paged } from "../components/page-footer";
import { SavedCopyBadge, SyncBadge } from "../components/sync-badge";
import { useListView } from "../use-list-view";
import { draftOpenId, ownerDrafts, petDrafts, unshown, useOutboxSnapshot } from "../local-records";
import { ago, mentions, useSavedRecords } from "../use-saved-records";
import { pageWithPhoneRecords, showSavedList } from "../list-source";

/**
 * One box over both registers, as the console's /search is.
 *
 * It exists for the case the two tabs are bad at: knowing a name and not which
 * list it is in. "Aquino" is a household; "Bantay" is an animal; somebody on a
 * doorstep holding a vaccination card knows one of them and should not have to
 * decide which tab to try first.
 *
 * Each kind has its own numbered pages from the server (the shared 20 rows),
 * as the console's /search now does. Offline, matching phone captures and
 * saved copies are searched and paged together.
 */

export function SearchScreen({
  baseUrl,
  role,
  onOpenPet,
  onOpenOwner,
  onGo,
}: {
  baseUrl: string;
  role: UserRole;
  onOpenPet: (id: string) => void;
  onOpenOwner: (id: string) => void;
  /** Quick links on the empty page: a tab, or the due list on the dashboard. */
  onGo?: (destination: "owners" | "pets" | "scan" | "due") => void;
}) {
  const styles = useStyles();
  const ownerView = useListView("search:owners", null);
  const petView = useListView("search:pets", null);
  const query = ownerView.query;
  const setQuery = (next: string) => {
    ownerView.setQuery(next);
    petView.setQuery(next);
  };
  const settled = useDebounced(query);
  const identity = useIdentity(baseUrl, role);

  const term = settled.trim();
  const { scope } = useSession();
  const outbox = useOutboxSnapshot();
  /*
    A search is remembered when one of its results is opened — not on every
    keystroke, which would fill the history with half-typed names.
  */
  const opened = (open: (id: string) => void) => (id: string) => {
    if (term.length >= 2) void rememberRecent(scope, "search", { text: term });
    open(id);
  };

  const owners = useBrowse(
    async () => fetchOwners({ q: term || undefined, page: ownerView.page }, await identity()),
    [identity, term, ownerView.page],
  );
  const pets = useBrowse(
    async () => fetchPets({ q: term || undefined, page: petView.page }, await identity()),
    [identity, term, petView.page],
  );

  const ownerRows = owners.data?.rows ?? [];
  const petRows = pets.data?.rows ?? [];
  const offlineOwners = owners.problem?.kind === "offline";
  const offlinePets = pets.problem?.kind === "offline";
  const savedOwners = useSavedRecords("owner", offlineOwners && term !== "");
  const savedPets = useSavedRecords("pet", offlinePets && term !== "");

  const useSavedOwners = showSavedList(offlineOwners, savedOwners.records.length, ownerRows.length);
  const useSavedPets = showSavedList(offlinePets, savedPets.records.length, petRows.length);

  const allOwnerDrafts = ownerDrafts(outbox?.items ?? []);
  const allPetDrafts = petDrafts(outbox?.items ?? []);
  const waitingDrafts = [
    ...allOwnerDrafts.filter((d) => d.state !== "synced"),
    ...allPetDrafts.filter((d) => d.state !== "synced"),
  ];

  const matchingOwnerDrafts = unshown(
    allOwnerDrafts,
    new Set([
      ...ownerRows.map((o) => o.id),
      ...(useSavedOwners ? savedOwners.records.map((o) => o.id) : []),
    ]),
  ).filter((d) => mentions(term, d.name, d.addressLine, d.barangayName));

  const matchingPetDrafts = unshown(
    allPetDrafts,
    new Set([
      ...petRows.map((p) => p.id),
      ...(useSavedPets ? savedPets.records.map((p) => p.id) : []),
    ]),
  ).filter((d) => mentions(term, d.name, d.breed, d.color, d.distinguishingMarks, d.ownerName));

  const savedOwnerRows = savedOwners.records.filter((o) =>
    mentions(term, o.displayName, o.barangayName),
  );
  const savedPetRows = savedPets.records.filter((p) =>
    mentions(term, p.name, p.breed, p.markings, p.ownerDisplayName),
  );

  const offlineOwnerPage = pageWithPhoneRecords(
    matchingOwnerDrafts,
    savedOwners.access?.allowed === false ? [] : savedOwnerRows,
    ownerView.page,
  );
  const offlinePetPage = pageWithPhoneRecords(
    matchingPetDrafts,
    savedPets.access?.allowed === false ? [] : savedPetRows,
    petView.page,
  );

  const problem = owners.problem ?? pets.problem;

  return (
    <View style={{ gap: 16 }}>
      <PageHeader title="Search">Owners and pets at once, when you know a name.</PageHeader>

      <Field
        label="Search the register"
        value={query}
        onChangeText={setQuery}
        placeholder="A name, an address, a breed"
        autoCapitalize="none"
      />

      {term === "" ? (
        <>
          {waitingDrafts.length > 0 ? (
            <View style={{ gap: 8 }}>
              <SectionLabel>Captured on this phone</SectionLabel>
              <Paged rows={waitingDrafts} list="search:drafts">
                {(page) => (
                  <List>
                    {page.map((draft, index) => (
                      <ListRow
                        key={`${draft.kind}-${draft.localId}`}
                        first={index === 0}
                        icon={draft.kind === "owner" ? "owners" : "pets"}
                        title={draft.name}
                        meta={
                          draft.kind === "owner"
                            ? (draft.barangayName ?? "Saved on this phone, waiting to sync")
                            : [draft.breed, draft.ownerName ? `Owner: ${draft.ownerName}` : null]
                                .filter(Boolean)
                                .join(" · ") || "Saved on this phone, waiting to sync"
                        }
                        badges={
                          <>
                            <SyncBadge state={draft.state} needsAttention={draft.needsAttention} />
                            {draft.editedAt ? (
                              <Badge tone="info" mark="ring">
                                Edited, waiting to sync
                              </Badge>
                            ) : null}
                          </>
                        }
                        onPress={() =>
                          draft.kind === "owner"
                            ? onOpenOwner(draftOpenId(draft))
                            : onOpenPet(draftOpenId(draft))
                        }
                      />
                    ))}
                  </List>
                )}
              </Paged>
            </View>
          ) : null}
          <SearchStart
            scope={scope}
            onSearch={setQuery}
            onGo={onGo}
            onOpenPet={onOpenPet}
            onOpenOwner={onOpenOwner}
          />
        </>
      ) : null}

      {problem && term !== "" ? (
        <Banner
          tone={problem.kind === "offline" ? "warn" : "bad"}
          title={problem.kind === "offline" ? "No connection" : "Refused"}
        >
          <Text style={styles.bodyText}>
            {problem.kind === "offline"
              ? "Offline — searching records saved on this phone."
              : problem.message}
          </Text>
        </Banner>
      ) : null}

      {term === "" ? null : (
        <>
          <View style={{ gap: 8 }}>
            <SectionLabel>Households</SectionLabel>
            {useSavedOwners ? (
              <>
                {offlineOwnerPage.total === 0 ? (
                  <EmptyState title="No saved households match" />
                ) : (
                  <List title="On this phone">
                    {offlineOwnerPage.rows.map((entry, index) =>
                      entry.source === "phone" ? (
                        <ListRow
                          key={entry.row.localId}
                          first={index === 0}
                          icon="owners"
                          title={entry.row.name}
                          meta={
                            entry.row.entityId
                              ? "In the register"
                              : "Saved on this phone, waiting to sync"
                          }
                          badges={
                            <>
                              <SyncBadge
                                state={entry.row.state}
                                needsAttention={entry.row.needsAttention}
                              />
                              {entry.row.editedAt && entry.row.state !== "synced" ? (
                                <Badge tone="info" mark="ring">
                                  Edited, waiting to sync
                                </Badge>
                              ) : null}
                            </>
                          }
                          onPress={() => opened(onOpenOwner)(draftOpenId(entry.row))}
                        />
                      ) : (
                        <ListRow
                          key={entry.row.id}
                          first={index === 0}
                          icon="owners"
                          title={entry.row.displayName}
                          meta={entry.row.barangayName ?? "Barangay not saved"}
                          badges={
                            <>
                              <RegistrationBadge status={entry.row.registrationStatus} />
                              <SavedCopyBadge label={`Saved copy · ${ago(entry.row.cachedAt)}`} />
                            </>
                          }
                          onPress={() => opened(onOpenOwner)(entry.row.id)}
                        />
                      ),
                    )}
                  </List>
                )}
                <PageFooter
                  page={offlineOwnerPage.page}
                  pageCount={offlineOwnerPage.pageCount}
                  total={offlineOwnerPage.total}
                  shown={offlineOwnerPage.rows.length}
                  onPage={ownerView.setPage}
                />
              </>
            ) : (
              <>
                {matchingOwnerDrafts.length > 0 ? (
                  <List title="Captured on this phone">
                    {matchingOwnerDrafts.map((draft, index) => (
                      <ListRow
                        key={draft.localId}
                        first={index === 0}
                        icon="owners"
                        title={draft.name}
                        meta={
                          draft.entityId
                            ? "In the register"
                            : "Saved on this phone, waiting to sync"
                        }
                        badges={
                          <SyncBadge state={draft.state} needsAttention={draft.needsAttention} />
                        }
                        onPress={() => opened(onOpenOwner)(draftOpenId(draft))}
                      />
                    ))}
                  </List>
                ) : null}
                {ownerRows.length === 0 ? (
                  matchingOwnerDrafts.length === 0 ? (
                    <EmptyState title="No households match" />
                  ) : null
                ) : (
                  <List>
                    {ownerRows.map((owner, index) => (
                      <ListRow
                        key={owner.id}
                        first={index === 0}
                        icon="owners"
                        title={owner.name}
                        meta={[
                          owner.address ?? "No address recorded",
                          owner.hasHouseholdLocation ? "Location recorded" : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                        badges={<RegistrationBadge status={owner.registrationStatus} />}
                        onPress={() => opened(onOpenOwner)(owner.id)}
                      />
                    ))}
                  </List>
                )}
                <PageFooter
                  page={owners.data?.page ?? ownerView.page}
                  pageCount={owners.data?.pageCount ?? 1}
                  total={owners.data?.total ?? ownerRows.length}
                  shown={ownerRows.length}
                  onPage={ownerView.setPage}
                />
              </>
            )}
          </View>

          <View style={{ gap: 8 }}>
            <SectionLabel>Pets</SectionLabel>
            {useSavedPets ? (
              <>
                {offlinePetPage.total === 0 ? (
                  <EmptyState title="No saved pets match" />
                ) : (
                  <List title="On this phone">
                    {offlinePetPage.rows.map((entry, index) =>
                      entry.source === "phone" ? (
                        <ListRow
                          key={entry.row.localId}
                          first={index === 0}
                          icon="pets"
                          title={entry.row.name}
                          meta={[
                            entry.row.breed,
                            entry.row.ownerName ? `Owner: ${entry.row.ownerName}` : null,
                          ]
                            .filter(Boolean)
                            .join("\n")}
                          badges={
                            <>
                              <SyncBadge
                                state={entry.row.state}
                                needsAttention={entry.row.needsAttention}
                              />
                              {entry.row.editedAt && entry.row.state !== "synced" ? (
                                <Badge tone="info" mark="ring">
                                  Edited, waiting to sync
                                </Badge>
                              ) : null}
                            </>
                          }
                          onPress={() => opened(onOpenPet)(draftOpenId(entry.row))}
                        />
                      ) : (
                        <ListRow
                          key={entry.row.id}
                          first={index === 0}
                          icon="pets"
                          title={entry.row.name}
                          meta={`${[entry.row.breed, entry.row.age].filter(Boolean).join(" · ")}\nOwner: ${entry.row.ownerDisplayName}`}
                          badges={
                            <>
                              <RegistrationBadge status={entry.row.registrationStatus} />
                              <VaccinationBadge standing={entry.row.vaccination} />
                              <SavedCopyBadge label={`Saved copy · ${ago(entry.row.cachedAt)}`} />
                            </>
                          }
                          onPress={() => opened(onOpenPet)(entry.row.id)}
                        />
                      ),
                    )}
                  </List>
                )}
                <PageFooter
                  page={offlinePetPage.page}
                  pageCount={offlinePetPage.pageCount}
                  total={offlinePetPage.total}
                  shown={offlinePetPage.rows.length}
                  onPage={petView.setPage}
                />
              </>
            ) : (
              <>
                {matchingPetDrafts.length > 0 ? (
                  <List title="Captured on this phone">
                    {matchingPetDrafts.map((draft, index) => (
                      <ListRow
                        key={draft.localId}
                        first={index === 0}
                        icon="pets"
                        title={draft.name}
                        meta={[draft.breed, draft.ownerName ? `Owner: ${draft.ownerName}` : null]
                          .filter(Boolean)
                          .join("\n")}
                        badges={
                          <SyncBadge state={draft.state} needsAttention={draft.needsAttention} />
                        }
                        onPress={() => opened(onOpenPet)(draftOpenId(draft))}
                      />
                    ))}
                  </List>
                ) : null}
                {petRows.length === 0 ? (
                  matchingPetDrafts.length === 0 ? (
                    <EmptyState title="No pets match" />
                  ) : null
                ) : (
                  <List>
                    {petRows.map((pet, index) => (
                      <ListRow
                        key={pet.id}
                        first={index === 0}
                        icon="pets"
                        title={pet.name}
                        meta={`${[pet.breed, pet.age].filter(Boolean).join(" · ")}\nOwner: ${pet.ownerName}`}
                        badges={
                          <>
                            <RegistrationBadge status={pet.registrationStatus} />
                            <VaccinationBadge standing={pet.vaccination} />
                          </>
                        }
                        onPress={() => opened(onOpenPet)(pet.id)}
                      />
                    ))}
                  </List>
                )}
                <PageFooter
                  page={pets.data?.page ?? petView.page}
                  pageCount={pets.data?.pageCount ?? 1}
                  total={pets.data?.total ?? petRows.length}
                  shown={petRows.length}
                  onPage={petView.setPage}
                />
              </>
            )}
          </View>
        </>
      )}
    </View>
  );
}

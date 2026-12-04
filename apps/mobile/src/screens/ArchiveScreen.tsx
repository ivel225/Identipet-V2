import { useState } from "react";
import { View } from "react-native";
import { Text } from "../components/text";
import type { UserRole } from "@identipet/domain";
import {
  Banner,
  Button,
  Card,
  EmptyState,
  Hint,
  List,
  ListRow,
  PageHeader,
  SectionLabel,
  useStyles,
} from "../components/ui";
import { actOnTag, fetchArchive } from "../api";
import { useBrowse, useIdentity } from "../use-register";
import { PageFooter } from "../components/page-footer";
import { useListView } from "../use-list-view";
import { serverPageOf } from "../server-page";

/**
 * The archive: everything put away, with Restore.
 *
 * Nothing in IdentiPet is deleted. Households and animals are archived, tags
 * are removed from storage, and each leaves its row in place with a reason.
 *
 * This screen exists because the field app can now archive a record, and an
 * archived record leaves every list the app can search. Without it, archiving
 * from a phone would be one-way — which is worse than not offering it at all,
 * since the whole argument for archiving over deleting is that a mistake can
 * be undone.
 *
 * A record is restored from its own page, which is where the reason and the
 * rest of its history are: the rows here open it. A removed TAG has no page,
 * so it is restored from this list.
 */
export function ArchiveScreen({
  baseUrl,
  role,
  onOpenPet,
  onOpenOwner,
}: {
  baseUrl: string;
  role: UserRole;
  onOpenPet: (petId: string) => void;
  onOpenOwner: (ownerId: string) => void;
}) {
  const styles = useStyles();
  const identity = useIdentity(baseUrl, role);
  /*
    Each section has its own numbered pages, kept across Back from a record.
    The server sends one page of each section, 20 rows, with the section's
    totals; an older server sends them whole and the phone cuts the pages.
    Every hook runs before the early returns below.
  */
  const ownersView = useListView("archive:owners", "");
  const petsView = useListView("archive:pets", "");
  const tagsView = useListView("archive:tags", "");
  const archive = useBrowse(
    async () =>
      fetchArchive(await identity(), {
        ownersPage: ownersView.page,
        petsPage: petsView.page,
        tagsPage: tagsView.page,
      }),
    [identity, ownersView.page, petsView.page, tagsView.page],
  );
  const [restoring, setRestoring] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const ownerPage = {
    ...serverPageOf(archive.data?.owners ?? [], archive.data?.pagination?.owners, ownersView.page),
    setPage: ownersView.setPage,
  };
  const petPage = {
    ...serverPageOf(archive.data?.pets ?? [], archive.data?.pagination?.pets, petsView.page),
    setPage: petsView.setPage,
  };
  const tagPage = {
    ...serverPageOf(archive.data?.tags ?? [], archive.data?.pagination?.tags, tagsView.page),
    setPage: tagsView.setPage,
  };

  async function restoreTag(tagId: string) {
    if (restoring) return;
    setRestoring(tagId);
    setNote(null);
    try {
      const result = await actOnTag(tagId, "restore", {}, await identity());
      setNote({ ok: result.kind === "done", text: result.message });
      if (result.kind === "done") archive.reload();
    } finally {
      setRestoring(null);
    }
  }

  if (archive.problem && !archive.data) {
    return (
      <Banner
        tone={archive.problem.kind === "offline" ? "warn" : "bad"}
        title={archive.problem.kind === "offline" ? "No connection" : "Not available to you"}
      >
        <Text style={styles.bodyText}>
          {archive.problem.kind === "offline"
            ? "The archive lives on the server. It will load when there is a signal."
            : archive.problem.message}
        </Text>
      </Banner>
    );
  }

  if (!archive.data) return <EmptyState title="Loading the archive…" />;

  const { owners, pets, tags, mayRestoreRecords, mayRestoreTags } = archive.data;
  const nothing = ownerPage.total === 0 && petPage.total === 0 && tagPage.total === 0;

  return (
    <View style={{ gap: 16 }}>
      <PageHeader title="Archive">
        Households, animals and tags that were archived or removed. Nothing here is deleted.
      </PageHeader>

      {note ? (
        <Banner tone={note.ok ? "ok" : "bad"} title={note.ok ? "Restored" : "Not restored"}>
          <Text style={styles.bodyText}>{note.text}</Text>
        </Banner>
      ) : null}

      {nothing ? (
        <EmptyState title="Nothing is archived">
          Records put away appear here, and can be brought back.
        </EmptyState>
      ) : null}

      {mayRestoreRecords && owners.length > 0 ? (
        <View style={{ gap: 8 }}>
          <SectionLabel>Archived households</SectionLabel>
          <List>
            {ownerPage.rows.map((owner, index) => (
              <ListRow
                key={owner.id}
                first={index === 0}
                icon="owners"
                title={owner.title}
                meta={[owner.meta, owner.archiveReason].filter(Boolean).join(" · ")}
                onPress={() => onOpenOwner(owner.id)}
              />
            ))}
          </List>
          <PageFooter
            page={ownerPage.page}
            pageCount={ownerPage.pageCount}
            total={ownerPage.total}
            shown={ownerPage.rows.length}
            onPage={ownerPage.setPage}
          />
          <Hint>Open a household to restore it.</Hint>
        </View>
      ) : null}

      {mayRestoreRecords && pets.length > 0 ? (
        <View style={{ gap: 8 }}>
          <SectionLabel>Archived animals</SectionLabel>
          <List>
            {petPage.rows.map((pet, index) => (
              <ListRow
                key={pet.id}
                first={index === 0}
                icon="pets"
                title={pet.title}
                meta={[pet.meta, pet.archiveReason].filter(Boolean).join(" · ")}
                onPress={() => onOpenPet(pet.id)}
              />
            ))}
          </List>
          <PageFooter
            page={petPage.page}
            pageCount={petPage.pageCount}
            total={petPage.total}
            shown={petPage.rows.length}
            onPage={petPage.setPage}
          />
          <Hint>
            Open an animal to restore it. An animal whose household is archived needs the household
            back first.
          </Hint>
        </View>
      ) : null}

      {mayRestoreTags && tags.length > 0 ? (
        <View style={{ gap: 8 }}>
          <SectionLabel>Tags removed from storage</SectionLabel>
          <Card>
            <Hint>
              These keep the ID and the code already written on the chip, so a restored tag needs no
              writing. A collar retired from an animal is not here — it is that animal&apos;s
              history.
            </Hint>
            {tagPage.rows.map((tag) => (
              <Button
                key={tag.id}
                label={`Restore ${tag.label}`}
                variant="secondary"
                onPress={() => void restoreTag(tag.id)}
                busy={restoring === tag.id}
                disabled={restoring !== null && restoring !== tag.id}
              />
            ))}
          </Card>
          <PageFooter
            page={tagPage.page}
            pageCount={tagPage.pageCount}
            total={tagPage.total}
            shown={tagPage.rows.length}
            onPage={tagPage.setPage}
          />
        </View>
      ) : null}
    </View>
  );
}

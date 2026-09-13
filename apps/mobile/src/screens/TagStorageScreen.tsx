import { View } from "react-native";
import { Text } from "../components/text";
import type { UserRole } from "@identipet/domain";
import { Banner, EmptyState, Hint, List, ListRow, PageHeader, useStyles } from "../components/ui";
import { fetchStockTags } from "../api";
import { useBrowse, useIdentity } from "../use-register";

/**
 * Blank tags the office has written and numbered, waiting for an animal.
 *
 * The field app could already ISSUE a tag — tap a blank one on the Scan tab
 * and it offers to link it — but had no way to see what stock exists. Somebody
 * carrying a bag of collars had to know the numbers from memory or from a
 * browser.
 *
 * Read-only here on purpose. Linking a tag starts from the TAG: you tap the
 * physical collar, the app reads its code, and the animal is chosen for the
 * one in your hand. Starting from a list and then hunting for the matching
 * collar is how the wrong tag gets written, and a written tag cannot be
 * un-written — it can only be deactivated and replaced.
 */
export function TagStorageScreen({ baseUrl, role }: { baseUrl: string; role: UserRole }) {
  const styles = useStyles();
  const identity = useIdentity(baseUrl, role);
  const tags = useBrowse(async () => fetchStockTags(await identity()), [identity]);

  const rows = tags.data?.rows ?? [];

  return (
    <View style={{ gap: 12 }}>
      <PageHeader title="Tag Storage">Blank collar tags, numbered and not yet linked.</PageHeader>

      {tags.problem ? (
        <Banner
          tone={tags.problem.kind === "offline" ? "warn" : "bad"}
          title={tags.problem.kind === "offline" ? "No connection" : "Not available to you"}
        >
          <Text style={styles.bodyText}>{tags.problem.message}</Text>
        </Banner>
      ) : null}

      {tags.loading ? (
        <EmptyState title="Loading tag storage…" />
      ) : rows.length === 0 ? (
        <EmptyState title="No blank tags in storage">
          Tags are written and numbered in the console, then carried into the field.
        </EmptyState>
      ) : (
        <>
          <List>
            {rows.map((tag, index) => (
              <ListRow
                key={tag.id}
                first={index === 0}
                icon="tags"
                title={tag.label}
                meta={`${tag.status}${tag.issuedAt ? ` · written ${tag.issuedAt.slice(0, 10)}` : ""}`}
              />
            ))}
          </List>
          <Hint>
            {rows.length} blank {rows.length === 1 ? "tag" : "tags"} in storage. To link one, tap it
            on the Scan tab — the app reads its code and asks which animal it belongs to.
          </Hint>
        </>
      )}
    </View>
  );
}

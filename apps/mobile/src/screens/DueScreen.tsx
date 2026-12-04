import { View } from "react-native";
import { Text } from "../components/text";
import type { UserRole } from "@identipet/domain";
import {
  Banner,
  EmptyState,
  Hint,
  List,
  ListRow,
  PageHeader,
  VaccinationBadge,
  useStyles,
} from "../components/ui";
import { Select } from "../components/select";
import { fetchDue } from "../api";
import { useBarangayList } from "../barangay-list";
import { pageMetaIn, serverPageOf } from "../server-page";
import { viewerCan } from "../auth";
import { useBrowse, useIdentity } from "../use-register";
import { useSession } from "../use-session";
import { PageFooter } from "../components/page-footer";
import { useListView } from "../use-list-view";

/**
 * Vaccinations due: the round's work list, on the phone.
 *
 * The same list as the console's /due page, from the same server code, so the
 * two cannot disagree: overdue first, longest overdue at the top, then
 * everything due within 30 days. Narrowed to one barangay, it is the plan for a
 * day of house-to-house vaccination.
 *
 * A row opens the animal's record, which is where the vaccination is added —
 * and adding it takes the animal off this list on the next refresh.
 */
export function DueScreen({
  baseUrl,
  role,
  onOpenPet,
}: {
  baseUrl: string;
  role: UserRole;
  onOpenPet: (petId: string) => void;
}) {
  const styles = useStyles();
  const { session } = useSession();
  const canVaccinate = viewerCan(session, role, "manage_vaccinations");
  const identity = useIdentity(baseUrl, role);
  // The barangay and page survive Back from an animal; a new barangay starts at page 1.
  const { filters: barangay, setFilters: setBarangay, page, setPage } = useListView("due", "");

  // The barangays saved on this phone first, so the filter works with no signal.
  const { data: barangays } = useBarangayList(identity);
  const due = useBrowse(
    async () => fetchDue(barangay || undefined, await identity(), page),
    [identity, barangay, page],
  );

  const rows = due.data?.rows ?? [];
  // The server sends one page of 20 and the counts; an older server sends the lot.
  const paged = serverPageOf(rows, pageMetaIn(due.data), page);

  return (
    <View style={{ gap: 12 }}>
      <PageHeader title="Vaccinations due">
        Overdue first, then those due within 30 days.
      </PageHeader>

      <View style={{ gap: 6 }}>
        <Text style={styles.label}>Barangay</Text>
        <Select
          label="Barangay"
          value={barangay}
          options={[
            { id: "", label: "All barangays" },
            ...(barangays?.rows ?? []).map((b) => ({ id: b.id, label: b.name })),
          ]}
          onChange={setBarangay}
        />
      </View>

      {due.problem ? (
        <Banner
          tone={due.problem.kind === "offline" ? "warn" : "bad"}
          title={due.problem.kind === "offline" ? "No connection" : "Not available"}
        >
          <Text style={styles.bodyText}>
            {due.problem.kind === "offline"
              ? "The due list is worked out on the server. It will load when there is a signal."
              : due.problem.message}
          </Text>
        </Banner>
      ) : null}

      {due.data ? (
        <Text style={styles.bodyText}>
          {due.data.overdue} overdue · {due.data.dueSoon} due soon
        </Text>
      ) : null}

      {due.loading ? (
        <EmptyState title="Loading the due list…" />
      ) : due.data && rows.length === 0 ? (
        <EmptyState title="Nothing is due">
          {barangay
            ? "No animal in this barangay is overdue or due in the next 30 days."
            : "No registered animal is overdue or due in the next 30 days."}
        </EmptyState>
      ) : rows.length > 0 ? (
        <>
          <List>
            {paged.rows.map((row, index) => (
              <ListRow
                key={row.petId}
                first={index === 0}
                icon="pets"
                title={row.petName}
                meta={[
                  [row.ownerName, row.barangayName].filter(Boolean).join(" · "),
                  row.vaccines.map((v) => `${v.vaccineName} due ${v.nextDueDate}`).join(" · "),
                ].join("\n")}
                badges={<VaccinationBadge standing={row.standing} />}
                onPress={() => onOpenPet(row.petId)}
              />
            ))}
          </List>
          <PageFooter
            page={paged.page}
            pageCount={paged.pageCount}
            total={paged.total}
            shown={paged.rows.length}
            onPage={setPage}
          />
          <Hint>
            {canVaccinate
              ? "Open an animal to record its vaccination. It leaves this list once recorded."
              : "Open an animal to inspect its vaccination schedule and record details."}
          </Hint>
        </>
      ) : null}
    </View>
  );
}

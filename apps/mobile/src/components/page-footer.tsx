import type { ReactNode } from "react";
import { View } from "react-native";
import { Text } from "./text";
import { Pager } from "./list-filters";
import { useStyles } from "./ui";
import { serverPageRange } from "../list-source";
import { useLocalPage } from "../use-list-view";

/**
 * The foot of every paged list: "Showing 21–40 of 183" and the numbered pager
 * (‹ 1 2 3 … 9 ›). One component so every list says it the same way.
 *
 * `shown` is the number of rows on this page. The range line appears whenever
 * the list has more than one page, or always with `always` (the registers).
 * `note` adds a word after the range, such as what is waiting on this phone.
 */
export function PageFooter({
  page,
  pageCount,
  total,
  shown,
  onPage,
  always = false,
  note,
}: {
  page: number;
  pageCount: number;
  total: number;
  shown: number;
  onPage: (page: number) => void;
  always?: boolean;
  note?: string | null;
}) {
  const styles = useStyles();
  const range =
    total > 0 && (always || pageCount > 1) ? serverPageRange(page, pageCount, shown, total) : null;
  const line = [range, note].filter(Boolean).join(" · ");
  if (!line && pageCount <= 1) return null;
  return (
    <View style={{ gap: 8 }}>
      {line ? (
        <Text style={styles.hint} accessibilityLiveRegion="polite">
          {line}
        </Text>
      ) : null}
      <Pager page={page} pageCount={pageCount} onPage={onPage} />
    </View>
  );
}

/**
 * Rows the phone already holds, 20 to a page, with the footer under them.
 *
 * For lists inside a screen that returns early (a record's vaccinations, its
 * tags, a household's animals, the Queue): the page lives in this component,
 * so the screen's own hooks stay in the same order. `list` keeps the page
 * across Back; `resetKey` starts again at page 1 when the rows' filter changes.
 */
export function Paged<T>({
  rows,
  resetKey,
  list,
  children,
}: {
  rows: readonly T[];
  resetKey?: string;
  list?: string;
  children: (rows: T[]) => ReactNode;
}) {
  const paged = useLocalPage(rows, resetKey, list);
  return (
    <>
      {children(paged.rows)}
      <PageFooter
        page={paged.page}
        pageCount={paged.pageCount}
        total={paged.total}
        shown={paged.rows.length}
        onPage={paged.setPage}
      />
    </>
  );
}

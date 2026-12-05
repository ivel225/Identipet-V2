import { permanentRedirect } from "next/navigation";
import {
  SYNC_LOG_PAGE_PARAM,
  SYNC_LOG_PAGE_SIZE_PARAM,
  SYNC_LOG_PARAMS,
} from "@/components/reports/mobile-sync-logs-section";

/*
  Mobile sync logs moved to Reports → System performance. Old bookmarks land
  there with their filters and page, renamed to that page's sync-log
  parameters. The new page checks permissions itself.
*/
const RENAMED: Record<string, string> = {
  ...SYNC_LOG_PARAMS,
  page: SYNC_LOG_PAGE_PARAM,
  pageSize: SYNC_LOG_PAGE_SIZE_PARAM,
};

export default async function MobileSyncLogsMoved({ searchParams }: PageProps<"/audit/sync-logs">) {
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const [key, name] of Object.entries(RENAMED)) {
    const value = params[key];
    if (typeof value === "string" && value !== "") query.set(name, value);
  }
  permanentRedirect(
    query.size ? `/reports/system-performance?${query.toString()}` : "/reports/system-performance",
  );
}

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
  The Reports filters apply on pick. Between a pick and the server's answer
  the download links still carry the previous scope, so they must be held —
  a click there would download the whole city instead of the barangay just
  picked (found in review).

  `useTransition` is controlled here so "the navigation is still in flight"
  can be held open; Next's real router keeps it pending until the new page
  has rendered.
*/
const replace = vi.fn();
let navigating = false;

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  usePathname: () => "/reports",
}));
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useTransition: () => [navigating, (fn: () => void) => fn()] as const,
  };
});

const { ReportFilters } = await import("@/components/reports/report-filters");

const CARMEN = "b1000000-0000-4000-8000-000000000001";
const GUSA = "b1000000-0000-4000-8000-000000000002";
const everything = { barangay: "", year: "", month: "" };

function view(initial = everything) {
  return (
    <ReportFilters
      barangays={[
        { id: CARMEN, name: "Barangay Carmen" },
        { id: GUSA, name: "Barangay Gusa" },
      ]}
      years={[2026, 2025]}
      initial={initial}
      keep={{ days: "7" }}
      scope={<p data-testid="report-scope">scope</p>}
    >
      <button type="button">Download CSV</button>
    </ReportFilters>
  );
}

const downloads = () => screen.getByTestId("report-downloads");

describe("report filters", () => {
  beforeEach(() => {
    replace.mockReset();
    navigating = false;
  });

  it("applies a pick at once, keeping the other parameters on the page", () => {
    render(view());
    fireEvent.change(screen.getByLabelText("Barangay"), { target: { value: CARMEN } });
    expect(replace).toHaveBeenCalledWith(`/reports?days=7&barangay=${CARMEN}`, { scroll: false });
  });

  it("holds the downloads until the page answers for the new pick", () => {
    navigating = true;
    const { rerender } = render(view());
    fireEvent.change(screen.getByLabelText("Barangay"), { target: { value: CARMEN } });

    expect(downloads()).toHaveAttribute("data-stale", "true");
    expect(downloads()).toHaveAttribute("inert");
    expect(screen.queryByTestId("report-scope")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Updating the downloads");

    // The server has rendered the page for Carmen.
    navigating = false;
    rerender(view({ ...everything, barangay: CARMEN }));
    expect(downloads()).toHaveAttribute("data-stale", "false");
    expect(downloads()).not.toHaveAttribute("inert");
    expect(screen.getByLabelText("Barangay")).toHaveValue(CARMEN);
  });

  it("keeps every quick pick in the address it asks for", () => {
    navigating = true;
    render(view());
    fireEvent.change(screen.getByLabelText("Barangay"), { target: { value: GUSA } });
    fireEvent.change(screen.getByLabelText("Year"), { target: { value: "2026" } });
    fireEvent.change(screen.getByLabelText("Month"), { target: { value: "3" } });
    expect(replace).toHaveBeenLastCalledWith(`/reports?days=7&barangay=${GUSA}&year=2026&month=3`, {
      scroll: false,
    });
  });

  it("follows the address when it changes from elsewhere, such as Back", () => {
    const { rerender } = render(view({ barangay: CARMEN, year: "2026", month: "3" }));
    rerender(view(everything));
    expect(screen.getByLabelText("Barangay")).toHaveValue("");
    expect(screen.getByLabelText("Month")).toBeDisabled();
    expect(downloads()).toHaveAttribute("data-stale", "false");
  });

  it("offers a month only with a year, and clearing the year clears it", () => {
    render(view({ barangay: "", year: "2026", month: "3" }));
    fireEvent.change(screen.getByLabelText("Year"), { target: { value: "" } });
    expect(replace).toHaveBeenLastCalledWith("/reports?days=7", { scroll: false });
  });
});

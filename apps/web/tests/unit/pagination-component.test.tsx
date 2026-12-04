import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Pagination } from "@/components/ui/pagination";

vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props} />
  ),
}));

describe("web numbered pagination", () => {
  it("shows the range, accessible page links, and carries filters in the URL", () => {
    render(
      <Pagination
        page={{
          rows: Array.from({ length: 20 }, (_, index) => index),
          total: 183,
          page: 2,
          pageSize: 20,
          pageCount: 10,
        }}
        base="/owners"
        params={{ q: "Carmela", status: "verified", pageSize: "20" }}
        noun={{ one: "owner", many: "owners" }}
      />,
    );

    const nav = screen.getByRole("navigation", { name: "owners pages" });
    expect(within(nav).getByText("Showing 21–40 of 183 owners")).toBeInTheDocument();
    expect(within(nav).getByLabelText("Page 2, current page")).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(nav).getByRole("link", { name: "Page 3" })).toHaveAttribute(
      "href",
      "/owners?q=Carmela&status=verified&pageSize=20&page=3",
    );
    expect(within(nav).getByRole("link", { name: "Previous page" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Next page" })).toBeInTheDocument();
  });
});

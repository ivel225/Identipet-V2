import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { RegistrationBadge, TagBadge, VaccinationBadge } from "@/components/ui/primitives";

/**
 * Three status axes that must not read as one.
 *
 * A pet carries three independent statuses, and they are drawn as identical
 * pills from the same palette. A record can show "Verified" beside "Up to
 * date" — two green badges — or "Pending" beside "Due soon", two amber ones,
 * or "Verified" for the record beside "Active" for its collar tag. Same shape,
 * same colour, entirely different subjects, and the shared palette actively
 * hurts: it implies the two are the same kind of thing.
 *
 * Two signals separate them, and this file holds both to their contract:
 *
 *   1. A visual MARK. A filled dot means a decided state of the record
 *      (registration, tag). A ring means a standing that lapses with time,
 *      which is what a vaccination schedule does.
 *   2. A visually hidden AXIS NAME, so the distinction survives being read
 *      aloud, where position and mark are unavailable.
 *
 * The third rule is the one that bit: the axis name sits OUTSIDE the badge.
 * Putting it inside changed the badge's own text content and broke four
 * end-to-end tests that locate these with `getByText("Active", { exact: true
 * })`. The badge's text must stay exactly the label.
 */

describe("the badge's own text stays the label", () => {
  /*
    Guards the E2E locators. `getByText(label, { exact: true })` matches on
    text content, so anything added inside the badge — however well-intentioned
    and however invisible — breaks it.
  */
  const cases = [
    ["registration", <RegistrationBadge key="r" status="verified" />, "Verified"],
    ["vaccination", <VaccinationBadge key="v" standing="due_soon" />, "Due soon"],
    ["tag", <TagBadge key="t" status="active" />, "Active"],
  ] as const;

  for (const [axis, element, label] of cases) {
    it(`${axis}: the badge element contains exactly "${label}"`, () => {
      const { container } = render(element);
      const badge = container.querySelector("span[class*='rounded-full'][class*='border']");
      expect(badge?.textContent).toBe(label);
    });
  }
});

describe("each axis names itself for a screen reader", () => {
  it("registration", () => {
    render(<RegistrationBadge status="verified" />);
    expect(screen.getByText("Registration:")).toBeInTheDocument();
  });

  it("vaccination", () => {
    render(<VaccinationBadge standing="due_soon" />);
    expect(screen.getByText("Vaccination:")).toBeInTheDocument();
  });

  it("tag", () => {
    render(<TagBadge status="active" />);
    expect(screen.getByText("Tag:")).toBeInTheDocument();
  });

  it("reads in the right order, so the axis precedes its value", () => {
    /*
      "Verified Registration" would be worse than saying nothing. The hidden
      text has to come first for the sentence to make sense when spoken.
    */
    const { container } = render(<VaccinationBadge standing="overdue" />);
    expect(container.textContent).toBe("Vaccination: Overdue");
  });

  it("keeps the axis name out of sight", () => {
    // If this ever renders visibly, every list row grows three redundant
    // words and the design reads as a debug view.
    const { container } = render(<RegistrationBadge status="draft" />);
    expect(container.querySelector(".sr-only")).not.toBeNull();
  });
});

describe("the marks distinguish a decided state from a lapsing one", () => {
  function markOf(container: HTMLElement) {
    // The mark is the badge's first child and is aria-hidden.
    return container.querySelector("[aria-hidden='true']");
  }

  it("registration uses a filled dot", () => {
    const { container } = render(<RegistrationBadge status="verified" />);
    expect(markOf(container)?.className).toContain("bg-success");
  });

  it("tag uses a filled dot, because a tag status is decided too", () => {
    const { container } = render(<TagBadge status="active" />);
    expect(markOf(container)?.className).toContain("bg-success");
  });

  it("vaccination uses a ring, because a schedule lapses", () => {
    const { container } = render(<VaccinationBadge standing="current" />);
    const cls = markOf(container)?.className ?? "";
    expect(cls).toContain("border-success");
    expect(cls, "a ring must not also be filled, or it is just a dot").not.toContain("bg-success");
  });

  it("the same tone still separates the axes", () => {
    /*
      The case the whole change exists for: "Verified" and "Up to date" are
      both success-toned, so tone cannot be what tells them apart.
    */
    const reg = render(<RegistrationBadge status="verified" />);
    const vac = render(<VaccinationBadge standing="current" />);

    expect(markOf(reg.container)?.className).not.toBe(markOf(vac.container)?.className);
  });
});

describe("the raw status stays available to tests", () => {
  /*
    The data attributes are the stable contract — a test asserting on a
    rendered label breaks whenever the wording is improved, which discourages
    improving the wording.
  */
  it("registration exposes its status", () => {
    const { container } = render(<RegistrationBadge status="pending" />);
    expect(container.querySelector("[data-registration-status='pending']")).not.toBeNull();
  });

  it("vaccination exposes its standing", () => {
    const { container } = render(<VaccinationBadge standing="overdue" />);
    expect(container.querySelector("[data-vaccination-standing='overdue']")).not.toBeNull();
  });

  it("tag exposes its status", () => {
    const { container } = render(<TagBadge status="revoked" />);
    expect(container.querySelector("[data-tag-status='revoked']")).not.toBeNull();
  });
});

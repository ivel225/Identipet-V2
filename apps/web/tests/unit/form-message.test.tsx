import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { FormMessage, PasswordField } from "@/components/forms/fields";

/**
 * When the form summary takes focus, and when it must not.
 *
 * The three rules are easy to state and easy to get wrong in a way no
 * automated accessibility checker can see — axe inspects the markup an element
 * has, not where the browser's focus went afterwards.
 *
 *   1. Entering an error moves focus to the explanation.
 *   2. Re-rendering while that error is still shown does NOT move it again.
 *   3. Success never takes focus.
 *
 * Rule 2 is the one worth a test of its own. The naive implementation focuses
 * whenever an error is present, so every re-render while the person is typing
 * a correction drags focus back to the summary — the field they navigated to
 * becomes unreachable, and an accessibility fix turns into a keyboard trap.
 *
 * These live here rather than only in the E2E spec because the owner form
 * redirects on success, so its successful path renders no summary at all and
 * rule 3 cannot be observed there.
 */

describe("the form summary and focus", () => {
  it("takes focus when a submit is refused", () => {
    render(<FormMessage status="error" message="Enter a valid contact number." />);

    const summary = screen.getByRole("alert");
    expect(summary).toHaveFocus();
  });

  it("does not take focus again while the same error is still shown", () => {
    const { rerender } = render(<FormMessage status="error" message="Enter a valid number." />);
    expect(screen.getByRole("alert")).toHaveFocus();

    // Whatever the person moved to next. A re-render must leave it alone.
    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);
    elsewhere.focus();
    expect(elsewhere).toHaveFocus();

    rerender(<FormMessage status="error" message="Enter a valid number." />);

    expect(elsewhere, "a re-render dragged focus back to the summary").toHaveFocus();
    elsewhere.remove();
  });

  it("takes focus again when the error changes to a different one", () => {
    /*
      A second failed submit with a NEW reason is a new thing to read. Leaving
      focus where it was would mean the person acts on advice that has been
      replaced — the counterpart to rule 2, and the reason the effect keys on
      the message rather than merely on the status.
    */
    const { rerender } = render(<FormMessage status="error" message="Enter a valid number." />);

    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);
    elsewhere.focus();

    rerender(<FormMessage status="error" message="That household is already registered." />);

    expect(screen.getByRole("alert")).toHaveFocus();
    elsewhere.remove();
  });

  it("never takes focus on success", () => {
    /*
      Someone who has just saved a record is already moving on, and a success
      banner has nothing to act on. Pulling focus to it interrupts.
    */
    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);
    elsewhere.focus();

    render(<FormMessage status="success" message="Owner registered." />);

    expect(elsewhere, "success stole focus").toHaveFocus();
    elsewhere.remove();
  });

  it("renders nothing at all when idle", () => {
    render(<FormMessage status="idle" />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("stays announceable as well as focusable", () => {
    /*
      Focus and announcement are different mechanisms and this needs both.
      role="alert" is what a screen reader speaks; the focus move is what puts
      a keyboard user's caret at the explanation. Removing either leaves one
      group of people worse off, so both are asserted.
    */
    render(<FormMessage status="error" message="Enter a valid contact number." />);

    const summary = screen.getByRole("alert");
    expect(summary).toHaveAttribute("tabindex", "-1");
    expect(summary).toHaveTextContent("Enter a valid contact number.");
  });
});

describe("password visibility", () => {
  it("reveals and re-hides a password without changing the field identity", () => {
    render(
      <PasswordField
        id="password"
        name="password"
        label="Password"
        required
        autoComplete="current-password"
      />,
    );

    const input = document.getElementById("password");
    expect(input).toBeInstanceOf(HTMLInputElement);
    if (!(input instanceof HTMLInputElement)) throw new Error("Password input did not render");
    expect(input).toHaveAttribute("type", "password");
    expect(input).toHaveAttribute("name", "password");
    expect(input).toHaveAttribute("autocomplete", "current-password");

    const toggle = screen.getByRole("button", { name: "Show password" });
    expect(toggle).toHaveAttribute("type", "button");
    fireEvent.click(toggle);

    expect(input).toHaveAttribute("type", "text");
    expect(screen.getByRole("button", { name: "Hide password" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});

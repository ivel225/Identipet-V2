import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

/**
 * Proves the unit-test harness itself is wired up: jsdom environment,
 * React rendering via Testing Library, and the jest-dom matchers loaded
 * in vitest.setup.ts. If this fails, no other unit test can be trusted.
 */
function Probe() {
  return <h1>harness online</h1>;
}

describe("unit test harness", () => {
  it("renders React into jsdom and exposes jest-dom matchers", () => {
    render(<Probe />);
    expect(screen.getByRole("heading", { level: 1, name: "harness online" })).toBeInTheDocument();
  });
});

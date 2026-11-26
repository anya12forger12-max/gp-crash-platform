// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Input } from "@gp/ui";

afterEach(cleanup);

describe("shared Input accessibility", () => {
  it("keeps the field label separate from an action in the suffix", () => {
    render(
      <Input
        label="Password"
        type="password"
        suffix={<button type="button" aria-label="Show password">Show</button>}
      />,
    );

    const field = screen.getByLabelText("Password", { exact: true });
    expect(field).toBeInstanceOf(HTMLInputElement);
    expect(screen.getByRole("button", { name: "Show password" })).toBeTruthy();
  });

  it("associates hint and error text with the field", () => {
    render(<Input label="Username" hint="3–20 characters" />);
    expect(screen.getByLabelText("Username").getAttribute("aria-describedby")).toBe(
      screen.getByText("3–20 characters").id,
    );
  });
});

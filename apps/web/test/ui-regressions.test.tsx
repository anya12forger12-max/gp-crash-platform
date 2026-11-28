// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { NavList, SearchSuggestions } from "@gp/ui";

afterEach(() => cleanup());

describe("menu and navigation regressions", () => {
  it("announces and highlights the active listbox option", () => {
    render(<SearchSuggestions value="" suggestions={["alpha", "beta"]} onSelect={() => undefined} />);
    const options = screen.getAllByRole("option");
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");
    expect(options[1]?.getAttribute("aria-selected")).toBe("false");

    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
    expect(options[0]?.getAttribute("aria-selected")).toBe("false");
    expect(options[1]?.getAttribute("aria-selected")).toBe("true");
  });

  it("steps arrow keys from the Tab-focused link, not a stale index", () => {
    render(
      <NavList
        label="Pages"
        orientation="vertical"
        items={[
          { label: "One", href: "#one" },
          { label: "Two", href: "#two" },
          { label: "Three", href: "#three" },
        ]}
      />,
    );
    const links = screen.getAllByRole("link");
    act(() => links[2]!.focus());
    expect(document.activeElement).toBe(links[2]);
    fireEvent.keyDown(links[2]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(links[0]);
  });
});

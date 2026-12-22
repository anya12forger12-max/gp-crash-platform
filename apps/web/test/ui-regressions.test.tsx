// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

describe("numeric Input styling", () => {
  it("does not pass dead [&_input] selectors to Input", () => {
    // Input puts className on the <input> itself, so a descendant selector
    // never matches and the numeric HUD silently lost its alignment/weight.
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "features");
    for (const file of ["crash/autoplay-controls.tsx", "crash/crash-screen.tsx"]) {
      expect(readFileSync(path.join(root, file), "utf8"), file).not.toMatch(/\[&_input\]/);
    }
  });
});

// @vitest-environment jsdom
import { useState } from "react";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { Dialog } from "@gp/ui";

/**
 * Dialogs and sheets declare aria-modal, so keyboard focus must stay inside
 * them. These tests drive the real shared component (no mock of the focus
 * hook) because a backdrop that can take focus is invisible to the user and
 * silently breaks the modal contract.
 */
beforeAll(() => {
  // jsdom has no layout, and the hook filters controls with getClientRects().
  // Give every element a nominal rect so the test sees a realistic tab order.
  Object.defineProperty(HTMLElement.prototype, "getClientRects", {
    configurable: true,
    value: () => [{ width: 10, height: 10 }],
  });
});

// Vitest globals are disabled here, so RTL's automatic cleanup does not run.
afterEach(cleanup);

function Harness({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open dialog
      </button>
      <Dialog
        open={open}
        onClose={() => {
          setOpen(false);
          onClose();
        }}
        title="Test dialog"
        actions={
          <>
            <button type="button">Cancel</button>
            <button type="button">Confirm</button>
          </>
        }
      >
        <button type="button">Body action</button>
      </Dialog>
    </>
  );
}

describe("modal focus trap", () => {
  it("starts on the first real control and ignores the backdrop", () => {
    render(<Harness onClose={vi.fn()} />);
    fireEvent.click(screen.getByText("Open dialog"));
    expect(document.activeElement).toBe(screen.getByText("Body action"));
    expect(document.activeElement?.getAttribute("aria-label")).not.toBe("Close");
  });

  it("cycles Tab and Shift+Tab inside the dialog", () => {
    render(<Harness onClose={vi.fn()} />);
    fireEvent.click(screen.getByText("Open dialog"));

    // Tab from the last control wraps to the first.
    screen.getByText("Confirm").focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByText("Body action"));

    // Shift+Tab from the first control wraps to the last.
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(screen.getByText("Confirm"));
  });

  it("closes on Escape, restores focus, and ignores Escape while closed", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    // fireEvent.click does not move focus in jsdom; a real pointer does.
    screen.getByText("Open dialog").focus();
    fireEvent.click(screen.getByText("Open dialog"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByText("Open dialog"));
  });
});

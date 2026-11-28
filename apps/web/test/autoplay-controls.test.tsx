// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import {
  AutoPlayControls,
  DEFAULT_AUTOPLAY,
  type AutoPlayConfig,
} from "../src/features/crash/autoplay-controls.js";

function Harness({ onStart = () => {}, onStop = () => {} }: { onStart?: () => void; onStop?: () => void }) {
  const [config, setConfig] = useState<AutoPlayConfig>(DEFAULT_AUTOPLAY);
  const [remaining, setRemaining] = useState<number | null>(null);
  return (
    <AutoPlayControls
      config={config}
      onChange={setConfig}
      remaining={remaining}
      onStart={() => {
        setRemaining(config.rounds);
        onStart();
      }}
      onStop={() => {
        setRemaining(null);
        onStop();
      }}
    />
  );
}

describe("Auto Play controls", () => {
  it("refuses to start without a stop condition", () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId("autoplay-start"));
    expect(screen.getByTestId("autoplay-error").textContent).toMatch(/at least one stop condition/i);
    expect(screen.queryByTestId("autoplay-remaining")).toBeNull();
    cleanup();
  });

  it("starts with a valid threshold and can be stopped", () => {
    const onStart = vi.fn();
    const onStop = vi.fn();
    render(<Harness onStart={onStart} onStop={onStop} />);
    fireEvent.click(screen.getByRole("switch", { name: /cash decreases/i }));
    fireEvent.change(screen.getByTestId("autoplay-stop-loss-input"), { target: { value: "10" } });
    fireEvent.click(screen.getByTestId("autoplay-start"));
    expect(onStart).toHaveBeenCalledOnce();
    expect(screen.getByTestId("autoplay-remaining").textContent).toMatch(/10 left/);
    fireEvent.click(screen.getByTestId("autoplay-stop"));
    expect(onStop).toHaveBeenCalledOnce();
    cleanup();
  });

  it("rejects a malformed threshold", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("switch", { name: /single win/i }));
    fireEvent.change(screen.getByTestId("autoplay-stop-win-input"), { target: { value: "1.123456789" } });
    fireEvent.click(screen.getByTestId("autoplay-start"));
    expect(screen.getByTestId("autoplay-error").textContent).toMatch(/positive amount/i);
    cleanup();
  });
});

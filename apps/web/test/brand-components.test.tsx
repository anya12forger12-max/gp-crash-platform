// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  BrandBadge,
  BrandDivider,
  BrandFrame,
  BrandLoader,
  BrandLogo,
  BrandStatus,
} from "@gp/ui";

afterEach(() => cleanup());

describe("Prism Aperture brand logo", () => {
  it("renders the horizontal wordmark with an accessible label", () => {
    render(<BrandLogo variant="horizontal" height={40} />);
    const logo = screen.getByRole("img", { name: "NeonVegas — gaming platform" });
    expect(logo.getAttribute("data-brand-logo")).toBe("horizontal");
    expect(logo.textContent).toContain("NEON");
    expect(logo.textContent).toContain("VEGAS");
    expect(logo.textContent).toContain("GAMING PLATFORM");
  });

  it("uses a colour-independent monochrome emblem", () => {
    render(<BrandLogo variant="emblem" tone="mono" height={32} />);
    const logo = screen.getByRole("img", { name: "NeonVegas emblem" });
    expect(logo.getAttribute("data-brand-logo")).toBe("emblem");
    expect(logo.getAttribute("height")).toBe("32");
    expect(logo.querySelectorAll('[stroke="currentColor"]').length).toBeGreaterThan(0);
    expect(logo.querySelector("linearGradient")).toBeNull();
  });

  it("hides decorative marks from assistive technology", () => {
    render(<BrandLogo variant="icon" decorative />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(document.querySelector("[data-brand-logo='icon']")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("renders a distinct loading mark with a stable label", () => {
    render(<BrandLogo variant="loading" label="Loading the empire" />);
    const logo = screen.getByRole("img", { name: "Loading the empire" });
    expect(logo.getAttribute("data-brand-logo")).toBe("loading");
    expect(logo.querySelector(".brand-logo__orbit")).toBeTruthy();
  });

  it("keeps gradient ids unique when multiple logos share a screen", () => {
    render(
      <>
        <BrandLogo />
        <BrandLogo />
      </>,
    );
    const ids = Array.from(document.querySelectorAll("linearGradient")).map((el) => el.id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });
});

describe("reusable brand elements", () => {
  it("provides framed surfaces with an accent signal", () => {
    render(<BrandFrame accent="gold" data-testid="frame">VIP</BrandFrame>);
    const frame = screen.getByTestId("frame");
    expect(frame.getAttribute("data-brand-frame")).toBe("gold");
    expect(frame.className).toContain("brand-frame--gold");
  });

  it("labels dividers and badges without relying on colour alone", () => {
    render(
      <>
        <BrandDivider label="Prism standard" />
        <BrandBadge accent="pink">Verified</BrandBadge>
      </>,
    );
    expect(screen.getByRole("separator", { name: "Prism standard" })).toBeTruthy();
    const badge = screen.getByText("Verified");
    expect(badge.className).toContain("brand-badge--pink");
    expect(badge.querySelector(".brand-badge__gem")).toBeTruthy();
  });

  it("renders status and loader states as readable text", () => {
    render(
      <>
        <dl><BrandStatus label="Network" value="Connected" accent="blue" /></dl>
        <BrandLoader />
      </>,
    );
    expect(screen.getByText("Network")).toBeTruthy();
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Loading NeonVegas");
  });
});

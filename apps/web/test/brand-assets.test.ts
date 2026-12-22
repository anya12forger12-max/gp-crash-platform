// @vitest-environment node
import { readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

const publicDir = new URL("../public/", import.meta.url);
const webRoot = new URL("../", import.meta.url);

function asset(name: string): string {
  return readFileSync(new URL(name, publicDir), "utf8");
}

function exists(name: string): boolean {
  try {
    return statSync(new URL(name, publicDir)).isFile();
  } catch {
    return false;
  }
}

function pngSize(name: string): [number, number] {
  const bytes = readFileSync(new URL(name, publicDir));
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

describe("NeonVegas brand asset library", () => {
  it("ships every logo family file as a real SVG", () => {
    const files = [
      "favicon.svg",
      "icon.svg",
      "brand/prism-aperture-dark.svg",
      "brand/prism-aperture-light.svg",
      "brand/prism-aperture-mono.svg",
      "brand/brand-horizontal-dark.svg",
      "brand/brand-horizontal-light.svg",
      "brand/brand-horizontal-mono.svg",
      "brand/prism-icon.svg",
      "brand/brand-loading.svg",
    ];
    for (const file of files) {
      expect(exists(file), `${file} is missing`).toBe(true);
      const svg = asset(file);
      expect(svg).toMatch(/<svg[\s>]/);
      expect(svg).not.toMatch(/emoji|placeholder|TODO/i);
    }
  });

  it("uses only the governed palette in vector marks", () => {
    const palette = new Set([
      "#00e5ff", "#397bff", "#9b5cff", "#ff2daa", "#d8b56a",
      "#f3f6fc", "#a5afbf", "#10141c", "#07090d", "#007f96",
      "#2d5fd9", "#6d3bd1", "#b41f7d", "#4c586b",
      "currentcolor", "url(#prism)", "url(#prism-light)",
      "url(#dark-prism)", "url(#light-prism)", "url(#icon-bg)",
      "url(#icon-prism)", "url(#favicon-bg)", "url(#favicon-prism)",
      "url(#load-prism)", "url(#dark-word)", "url(#light-word)", "#ffffff",
    ]);
    for (const file of [
      "favicon.svg",
      "icon.svg",
      "brand/prism-aperture-dark.svg",
      "brand/brand-horizontal-dark.svg",
      "brand/brand-loading.svg",
    ]) {
      const colours = asset(file).match(/#[0-9a-f]{6}|currentColor|url\(#[^)]+\)/gi) ?? [];
      for (const colour of colours) {
        expect(palette.has(colour.toLowerCase()), `${file}: ${colour}`).toBe(true);
      }
    }
  });

  it("keeps PWA icon declarations valid and correctly sized", () => {
    const manifest = JSON.parse(asset("manifest.json")) as {
      name: string;
      short_name: string;
      description: string;
      icons: Array<{ src: string; sizes: string; type: string }>;
      background_color: string;
      theme_color: string;
    };
    expect(manifest.name).toBe("NeonVegas");
    expect(manifest.short_name).toBe("NeonVegas");
    expect(manifest.description).toContain("simulated credits");
    expect(manifest.background_color).toBe("#07090D");
    expect(manifest.theme_color).toBe("#07090D");
    expect(manifest.icons).toHaveLength(2);
    expect(pngSize("icon-192.png")).toEqual([192, 192]);
    expect(pngSize("icon-512.png")).toEqual([512, 512]);
    for (const icon of manifest.icons) {
      expect(icon.type).toBe("image/png");
      expect(exists(icon.src.replace(/^\//, ""))).toBe(true);
    }
  });

  it("links the favicon and manifest from the app shell", () => {
    const html = readFileSync(new URL("index.html", webRoot), "utf8");
    expect(html).toContain('href="/favicon.svg"');
    expect(html).toContain('href="/manifest.json"');
    expect(html).toContain('content="#07090D"');
  });
});

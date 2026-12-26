/**
 * The downloads page (site/index.html) is served by GitHub Pages at the custom
 * domain. The old github.io address only redirects there, so the page must not
 * call it the official one, and nothing else should send people round by it (#277).
 */
import { describe, expect, it } from "vitest";

const ADDRESS = "https://paperhurts.dev/doc-md/";
const OLD_ADDRESS = "paperhurts.github.io";

const FILES = import.meta.glob(
  [
    "/site/index.html",
    "/README.md",
    "/RELEASING.md",
    "/.github/ISSUE_TEMPLATE/config.yml",
    "/.github/workflows/pages.yml",
  ],
  // `exhaustive`: without it, folders that start with a dot are left out.
  { query: "?raw", import: "default", eager: true, exhaustive: true },
) as Record<string, string>;

function file(path: string): string {
  const text = FILES[path];
  if (text === undefined) throw new Error(`${path} is missing (or not in this test's list)`);
  return text;
}

describe("the downloads page's address", () => {
  it("is the one the page gives to search engines and link previews", () => {
    const page = new DOMParser().parseFromString(file("/site/index.html"), "text/html");

    expect(page.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(ADDRESS);
    expect(page.querySelector('meta[property="og:url"]')?.getAttribute("content")).toBe(ADDRESS);
  });

  it.each([
    "/site/index.html",
    "/README.md",
    "/RELEASING.md",
    "/.github/ISSUE_TEMPLATE/config.yml",
    "/.github/workflows/pages.yml",
  ])("is the one %s has", (path) => {
    expect(file(path)).toContain(ADDRESS);
    expect(file(path)).not.toContain(OLD_ADDRESS);
  });
});

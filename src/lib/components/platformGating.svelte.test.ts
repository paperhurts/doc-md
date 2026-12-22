// @vitest-environment jsdom
// Desktop-only features stay out of the mobile build (#72): the palette,
// settings and file tree read isMobile() when they mount, driven here by the
// ?mobile=1 browser override.
import { describe, it, expect, afterEach } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import CommandPalette from "./CommandPalette.svelte";
import SettingsPanel from "./SettingsPanel.svelte";
import FileExplorer from "./FileExplorer.svelte";
import { vaultStore } from "../stores/vault.svelte";

const DESKTOP_ONLY_COMMANDS = [
  "New transcription note",
  "Transcribe in this note",
  "Capture screenshot",
  "Pop out as sticky note",
  "Toggle sticky notes",
  "Import from Google Keep…",
];

let mounted: { app: Record<string, unknown>; target: HTMLElement }[] = [];

function render(component: Parameters<typeof mount>[0], props: Record<string, unknown>, mobile: boolean) {
  window.history.replaceState(null, "", mobile ? "/?mobile=1" : "/");
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(component, { target, props });
  flushSync();
  mounted.push({ app, target });
  return target;
}

afterEach(() => {
  for (const { app, target } of mounted) {
    unmount(app);
    target.remove();
  }
  mounted = [];
  vaultStore.vault = null;
  vaultStore.tree = [];
  window.history.replaceState(null, "", "/");
});

const noop = () => {};
const paletteProps = { open: true, onclose: noop, onsearch: noop, ongraph: noop, onsettings: noop };

describe("CommandPalette", () => {
  it("lists desktop-only commands on desktop", () => {
    const text = render(CommandPalette, paletteProps, false).textContent ?? "";
    for (const label of DESKTOP_ONLY_COMMANDS) expect(text).toContain(label);
  });

  it("hides desktop-only commands on mobile but keeps the rest", () => {
    const text = render(CommandPalette, paletteProps, true).textContent ?? "";
    for (const label of DESKTOP_ONLY_COMMANDS) expect(text).not.toContain(label);
    expect(text).toContain("New note");
    expect(text).toContain("Daily note");
    expect(text).toContain("Settings");
  });
});

describe("SettingsPanel", () => {
  const headings = (target: HTMLElement) =>
    Array.from(target.querySelectorAll("h3")).map((h) => h.textContent?.trim());

  it("shows zoom, screenshot and transcription sections on desktop", () => {
    const h = headings(render(SettingsPanel, { open: true, onclose: noop }, false));
    expect(h).toEqual(expect.arrayContaining(["Theme", "Display", "Editor", "Screenshot", "Transcription"]));
  });

  it("hides them on mobile", () => {
    const h = headings(render(SettingsPanel, { open: true, onclose: noop }, true));
    expect(h).toEqual(expect.arrayContaining(["Theme", "Editor", "Folders"]));
    expect(h).not.toContain("Display");
    expect(h).not.toContain("Screenshot");
    expect(h).not.toContain("Transcription");
  });
});

describe("FileExplorer empty states", () => {
  it("an open but empty vault offers a new note, not a vault picker", () => {
    // Regression: an empty tree used to read "No vault open" — exactly what a
    // fresh phone vault looks like on first launch.
    vaultStore.vault = { path: "/docs/doc-md", name: "doc-md" };
    const text = render(FileExplorer, {}, true).textContent ?? "";
    expect(text).toContain("No notes yet");
    expect(text).toContain("New note");
    expect(text).not.toContain("No vault open");
  });

  it("desktop with no vault still offers the folder picker", () => {
    const text = render(FileExplorer, {}, false).textContent ?? "";
    expect(text).toContain("No vault open");
    expect(text).toContain("Open Vault");
  });

  it("desktop with a vault offers Switch", () => {
    vaultStore.vault = { path: "/notes", name: "notes" };
    expect(render(FileExplorer, {}, false).textContent).toContain("Switch");
  });

  it("mobile never shows the folder picker (the vault is fixed)", () => {
    const target = render(FileExplorer, {}, true);
    expect(target.textContent).not.toContain("Open Vault");
    vaultStore.vault = { path: "/docs/doc-md", name: "doc-md" };
    flushSync();
    expect(target.textContent).not.toContain("Switch");
  });
});

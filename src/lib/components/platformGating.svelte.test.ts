// @vitest-environment jsdom
// Desktop-only features stay out of the mobile build (#72): the palette,
// settings and file tree read isMobile() when they mount, driven here by the
// ?mobile=1 browser override.
import { describe, it, expect, afterEach } from "vitest";
import { mount, unmount, flushSync, type Component } from "svelte";
import CommandPalette from "./CommandPalette.svelte";
import SettingsPanel from "./SettingsPanel.svelte";
import FileExplorer from "./FileExplorer.svelte";
import MobileSettings from "../mobile/MobileSettings.svelte";
import { vaultStore } from "../stores/vault.svelte";
import { settingsStore } from "../stores/settings.svelte";

const DESKTOP_ONLY_COMMANDS = [
  "New transcription note",
  "Transcribe in this note",
  "Capture screenshot",
  "Pop out as sticky note",
  "Toggle sticky notes",
  "Import from Google Keep…",
  "Recently deleted",
];

let mounted: { app: Record<string, unknown>; target: HTMLElement }[] = [];

function render(component: Component<any>, props: Record<string, unknown>, mobile: boolean) {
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
const paletteProps = { open: true, onclose: noop, onsearch: noop, ongraph: noop, onsettings: noop, ondeleted: noop };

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

  it("says where daily notes go if doc-md hides a folder of that name (#264)", () => {
    const target = render(SettingsPanel, { open: true, onclose: noop }, false);
    const folders = () => [...target.querySelectorAll("section")].find((s) => s.querySelector("h3")?.textContent === "Folders")!;
    for (const [typed, says] of [
      ["daily", null],
      ["Work\\daily/", null],
      [".journal", "“journal”"],
      ["Work/target", "“Work/target_”"],
      ["..", "the top level"],
    ] as const) {
      settingsStore.update({ dailyNoteFolder: typed });
      flushSync();
      const notice = folders().querySelector("[role=status]")?.textContent ?? null;
      if (says === null) expect(notice, typed).toBeNull();
      else expect(notice, typed).toContain(says);
    }
    settingsStore.reset();
  });

  it("says the same for new notes on the phone", () => {
    const target = render(MobileSettings, { onback: noop }, true);
    const note = () => target.querySelector("input.folder")!.closest("label")!.querySelector(".row-note")!.textContent!;
    expect(note()).toContain("A folder in your vault");
    settingsStore.update({ quickNoteFolder: ".inbox" });
    flushSync();
    expect(note()).toContain("They go to “inbox”");
    settingsStore.reset();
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
    vaultStore.listed = true;
    const text = render(FileExplorer, {}, true).textContent ?? "";
    expect(text).toContain("No notes yet");
    expect(text).toContain("New note");
    expect(text).not.toContain("No vault open");
  });

  it("a vault that is still being listed, or cannot be, does not read as an empty one (#193)", () => {
    vaultStore.vault = { path: "/docs/doc-md", name: "doc-md" };
    vaultStore.listed = false;
    const target = render(FileExplorer, {}, false);
    expect(target.textContent).toContain("Opening your notes…");
    expect(target.textContent).not.toContain("No notes yet");

    vaultStore.error = "The notes in this folder could not be listed: the device is not ready";
    flushSync();
    expect(target.textContent).toContain("the device is not ready");
    expect(target.textContent).toContain("Try again");
    expect(target.textContent).not.toContain("No notes yet");
    expect(target.textContent).not.toContain("Opening your notes…");
    vaultStore.error = null;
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

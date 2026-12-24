<script lang="ts">
  import { untrack } from "svelte";
  import Editor from "./Editor.svelte";
  import { readFile, getCurrentVault } from "../services/tauri";
  import { resolveImageSrc } from "../services/images";
  import { isTauri } from "../services/env";
  import { stickyStore, labelForPath } from "../stores/stickies.svelte";
  import { removeSticky } from "../services/stickyWindows";
  import { answerQuit, askBeforeReload } from "../services/appWindow";
  import { themeStore } from "../stores/theme.svelte";
  import { settingsStore } from "../stores/settings.svelte";
  import { listenEvent } from "../services/events";
  import { basename, pathKey } from "../services/paths";
  import { saveNote } from "../services/noteSave";

  let { path }: { path: string } = $props();

  let content = $state<string | null>(null);
  let error = $state<string | null>(null);
  // Vault root for resolving relative image srcs (own window: no vaultStore)
  let vaultPath = $state("");
  let saveTimeout: ReturnType<typeof setTimeout> | undefined;
  /** Text was typed that is not in the file yet. */
  let unsaved = false;
  /** The last try to save it failed. */
  let saveFailed = $state(false);
  /** The names of the copies that hold another version of the same lines, until the user has seen them. */
  let otherVersions = $state<string[]>([]);
  /** Saves run one after the other. */
  let saving: Promise<void> = Promise.resolve();
  let initialized = false;
  /** The text that the file and this sticky last had in common. */
  let lastSeen = "";

  const label = labelForPath(path);

  $effect(() => {
    if (initialized) return;
    initialized = true;
    untrack(() => {
      themeStore.init();
      settingsStore.init();
      stickyStore.init();
      void load();
      void trackGeometry();
      void followFile();
      void saveBeforeClosing();
      void answerQuit(saveOrName);
    });
  });
  $effect(() => askBeforeReload(() => unsaved, saveOrName));

  /** Resolves to the note's name if it could not be saved. */
  const saveOrName = async () => ((await saveAll()) ? [] : [label]);

  async function load() {
    try {
      content = await readFile(path);
      lastSeen = content;
    } catch (e) {
      error = `Could not open note: ${e}`;
    }
    try {
      vaultPath = (await getCurrentVault())?.path ?? "";
    } catch (e) {
      console.error("[sticky] vault lookup failed (images stay raw):", e);
    }
  }

  /**
   * The file changes under an open sticky whenever the main window saves the
   * same note or sync pulls a newer version (#115). Show the new text, unless
   * something typed here is still waiting to be saved: that goes through
   * `save`, which brings the two together.
   */
  async function followFile() {
    await listenEvent<{ kind: string; paths: string[] }>("fs-change", (payload) => {
      if (payload.paths.some((changed) => pathKey(changed) === pathKey(path))) void refresh();
    });
  }

  async function refresh() {
    if (unsaved) return;
    const disk = await readFile(path).catch(() => null);
    if (disk === null || disk === lastSeen || unsaved) return;
    content = disk;
    lastSeen = disk;
  }

  function handleChange(newContent: string) {
    content = newContent;
    unsaved = true;
    clearTimeout(saveTimeout);
    saveTimeout = setTimeout(() => void flush(), settingsStore.settings.autoSaveDelay);
  }

  /** Save what was typed so far, once the save before has ended. */
  function flush(): Promise<void> {
    clearTimeout(saveTimeout);
    saving = saving.then(async () => {
      if (!unsaved || content === null) return;
      try {
        await save(content);
        saveFailed = false;
      } catch (e) {
        console.error("[sticky] save failed:", e);
        saveFailed = true;
      }
    });
    return saving;
  }

  /** Save, and again what was typed meanwhile. False if something is left that cannot be saved. */
  async function saveAll(): Promise<boolean> {
    do await flush();
    while (unsaved && !saveFailed);
    return !unsaved;
  }

  /**
   * Write what was typed, without putting old text back over a change that
   * arrived meanwhile: other lines are merged in, and if the same lines were
   * changed, the other version is kept beside the note as a copy.
   */
  async function save(typed: string) {
    const { text, copy } = await saveNote(path, lastSeen, typed);
    if (copy && !otherVersions.includes(basename(copy))) otherVersions.push(basename(copy));
    if (content !== typed) {
      // More was typed meanwhile, and is still to be saved. It continues
      // `typed`, not the merged text: with that as the common ground, the
      // next save would take the other side's lines for deleted here (#199)
      lastSeen = typed;
      return;
    }
    lastSeen = text;
    content = text;
    unsaved = false;
  }

  /** Alt+F4 and the like: the window waits until the text is saved (#191). */
  async function saveBeforeClosing() {
    if (!isTauri()) return;
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().onCloseRequested(async (event) => {
      if (!(await mayClose())) event.preventDefault();
    });
  }

  async function mayClose(): Promise<boolean> {
    const told = otherVersions.length;
    // A copy that this very save made: the note stays until the next click, to say so (#263)
    if (await saveAll()) return otherVersions.length <= told;
    const { ask } = await import("@tauri-apps/plugin-dialog");
    return ask(`Could not save "${label}". If you close it now, what you typed there is lost.`, {
      title: "Close this sticky note?",
      kind: "warning",
      okLabel: "Close anyway",
      cancelLabel: "Go back",
    });
  }

  async function trackGeometry() {
    if (!isTauri()) return;
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const win = getCurrentWindow();
    let geoTimeout: ReturnType<typeof setTimeout> | undefined;
    const persist = async () => {
      try {
        const pos = await win.outerPosition();
        const size = await win.innerSize();
        stickyStore.updateGeometry(path, {
          x: pos.x,
          y: pos.y,
          width: size.width,
          height: size.height,
        });
      } catch {
        // Window is closing — nothing to persist
      }
    };
    await win.onMoved(() => {
      clearTimeout(geoTimeout);
      geoTimeout = setTimeout(persist, 400);
    });
    await win.onResized(() => {
      clearTimeout(geoTimeout);
      geoTimeout = setTimeout(persist, 400);
    });
  }

  async function hideSticky() {
    if (!isTauri()) return;
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().hide();
  }

  async function unstick() {
    if (await mayClose()) await removeSticky(path);
  }
</script>

<div
  class="flex h-full flex-col overflow-hidden"
  style="background-color: var(--bg-primary); border: 1px solid var(--accent); border-radius: 6px;"
>
  <div
    data-tauri-drag-region
    class="flex h-8 shrink-0 cursor-grab items-center justify-between px-2"
    style="background-color: var(--accent-subtle); border-bottom: 1px solid var(--border);"
  >
    <span
      data-tauri-drag-region
      class="truncate text-xs font-semibold"
      style="color: var(--accent); pointer-events: none;"
    >
      📌 {label}{saveFailed ? " · not saved" : ""}
    </span>
    <div class="flex items-center gap-1">
      <button
        class="rounded px-1.5 text-xs hover:opacity-80"
        style="color: var(--text-secondary);"
        onclick={hideSticky}
        title="Hide sticky (toggle back from tray)"
      >
        —
      </button>
      <button
        class="rounded px-1.5 text-xs hover:opacity-80"
        style="color: var(--text-secondary);"
        onclick={unstick}
        title="Un-stick (close permanently)"
      >
        ✕
      </button>
    </div>
  </div>

  {#if otherVersions.length}
    <!-- In the note, not in a window that pops up over whatever the user is at (#263).
         The names come first, and a small note keeps room for its text. Whose version is
         in the note is not said: that can change while this is up. -->
    <div
      role="status"
      class="flex max-h-[50%] shrink-0 items-start gap-1 overflow-y-auto px-2 py-1 text-xs"
      style="color: var(--text-primary); background-color: var(--bg-surface); border-bottom: 1px solid var(--border);"
    >
      <span class="min-w-0 flex-1 break-words">
        Another version is in {otherVersions.map((name) => `“${name}”`).join(" and ")}, next to this note: the same lines were changed somewhere else at the same time.
      </span>
      <button
        class="shrink-0 rounded px-1.5 hover:opacity-80"
        style="color: var(--accent);"
        onclick={() => (otherVersions = [])}
      >
        OK
      </button>
    </div>
  {/if}

  <div class="min-h-0 flex-1">
    {#if error}
      <p class="p-3 text-xs" style="color: var(--text-secondary);">{error}</p>
    {:else if content !== null}
      <Editor
        {content}
        livePreview={true}
        resolveImage={(src) => resolveImageSrc(src, vaultPath)}
        onchange={handleChange}
      />
    {:else}
      <p class="p-3 text-xs" style="color: var(--text-secondary);">Loading…</p>
    {/if}
  </div>
</div>

<script lang="ts">
  import { vaultStore } from "../stores/vault.svelte";
  import { themeStore } from "../stores/theme.svelte";
  import { settingsStore } from "../stores/settings.svelte";
  import { KANBAN_TEMPLATE } from "../services/kanban";
  import { TRANSCRIPTION_TEMPLATE, enableTranscription } from "../services/transcription";
  import { popOutSticky, toggleAllStickies } from "../services/stickyWindows";
  import { triggerCapture } from "../services/screenshot";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { keepImportStore } from "../stores/keepImport.svelte";
  import { isMobile } from "../services/platform";
  import { rememberFocus } from "../services/focusReturn";

  let {
    open = false,
    onclose,
    onsearch,
    ongraph,
    onsettings,
    ondeleted,
  }: {
    open: boolean;
    onclose: () => void;
    onsearch: () => void;
    ongraph: () => void;
    onsettings: () => void;
    ondeleted: () => void;
  } = $props();

  let query = $state("");
  let selectedIndex = $state(0);
  let inputEl: HTMLInputElement;
  let listEl: HTMLDivElement;
  let backdropEl = $state<HTMLDivElement>();
  let mode =$state<"commands" | "files" | "templates" | "themes">("commands");
  let templates = $state<{ name: string; path: string }[]>([]);

  interface Command {
    label: string;
    shortcut?: string;
    action: () => void;
    /** Needs desktop windowing (extra windows, global hotkey, audio capture), or is in the phone's own menu */
    desktopOnly?: true;
  }

  const allCommands: Command[] = [
    { label: "Open file...", action: () => { mode = "files"; query = ""; selectedIndex = 0; } },
    { label: "New note", action: async () => { onclose(); const name = await dialogStore.prompt("Note name:", "My note"); if (name) vaultStore.createNote(name); } },
    { label: "New from template...", action: () => loadTemplates() },
    { label: "New kanban board", action: async () => { onclose(); const name = await dialogStore.prompt("Board name:", "Project board"); if (name) vaultStore.createNote(name, KANBAN_TEMPLATE); } },
    { label: "New transcription note", action: async () => { onclose(); const name = await dialogStore.prompt("Note name:", "Meeting notes"); if (name) vaultStore.createNote(name, TRANSCRIPTION_TEMPLATE); }, desktopOnly: true },
    { label: "Transcribe in this note", action: () => { onclose(); const path = vaultStore.activeFilePath; const file = vaultStore.activeFile; if (path && file) { vaultStore.updateContent(path, enableTranscription(file.content)); vaultStore.saveFile(path); } }, desktopOnly: true },
    { label: "Daily note", shortcut: "Ctrl+D", action: () => { onclose(); vaultStore.openDailyNote(); } },
    { label: "Capture screenshot", shortcut: "Ctrl+Shift+S", action: () => { onclose(); triggerCapture(); }, desktopOnly: true },
    { label: "Search notes", shortcut: "Ctrl+Shift+F", action: () => onsearch() },
    { label: "View: markdown source", action: () => { onclose(); settingsStore.update({ viewMode: "source" }); } },
    { label: "View: split (source + preview)", action: () => { onclose(); settingsStore.update({ viewMode: "split" }); } },
    { label: "View: preview edit (formatted)", shortcut: "Ctrl+Shift+E", action: () => { onclose(); settingsStore.update({ viewMode: "preview" }); } },
    { label: "Graph view", shortcut: "Ctrl+Shift+G", action: () => ongraph() },
    { label: "Pop out as sticky note", action: () => { onclose(); if (vaultStore.activeFilePath) popOutSticky(vaultStore.activeFilePath); }, desktopOnly: true },
    { label: "Toggle sticky notes", action: () => { onclose(); toggleAllStickies(); }, desktopOnly: true },
    { label: "Import from Google Keep…", action: () => { onclose(); keepImportStore.start(); }, desktopOnly: true },
    { label: "Recently deleted", action: () => ondeleted(), desktopOnly: true },
    { label: "Switch theme...", action: () => { mode = "themes"; query = ""; selectedIndex = 0; } },
    { label: "Settings", shortcut: "Ctrl+,", action: () => onsettings() },
  ];
  const mobile = isMobile();
  const commands = allCommands.filter((c) => !(mobile && c.desktopOnly));

  async function loadTemplates() {
    templates = await vaultStore.getTemplates();
    if (templates.length === 0) {
      await dialogStore.alert("No templates found. Create .md files in a _templates/ folder in your vault.");
      return;
    }
    mode = "templates";
    query = "";
    selectedIndex = 0;
  }

  const filteredCommands = $derived.by(() => {
    if (mode === "themes") {
      const q = query.toLowerCase();
      return themeStore.themes
        .filter((t) => t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q))
        .map((t) => ({
          label: t.name,
          detail: themeStore.current === t.id ? "active" : "",
          shortcut: t.description,
          action: () => {
            themeStore.setTheme(t.id);
            onclose();
          },
        }));
    }
    if (mode === "files") {
      const q = query.toLowerCase();
      return vaultStore.noteNames
        .filter((n) => n.name.includes(q))
        .slice(0, 20)
        .map((n) => ({
          label: n.name,
          detail: n.path.replace(/\\/g, "/").split("/").slice(-2, -1).join("/"),
          action: () => {
            onclose();
            const parts = n.path.replace(/\\/g, "/").split("/");
            vaultStore.openFile(n.path, parts[parts.length - 1] ?? n.name);
          },
        }));
    }
    if (mode === "templates") {
      const q = query.toLowerCase();
      return templates
        .filter((t) => t.name.toLowerCase().includes(q))
        .map((t) => ({
          label: t.name,
          action: async () => {
            onclose();
            const name = await dialogStore.prompt("Note name:", "My note");
            if (name) vaultStore.createFromTemplate(t.path, name);
          },
        }));
    }
    const q = query.toLowerCase();
    return commands.filter((c) => c.label.toLowerCase().includes(q));
  });

  $effect(() => {
    if (open && inputEl) {
      mode = "commands";
      query = "";
      selectedIndex = 0;
    }
  });

  // The palette takes keyboard focus while it is open. When it closes, by
  // Esc, a click outside, a command or Ctrl+K again, focus goes back to
  // whatever had it, so typing carries on in the note (#129). `open` is the
  // only trigger; the cleanup runs on close.
  //
  // The order matters: what had focus is read first, then the text box is
  // focused, in the same effect and with no timer. An effect runs once the
  // palette is on the page, so the text box is there to focus. A timer left
  // the keyboard in the note for its 50 ms: a key sent right behind Ctrl+K was
  // typed into the note, and Esc did not close the palette (#147).
  $effect(() => {
    if (!open) return;
    const giveFocusBack = rememberFocus();
    inputEl?.focus();
    return () => giveFocusBack(backdropEl);
  });

  /**
   * Scroll the list so the highlighted row is visible (#106). The list shows
   * about eight rows; without this the arrows walk the highlight out of sight.
   * Called for keyboard moves only: the mouse can only highlight a row it is
   * already over, and scrolling on hover would fight the wheel. "nearest"
   * scrolls just far enough, and not at all when the row is already in view.
   */
  function revealSelected() {
    listEl?.querySelectorAll("button")[selectedIndex]?.scrollIntoView({ block: "nearest" });
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      if (mode !== "commands") {
        mode = "commands";
        query = "";
        selectedIndex = 0;
      } else {
        onclose();
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      selectedIndex = Math.min(selectedIndex + 1, filteredCommands.length - 1);
      revealSelected();
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      selectedIndex = Math.max(selectedIndex - 1, 0);
      revealSelected();
    }
    if (e.key === "Enter" && filteredCommands.length > 0) {
      e.preventDefault();
      filteredCommands[selectedIndex].action();
    }
  }

  // A new filter or a different list starts again from the top: first row
  // highlighted, and the list scrolled back up to it (the arrows may have
  // scrolled it down; without this the highlighted row is out of sight).
  $effect(() => {
    void query;
    void mode;
    selectedIndex = 0;
    if (listEl) listEl.scrollTop = 0;
  });
</script>

{#if open}
  <!-- Keys are handled HERE only. The text box must not bind handleKeydown as
       well: its keys bubble up to this element, so a second binding handles
       every key twice (arrows moved two rows, Enter ran two commands: #106). -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    bind:this={backdropEl}
    class="fixed inset-0 z-50 flex items-start justify-center pt-20"
    style="background: var(--modal-backdrop);"
    onclick={onclose}
    onkeydown={handleKeydown}
  >
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="w-full max-w-lg shadow-2xl"
      style="background-color: var(--bg-secondary); border: 1px solid var(--border); border-radius: var(--radius-lg);"
      onclick={(e) => e.stopPropagation()}
    >
      <div class="p-3" style="border-bottom: 1px solid var(--border);">
        <div class="flex items-center gap-2">
          {#if mode !== "commands"}
            <button
              class="rounded px-2 py-1 text-xs"
              style="color: var(--text-secondary); border: 1px solid var(--border);"
              onclick={() => { mode = "commands"; query = ""; }}
            >
              Back
            </button>
          {/if}
          <input
            bind:this={inputEl}
            bind:value={query}
            type="text"
            autocapitalize="off"
            autocomplete="off"
            autocorrect="off"
            spellcheck="false"
            placeholder={mode === "files" ? "Search files..." : mode === "templates" ? "Choose template..." : mode === "themes" ? "Choose theme..." : "Type a command..."}
            class="w-full rounded px-3 py-2 text-sm outline-none"
            style="background-color: var(--bg-surface); color: var(--text-primary); border: 1px solid var(--border);"
          />
        </div>
      </div>

      <!-- scroll-py-1 matches p-1: a row brought into view keeps the list's padding around it -->
      <div class="max-h-72 scroll-py-1 overflow-y-auto p-1" bind:this={listEl}>
        {#each filteredCommands as item, i (item.label)}
          <button
            class="flex w-full items-center justify-between rounded px-3 py-2 text-left text-sm"
            style="color: var(--text-primary); background-color: {i === selectedIndex ? 'var(--bg-surface)' : 'transparent'};"
            onmouseenter={() => (selectedIndex = i)}
            onclick={() => item.action()}
          >
            <span>{item.label}</span>
            <span class="text-xs" style="color: var(--text-secondary);">
              {#if 'shortcut' in item && item.shortcut}
                {item.shortcut}
              {:else if 'detail' in item && item.detail}
                {item.detail}
              {/if}
            </span>
          </button>
        {/each}
        {#if filteredCommands.length === 0}
          <p class="px-3 py-4 text-center text-sm" style="color: var(--text-secondary);">
            No matches
          </p>
        {/if}
      </div>
    </div>
  </div>
{/if}

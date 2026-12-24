<script lang="ts">
  import { tick, untrack } from "svelte";
  import { EditorView } from "@codemirror/view";
  import { vaultStore, type OpenFile } from "../stores/vault.svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { settingsStore, type ViewMode } from "../stores/settings.svelte";
  import Editor from "./Editor.svelte";
  import MarkdownPreview from "./MarkdownPreview.svelte";
  import FormattingToolbar from "./FormattingToolbar.svelte";
  import type { SelectionInfo, FormatAction } from "../editor/toolbar";
  import { savePastedImage, resolveImageSrc } from "../services/images";
  import { attachmentDirAsOnDisk } from "../services/vaultTree";
  import { isKanbanContent } from "../services/kanban";
  import KanbanBoard from "./KanbanBoard.svelte";
  import { isTranscriptionContent } from "../services/transcription";
  import TranscriptionBar from "./TranscriptionBar.svelte";
  import { popOutSticky } from "../services/stickyWindows";
  import { isTauri } from "../services/env";
  import { isMobile } from "../services/platform";
  import { isShortcut } from "../services/shortcuts";
  import { editorBridge } from "../stores/editorBridge.svelte";

  const file = $derived(vaultStore.activeFile);
  let selectionInfo = $state<SelectionInfo | null>(null);
  let formatHandler = $state<((action: FormatAction) => void) | undefined>(undefined);

  const MODES: { id: ViewMode; label: string; title: string }[] = [
    { id: "source", label: "MD", title: "Markdown source only" },
    { id: "split", label: "Split", title: "Source + rendered preview" },
    { id: "preview", label: "Preview", title: "Edit formatted text (live preview)" },
  ];
  const viewMode = $derived(settingsStore.settings.viewMode);

  // Kanban notes (frontmatter kanban: true) open as a board by default
  const isKanban = $derived(file ? isKanbanContent(file.content) : false);
  // Transcription notes (frontmatter transcription: true) get a recorder bar
  const isTranscription = $derived(file ? isTranscriptionContent(file.content) : false);
  let boardView = $state(true);
  let lastFile: OpenFile | undefined;
  $effect(() => {
    if (file !== lastFile) {
      lastFile = file;
      boardView = true;
    }
  });
  const showBoard = $derived(isKanban && boardView);

  // No live editor (no file, or kanban board showing) -> clear the bridges
  // so screenshot routing falls back to the daily note and follow-mode's
  // scroll button no-ops
  $effect(() => {
    if (!file || showBoard) {
      editorBridge.insertAtCursor = null;
      editorBridge.scrollToEnd = null;
    }
  });

  // Each open file gets its own <Editor> ({#key file} in the markup), so a
  // change of active file swaps the editor out. Runs BEFORE that swap, to
  // carry over the two things the old single editor used to keep:
  let editorHost = $state<HTMLDivElement>();
  $effect.pre(() => {
    void file; // the only trigger
    untrack(() => {
      // 1. Keyboard focus. If the outgoing editor had it (Ctrl+D for the daily
      //    note, Ctrl+click on a wikilink), give it to the incoming one once
      //    it exists, so typing carries on.
      if (editorHost?.contains(document.activeElement)) {
        void tick().then(() => {
          if (editorHost) EditorView.findFromDOM(editorHost)?.focus();
        });
      }
      // 2. The floating toolbar belongs to the outgoing editor's selection;
      //    the incoming editor reports its own.
      selectionInfo = null;
    });
  });

  function setMode(mode: ViewMode) {
    settingsStore.update({ viewMode: mode });
  }

  function cycleMode() {
    const order: ViewMode[] = ["source", "split", "preview"];
    const next = order[(order.indexOf(viewMode) + 1) % order.length];
    setMode(next);
  }

  function handleWindowKeydown(e: KeyboardEvent) {
    // Ctrl+Shift+E (plain Ctrl+E is taken by the inline-code formatting shortcut)
    if (isShortcut(e, "e", { shift: true })) {
      e.preventDefault();
      cycleMode();
    }
  }

  function changeNote(path: string, content: string) {
    // The store owns the auto-save timer, so a rename, delete or tab close
    // can settle the pending save instead of racing it
    vaultStore.updateContent(path, content);
    vaultStore.scheduleSave(path);
  }

  function handleChange(content: string) {
    if (file) changeNote(file.path, content);
  }

  function handleSave() {
    if (file) void vaultStore.saveNow(file.path);
  }

  async function handlePasteImage(blob: File): Promise<string | null> {
    if (!vaultStore.vault) return null;
    try {
      const { markdown } = await savePastedImage(
        blob,
        vaultStore.vault.path,
        attachmentDirAsOnDisk(vaultStore.tree, settingsStore.settings.attachmentFolder),
      );
      vaultStore.refreshTree();
      return markdown;
    } catch (e) {
      console.error("[editor] paste image failed:", e);
      void dialogStore.alert(`The picture could not be saved: ${e instanceof Error ? e.message : e}`);
      return null;
    }
  }
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<!-- Locked while another vault is being opened: what is typed then could not be saved any more (#191) -->
<div
  class="flex min-h-0 flex-1 flex-col"
  style="background-color: var(--bg-primary);"
  inert={vaultStore.handingOver}
>
  {#if file}
    <div
      class="flex items-center justify-end gap-2 px-3 py-1"
      style="background-color: var(--bg-secondary); border-bottom: 1px solid var(--border);"
    >
      <!-- Sticky notes are desktop windows; there's nothing to pop out on a phone -->
      {#if isTauri() && !isMobile()}
        <button
          class="mr-auto rounded px-2 py-0.5 text-xs"
          style="color: var(--text-secondary);"
          onclick={() => file && popOutSticky(file.path)}
          title="Pop out as desktop sticky note"
        >
          📌 Stick
        </button>
      {/if}
      {#if isKanban}
        <button
          class="rounded px-2 py-0.5 text-xs"
          style="color: {showBoard ? 'var(--accent)' : 'var(--text-secondary)'}; background-color: {showBoard ? 'var(--bg-surface)' : 'transparent'};"
          onclick={() => (boardView = true)}
          title="Kanban board view"
        >
          Board
        </button>
      {/if}
      {#each MODES as mode (mode.id)}
        <button
          class="rounded px-2 py-0.5 text-xs"
          style="color: {!showBoard && viewMode === mode.id ? 'var(--accent)' : 'var(--text-secondary)'}; background-color: {!showBoard && viewMode === mode.id ? 'var(--bg-surface)' : 'transparent'};"
          onclick={() => { boardView = false; setMode(mode.id); }}
          title="{mode.title} (Ctrl+Shift+E cycles)"
        >
          {mode.label}
        </button>
      {/each}
    </div>

    {#if isTranscription}
      <!-- Keyed so switching between two transcription notes remounts the bar
           (stopping the session) instead of silently retargeting live finals
           into the newly opened note. On the object, not its path: renaming
           the note does not end the recording (#221). -->
      {#key file}
        <TranscriptionBar {file} />
      {/key}
    {/if}

    {#if showBoard}
      <!-- One board per open file: what is typed on it goes into that note only (#225) -->
      {#key file}
        <KanbanBoard {file} onchange={changeNote} />
      {/key}
    {:else}
      <div class="flex min-h-0 flex-1 overflow-hidden">
        <div
          bind:this={editorHost}
          class="h-full overflow-hidden"
          style="width: {viewMode === 'split' ? '50%' : '100%'};"
        >
          <!-- One editor per open file (#91). Reusing a single CodeMirror view
               for every tab put each tab switch into its undo history, so
               Undo in the new tab brought back the previous tab's text and
               auto-save wrote it over this note. Keyed on the open-file
               OBJECT, not its path: a rename keeps the object, so it does
               not remount the editor mid-typing. -->
          {#key file}
            <Editor
              content={file.content}
              livePreview={viewMode === "preview"}
              resolveImage={(src) => resolveImageSrc(src, vaultStore.vault?.path ?? "")}
              onchange={handleChange}
              onsave={handleSave}
              onnavigate={(name) => vaultStore.navigateToNote(name)}
              onselectionchange={(info) => { selectionInfo = info; }}
              onformatready={(handler) => { formatHandler = handler; }}
              oninsertready={(handler) => { editorBridge.insertAtCursor = handler; }}
              onscrollready={(handler) => { editorBridge.scrollToEnd = handler; }}
              onpasteimage={handlePasteImage}
            />
          {/key}
        </div>

        {#if viewMode === "split"}
          <div
            class="h-full overflow-hidden"
            style="width: 50%; border-left: 1px solid var(--border);"
          >
            <MarkdownPreview content={file.content} />
          </div>
        {/if}
      </div>
      <FormattingToolbar {selectionInfo} onformat={formatHandler} />
    {/if}
  {:else}
    <div class="flex flex-1 items-center justify-center">
      <div class="text-center">
        <p class="mb-1 text-lg" style="color: var(--text-secondary);">No file open</p>
        <p class="text-xs" style="color: var(--text-secondary);">
          Select a file from the sidebar, or press Ctrl+Shift+F to search
        </p>
      </div>
    </div>
  {/if}
</div>

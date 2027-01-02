<script lang="ts">
  import { untrack } from "svelte";
  import { vaultStore } from "../stores/vault.svelte";
  import { settingsStore } from "../stores/settings.svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { deletedStore } from "../stores/deleted.svelte";
  import { linkIndex } from "../services/indexer";
  import { searchIndex } from "../services/search";
  import {
    CardCache,
    compareCards,
    estimateHeight,
    splitColumns,
    type NoteCard as Card,
  } from "../services/noteCards";
  import { collectFolders } from "../services/vaultTree";
  import { setFlag } from "../services/frontmatter";
  import { deleteQuestion, failedText, noteLabel } from "../services/deleted";
  import { basename, joinPath, noteStem } from "../services/paths";
  import {
    ALL_NOTES,
    filterCards,
    countLabels,
    filterTitle,
    type HomeFilter,
  } from "./homeFilter";
  import {
    chosenCards,
    containsAllWords,
    selectAllStep,
    shouldArchive,
    shouldPin,
    toggled,
  } from "./selection";
  import NoteCard from "./NoteCard.svelte";
  import SelectionBar from "./SelectionBar.svelte";
  import LabelsSheet from "./LabelsSheet.svelte";
  import Drawer from "./Drawer.svelte";
  import Icon from "./Icon.svelte";
  import PhotoPicker from "./PhotoPicker.svelte";

  let {
    onnew,
    onphoto,
    photoBusy = false,
    ondeleted,
    onsettings,
    onsync,
  }: {
    /** Start a new note (a checklist when true). Called inside the tap. */
    onnew: (checklist?: boolean) => void;
    /** A picture was taken or chosen with the 📷 button: start a note from it (#75). */
    onphoto: (file: File) => void;
    /** That note is being made: the button waits. */
    photoBusy?: boolean;
    /** Open Recently deleted (#174). */
    ondeleted: () => void;
    onsettings: () => void;
    /** Open Settings on its Sync screen. */
    onsync: () => void;
  } = $props();

  let photoPicker: PhotoPicker;

  /** Cards are rendered a page at a time; a large vault should not build 1,000 at once. */
  const PAGE = 60;

  let query = $state("");
  let filter = $state<HomeFilter>(ALL_NOTES);
  let drawerOpen = $state(false);
  let limit = $state(PAGE);
  /** The notes being selected, by path; null when none are (#174). */
  let selected = $state<ReadonlySet<string> | null>(null);
  /** The notes whose labels are being edited; null when that sheet is closed. */
  let labelsFor = $state<ReadonlySet<string> | null>(null);
  /** An action on the selection is under way: taps wait. */
  let busy = $state(false);

  // ------------------------------------------------------------------ data
  const cache = new CardCache();

  /** Every note as a card, newest first. None until the notes have been
   * read: the tree alone would give a card with a file name and "Empty
   * note" for every one of them (#165). */
  const cards = $derived.by(() => {
    void vaultStore.indexVersion; // linkIndex is not reactive on its own
    if (!vaultStore.indexed) return [];
    const notes = vaultStore.notes;
    const list = notes.map((note) => {
      // An open note's buffer is newer than the index
      const open = vaultStore.openFiles.find((f) => f.path === note.path);
      const content = open?.content ?? linkIndex.getContent(note.path) ?? "";
      return cache.get(note.path, content, note.modified);
    });
    cache.prune(new Set(notes.map((n) => n.path)));
    return list.sort(compareCards);
  });

  const templateDir = $derived(
    vaultStore.vault
      ? joinPath(vaultStore.vault.path, settingsStore.settings.templateFolder)
      : undefined,
  );

  const searchHits = $derived.by(() => {
    void vaultStore.indexVersion;
    return query.trim() ? searchIndex.searchPaths(query) : null;
  });

  const visible = $derived(filterCards(cards, filter, { templateDir, searchHits }));

  // Pinned notes float to the top, except where order means something else:
  // search results (by relevance) and the archive
  const sectioned = $derived(searchHits === null && filter.kind !== "archive");
  const pinned = $derived(sectioned ? visible.filter((c) => c.pinned) : []);
  const others = $derived(sectioned ? visible.filter((c) => !c.pinned) : visible);

  const pinnedColumns = $derived(splitColumns(pinned, estimateHeight));
  const otherColumns = $derived(splitColumns(others.slice(0, limit), estimateHeight));

  /** Labels in use on notes that are not archived, for the chip row and the drawer. */
  const labels = $derived(countLabels(filterCards(cards, ALL_NOTES, { templateDir })));
  const folders = $derived(collectFolders(vaultStore.tree));
  const title = $derived(filterTitle(filter));

  // A new view starts from the top with one page
  let scroller: HTMLDivElement;
  $effect(() => {
    void filter;
    void query;
    untrack(() => {
      limit = PAGE;
      if (scroller) scroller.scrollTop = 0;
    });
  });

  // Next page when the end of the list comes into view
  let sentinel = $state<HTMLDivElement | null>(null);
  $effect(() => {
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) limit += PAGE;
      },
      { root: scroller, rootMargin: "600px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  });

  // --------------------------------------------------------------- actions
  function open(card: Card) {
    void vaultStore.openOnly(card.path, basename(card.path));
  }

  function setFilter(next: HomeFilter) {
    filter = next;
    drawerOpen = false;
  }

  function toggleLabel(tag: string) {
    filter = filter.kind === "label" && filter.tag === tag ? ALL_NOTES : { kind: "label", tag };
  }

  // ------------------------------------------------------------- selecting
  // Press and hold selects a card, further taps add to it or take away
  // (#174). The view stands still meanwhile: search, labels and the menu are
  // switched off, so every selected note is one the view shows.

  /** The selected notes that are (still) in the view, in its order. */
  const chosen = $derived(selected ? chosenCards(visible, selected) : []);
  const chosenPaths = $derived(chosen.map((card) => card.path));
  /** Kept apart from the selection: with one label on the screen, taking it
   * off a note takes the note out of the view, and the sheet must stay open
   * for a second thought. */
  const labelPaths = $derived(
    labelsFor ? chosenCards(cards, labelsFor).map((card) => card.path) : [],
  );
  const everything = $derived(
    selected ? selectAllStep(visible, selected, searchHits === null ? null : hasTheWords) : null,
  );

  /** The search also lists near matches; this note really has what was typed. */
  function hasTheWords(card: Card): boolean {
    return containsAllWords(`${noteStem(card.path)}\n${linkIndex.getContent(card.path) ?? ""}`, query);
  }

  function stopSelecting() {
    selected = null;
  }

  // A note that left the view (archived, or deleted on another device) leaves
  // the selection for good: coming back must not make it selected again. With
  // nothing left, selecting ends
  $effect(() => {
    if (!selected || (chosen.length > 0 && chosen.length === selected.size)) return;
    const left = chosenPaths;
    untrack(() => (selected = left.length > 0 ? new Set(left) : null));
  });

  function tap(card: Card) {
    if (!selected) open(card);
    else if (!busy) selected = toggled(selected, card.path);
  }

  function hold(card: Card) {
    if (!busy) selected = new Set([...(selected ?? []), card.path]);
  }

  /** Run an action on the selection. What it could not do stays selected, and is said. */
  async function act(kind: "delete" | "change", action: () => Promise<string[]>) {
    if (busy) return;
    busy = true;
    let failed: string[];
    try {
      failed = await action();
    } finally {
      busy = false;
    }
    if (failed.length === 0) return stopSelecting();
    selected = new Set(failed);
    await dialogStore.alert(failedText(kind, failed.length));
  }

  function setOnChosen(key: "pinned" | "archived", on: boolean) {
    const paths = chosenPaths;
    void act("change", async () => (await vaultStore.editNotes(paths, (c) => setFlag(c, key, on))).failed);
  }

  async function removeChosen() {
    // The notes the question is about, less any that go by themselves while it is up
    const asked = new Set(chosenPaths);
    if (!(await dialogStore.confirm(deleteQuestion(chosen.map(noteLabel))))) return;
    const paths = cards.map((card) => card.path).filter((path) => asked.has(path));
    await act("delete", () => deletedStore.deleteNotes(paths));
  }

  function handleKeydown(e: KeyboardEvent) {
    // A sheet or a question on top has the first word
    if (e.key === "Escape" && !labelsFor && !dialogStore.current) stopSelecting();
  }
</script>

{#snippet grid(columns: Card[][])}
  <div class="grid">
    {#each columns as column}
      <div class="grid-column">
        {#each column as card (card.path)}
          <NoteCard {card} selected={selected?.has(card.path)} ontap={tap} onhold={hold} />
        {/each}
      </div>
    {/each}
  </div>
{/snippet}

<svelte:window onkeydown={selected ? handleKeydown : undefined} />

<div class="m-screen">
  {#if selected}
    <!-- As tall as the search bar it replaces: the grid does not move -->
    <header class="m-bar">
      <button type="button" class="m-icon-btn" aria-label="Stop selecting" disabled={busy} onclick={stopSelecting}>
        <Icon name="close" />
      </button>
      <span class="selected-count" role="status" data-testid="selected-count">{chosen.length} selected</span>
      {#if everything?.label}
        <button
          type="button"
          class="select-all"
          disabled={busy}
          onclick={() => (selected = everything.next)}
        >
          {everything.label}
        </button>
      {/if}
    </header>
  {:else}
    <header class="m-bar">
      <button type="button" class="m-icon-btn" aria-label="Menu" onclick={() => (drawerOpen = true)}>
        <Icon name="menu" />
      </button>
      <div class="search">
        <Icon name="search" size={18} />
        <input
          type="search"
          bind:value={query}
          placeholder={title ? `Search in ${title}` : "Search your notes"}
          aria-label="Search notes"
          autocapitalize="off"
          autocomplete="off"
          autocorrect="off"
          spellcheck="false"
          enterkeyhint="search"
          onkeydown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
        {#if query}
          <button type="button" class="search-clear" aria-label="Clear search" onclick={() => (query = "")}>
            <Icon name="close" size={18} />
          </button>
        {/if}
      </div>
    </header>
  {/if}

  {#if title}
    <div class="view-title" inert={!!selected}>
      <span class="view-name">{title}</span>
      <button type="button" class="view-clear" onclick={() => (filter = ALL_NOTES)}>
        All notes
      </button>
    </div>
  {/if}

  {#if labels.length > 0 && (filter.kind === "notes" || filter.kind === "label")}
    <div class="chips" role="group" aria-label="Labels" inert={!!selected}>
      {#each labels as label (label.tag)}
        {@const on = filter.kind === "label" && filter.tag === label.tag}
        <button
          type="button"
          class="chip"
          class:chip-on={on}
          aria-pressed={on}
          onclick={() => toggleLabel(label.tag)}
        >
          {label.tag}
        </button>
      {/each}
    </div>
  {/if}

  <div class="scroller" bind:this={scroller}>
    {#if !vaultStore.vault || !vaultStore.indexed}
      <p class="empty">Opening your notes…</p>
    {:else if visible.length === 0}
      <p class="empty">
        {#if searchHits !== null}
          No notes match "{query.trim()}".
        {:else if filter.kind === "archive"}
          Notes you archive appear here.
        {:else if filter.kind === "label"}
          No notes with this label.
        {:else if filter.kind === "folder"}
          No notes in this folder.
        {:else}
          Notes you add appear here.
        {/if}
      </p>
    {:else}
      {#if pinned.length > 0}
        <h2 class="section">Pinned</h2>
        {@render grid(pinnedColumns)}
        {#if others.length > 0}
          <h2 class="section">Others</h2>
        {/if}
      {/if}
      {@render grid(otherColumns)}
      {#if others.length > limit}
        <div class="sentinel" bind:this={sentinel}></div>
      {/if}
    {/if}
  </div>

  {#if selected}
    <SelectionBar
      pin={shouldPin(chosen)}
      archive={shouldArchive(chosen)}
      {busy}
      onpin={() => setOnChosen("pinned", shouldPin(chosen))}
      onarchive={() => setOnChosen("archived", shouldArchive(chosen))}
      onlabels={() => (labelsFor = new Set(chosenPaths))}
      ondelete={removeChosen}
    />
  {:else}
    <div class="bottom">
      <button type="button" class="take-note" disabled={photoBusy} onclick={() => onnew(false)}>
        <span role="status">{photoBusy ? "Adding photo…" : "Take a note…"}</span>
      </button>
      <button type="button" class="m-icon-btn" aria-label="New checklist" onclick={() => onnew(true)}>
        <Icon name="checklist" />
      </button>
      <!-- The picker opens first; the note is made only when a picture comes
           back, so cancelling leaves nothing behind -->
      <button
        type="button"
        class="m-icon-btn"
        aria-label="New note from a photo"
        disabled={photoBusy}
        onclick={() => photoPicker.open()}
      >
        <Icon name="camera" />
      </button>
      <PhotoPicker bind:this={photoPicker} onpick={onphoto} />
    </div>
    <button type="button" class="fab" aria-label="New note" onclick={() => onnew(false)}>
      <Icon name="plus" size={26} />
    </button>
  {/if}

  <Drawer
    open={drawerOpen}
    {filter}
    {labels}
    {folders}
    onfilter={setFilter}
    ondeleted={() => {
      drawerOpen = false;
      ondeleted();
    }}
    onsettings={() => {
      drawerOpen = false;
      onsettings();
    }}
    onsync={() => {
      drawerOpen = false;
      onsync();
    }}
    onclose={() => (drawerOpen = false)}
  />

  <LabelsSheet paths={labelPaths} open={labelsFor !== null} onclose={() => (labelsFor = null)} />
</div>

<style>
  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1;
    min-width: 0;
    height: 40px;
    margin-right: 6px;
    padding: 0 6px 0 12px;
    border-radius: 20px;
    background: var(--bg-surface);
    border: 1px solid var(--border);
    color: var(--text-secondary);
  }
  .search input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: none;
    background: transparent;
    color: var(--text-primary);
    /* 16px: anything smaller makes iOS zoom the page on focus */
    font-size: 16px;
    font-family: var(--font-ui);
    outline: none;
    -webkit-appearance: none;
    appearance: none;
  }
  .search input::-webkit-search-cancel-button {
    display: none;
  }
  .search-clear {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    flex-shrink: 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: var(--text-secondary);
  }

  .selected-count {
    flex: 1;
    min-width: 0;
    padding: 0 6px;
    font-family: var(--font-heading);
    font-size: 18px;
    font-weight: 600;
  }
  .select-all {
    flex-shrink: 0;
    height: 44px;
    padding: 0 12px;
    border: none;
    background: transparent;
    color: var(--accent);
    font-size: 15px;
  }
  .select-all:disabled {
    opacity: 0.4;
  }
  /* Switched off while selecting: the view must not change under the selection */
  .view-title[inert],
  .chips[inert] {
    opacity: 0.45;
  }

  .view-title {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    flex-shrink: 0;
    padding: 10px calc(16px + env(safe-area-inset-right)) 2px calc(16px + env(safe-area-inset-left));
  }
  .view-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-heading);
    font-size: 18px;
    font-weight: 600;
    color: var(--heading-2);
  }
  .view-clear {
    flex-shrink: 0;
    padding: 6px 0 6px 10px;
    border: none;
    background: transparent;
    color: var(--accent);
    font-size: 14px;
  }

  .chips {
    display: flex;
    gap: 8px;
    flex-shrink: 0;
    overflow-x: auto;
    overscroll-behavior: contain;
    scrollbar-width: none;
    padding: 10px calc(12px + env(safe-area-inset-right)) 2px calc(12px + env(safe-area-inset-left));
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  .chip {
    flex-shrink: 0;
    height: 32px;
    padding: 0 14px;
    border: 1px solid var(--border-strong);
    border-radius: 16px;
    background: transparent;
    color: var(--text-secondary);
    font-size: 14px;
    font-family: var(--font-ui);
    white-space: nowrap;
  }
  .chip-on {
    background: var(--tag-bg);
    border-color: var(--accent);
    color: var(--tag-color);
  }

  .scroller {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    /* Clear of the FAB */
    padding: 4px calc(10px + env(safe-area-inset-right)) 36px calc(10px + env(safe-area-inset-left));
  }

  .section {
    margin: 12px 6px 8px;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--text-secondary);
  }

  .grid {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin-top: 8px;
  }
  .grid-column {
    display: flex;
    flex-direction: column;
    gap: 8px;
    flex: 1;
    /* Without this a long unbroken word widens one column */
    min-width: 0;
  }

  .sentinel {
    height: 1px;
  }

  .empty {
    margin: 22vh 24px 0;
    text-align: center;
    font-size: 15px;
    color: var(--text-secondary);
  }

  .bottom {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 2px;
    /* Right side stays clear for the FAB */
    padding: 4px calc(84px + env(safe-area-inset-right)) max(4px, env(safe-area-inset-bottom))
      calc(6px + env(safe-area-inset-left));
    background: var(--bg-secondary);
    border-top: 1px solid var(--border);
  }
  :global(html.kb-open) .bottom {
    padding-bottom: 4px;
  }
  .take-note {
    flex: 1;
    min-width: 0;
    height: 44px;
    padding: 0 12px;
    border: none;
    background: transparent;
    color: var(--text-secondary);
    font-size: 16px;
    font-family: var(--font-ui);
    text-align: left;
  }

  .fab {
    position: absolute;
    right: calc(16px + env(safe-area-inset-right));
    bottom: calc(18px + env(safe-area-inset-bottom));
    display: flex;
    align-items: center;
    justify-content: center;
    width: 56px;
    height: 56px;
    border: none;
    border-radius: 18px;
    background: var(--accent);
    color: var(--bg-primary);
    box-shadow: var(--shadow-lg);
  }
  :global(html.kb-open) .fab {
    bottom: 18px;
  }
  .fab:active {
    background: var(--accent-hover);
  }
</style>

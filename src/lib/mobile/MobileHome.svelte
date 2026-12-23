<script lang="ts">
  import { untrack } from "svelte";
  import { vaultStore } from "../stores/vault.svelte";
  import { settingsStore } from "../stores/settings.svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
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
  import { setFlag, isPinned, isArchived } from "../services/frontmatter";
  import { basename, joinPath } from "../services/paths";
  import {
    ALL_NOTES,
    filterCards,
    countLabels,
    filterTitle,
    type HomeFilter,
  } from "./homeFilter";
  import NoteCard from "./NoteCard.svelte";
  import BottomSheet from "./BottomSheet.svelte";
  import LabelsSheet from "./LabelsSheet.svelte";
  import Drawer from "./Drawer.svelte";
  import Icon from "./Icon.svelte";
  import PhotoPicker from "./PhotoPicker.svelte";

  let {
    onnew,
    onphoto,
    photoBusy = false,
    onsettings,
  }: {
    /** Start a new note (a checklist when true). Called inside the tap. */
    onnew: (checklist?: boolean) => void;
    /** A picture was taken or chosen with the 📷 button: start a note from it (#75). */
    onphoto: (file: File) => void;
    /** That note is being made: the button waits. */
    photoBusy?: boolean;
    onsettings: () => void;
  } = $props();

  let photoPicker: PhotoPicker;

  /** Cards are rendered a page at a time; a large vault should not build 1,000 at once. */
  const PAGE = 60;

  let query = $state("");
  let filter = $state<HomeFilter>(ALL_NOTES);
  let drawerOpen = $state(false);
  let limit = $state(PAGE);
  /** The card whose long-press menu is open. */
  let menuCard = $state<Card | null>(null);
  let labelsPath = $state<string | null>(null);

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

  function togglePin(card: Card) {
    menuCard = null;
    void vaultStore.editNote(card.path, (c) => setFlag(c, "pinned", !isPinned(c)));
  }

  function toggleArchive(card: Card) {
    menuCard = null;
    void vaultStore.editNote(card.path, (c) => setFlag(c, "archived", !isArchived(c)));
  }

  function editLabels(card: Card) {
    menuCard = null;
    labelsPath = card.path;
  }

  async function remove(card: Card) {
    menuCard = null;
    const name = card.title || card.lines[0]?.text || "this note";
    if (await dialogStore.confirm(`Delete "${name}"?`)) {
      await vaultStore.deleteNote(card.path);
    }
  }
</script>

{#snippet grid(columns: Card[][])}
  <div class="grid">
    {#each columns as column}
      <div class="grid-column">
        {#each column as card (card.path)}
          <NoteCard {card} onopen={open} onmenu={(c) => (menuCard = c)} />
        {/each}
      </div>
    {/each}
  </div>
{/snippet}

<div class="m-screen">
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

  {#if title}
    <div class="view-title">
      <span class="view-name">{title}</span>
      <button type="button" class="view-clear" onclick={() => (filter = ALL_NOTES)}>
        All notes
      </button>
    </div>
  {/if}

  {#if labels.length > 0 && (filter.kind === "notes" || filter.kind === "label")}
    <div class="chips" role="group" aria-label="Labels">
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

  <Drawer
    open={drawerOpen}
    {filter}
    {labels}
    {folders}
    onfilter={setFilter}
    onsettings={() => {
      drawerOpen = false;
      onsettings();
    }}
    onclose={() => (drawerOpen = false)}
  />

  <BottomSheet
    open={menuCard !== null}
    onclose={() => (menuCard = null)}
    title={menuCard ? menuCard.title || menuCard.lines[0]?.text || "Empty note" : undefined}
  >
    {#if menuCard}
      {@const card = menuCard}
      <button type="button" class="sheet-row" onclick={() => togglePin(card)}>
        <Icon name="pin" filled={card.pinned} />
        <span class="sheet-row-text">{card.pinned ? "Unpin" : "Pin"}</span>
      </button>
      <button type="button" class="sheet-row" onclick={() => toggleArchive(card)}>
        <Icon name="archive" />
        <span class="sheet-row-text">{card.archived ? "Unarchive" : "Archive"}</span>
      </button>
      <button type="button" class="sheet-row" onclick={() => editLabels(card)}>
        <Icon name="label" /><span class="sheet-row-text">Labels</span>
      </button>
      <button type="button" class="sheet-row sheet-row-danger" onclick={() => remove(card)}>
        <Icon name="trash" /><span class="sheet-row-text">Delete</span>
      </button>
    {/if}
  </BottomSheet>

  <LabelsSheet path={labelsPath} open={labelsPath !== null} onclose={() => (labelsPath = null)} />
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

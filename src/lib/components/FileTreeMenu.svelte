<script lang="ts">
  /**
   * The menu of a right-click in the file list (#174): for one item, or for
   * all that are selected. It says what it is about, and closes with the next
   * click anywhere, or Esc.
   */
  import type { VaultEntry } from "../types";
  import { fileTreeStore } from "../stores/fileTree.svelte";
  import { deletedStore } from "../stores/deleted.svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { vaultStore } from "../stores/vault.svelte";
  import { nameEntries } from "../services/deleted";

  let {
    x,
    y,
    entries,
    selection,
    onclose,
    onmove,
  }: {
    x: number;
    y: number;
    entries: VaultEntry[];
    /** The menu is for what is selected, not for the one item under the mouse. */
    selection: boolean;
    onclose: () => void;
    onmove: (entries: VaultEntry[]) => void;
  } = $props();

  const [one] = $derived(entries);
  const what = $derived(selection ? ` ${nameEntries(entries)}` : "");

  async function newNote() {
    const folder = one.path;
    const name = await dialogStore.prompt("Note name:", "My note");
    if (!name?.trim()) return;
    await vaultStore.createNote(name.trim(), undefined, folder);
    fileTreeStore.reveal(folder); // shows the new note where it was created
  }

  /** Not below the edge of the window, where nobody can click it. */
  function keepInside(menu: HTMLElement) {
    const { right, bottom } = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(0, x - Math.max(0, right - window.innerWidth))}px`;
    menu.style.top = `${Math.max(0, y - Math.max(0, bottom - window.innerHeight))}px`;
  }
</script>

<!-- `click` comes after the menu's own buttons have had it; a second right-click opens another menu -->
<svelte:window
  onclick={onclose}
  onkeydowncapture={(e) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    onclose();
  }}
/>

<div
  {@attach keepInside}
  class="fixed z-50 max-w-[320px] min-w-[140px] rounded-md py-1 shadow-lg"
  style="left: {x}px; top: {y}px; background-color: var(--bg-surface); border: 1px solid var(--border);"
  data-testid="tree-menu"
>
  {#if !selection}
    {#if one.is_dir}
      <button class="item" onclick={newNote}>New note</button>
    {/if}
    <button class="item" onclick={() => (fileTreeStore.renaming = one.path)}>Rename</button>
  {/if}
  <button class="item" onclick={() => onmove(entries)}>Move{what} to…</button>
  <button class="item danger" onclick={() => deletedStore.deleteEntries(entries)}>Delete{what}</button>
</div>

<style>
  .item {
    display: block;
    width: 100%;
    padding: 6px 12px;
    overflow: hidden;
    color: var(--text-primary);
    font-size: 12px;
    text-align: left;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .item:hover {
    background: var(--accent-subtle);
  }
  .item.danger {
    color: var(--error, #ef4444);
  }
</style>

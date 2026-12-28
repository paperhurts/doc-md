<script lang="ts">
  import { untrack } from "svelte";
  import type { VaultEntry } from "../types";
  import { vaultStore } from "../stores/vault.svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { fileTreeStore } from "../stores/fileTree.svelte";
  import { dirname, joinPath } from "../services/paths";
  import { legalPath } from "../services/noteNames";
  import { isApple } from "../services/platform";
  import { clickMeaning } from "../services/treeSelection";
  import { entryIcon } from "../services/vaultTree";
  import FileTreeNode from "./FileTreeNode.svelte";

  let {
    entry,
    depth = 0,
    folderMarked = false,
    menuFor = null,
    onmenu,
    onselect,
  }: {
    entry: VaultEntry;
    depth?: number;
    /** A folder this is in is selected, and this with it. */
    folderMarked?: boolean;
    /** The item the open menu is about, if it is one that is not selected. */
    menuFor?: string | null;
    /** A right-click. `marked`: on something that is selected, itself or with its folder. */
    onmenu: (e: MouseEvent, entry: VaultEntry, marked: boolean) => void;
    /** Something was selected with a click. */
    onselect: () => void;
  } = $props();

  let renameCancelled = false;
  let renameValue = $state("");

  const expanded = $derived(entry.is_dir && fileTreeStore.open.has(entry.path));
  const marked = $derived(folderMarked || fileTreeStore.selected.has(entry.path));
  const renaming = $derived(fileTreeStore.renaming === entry.path);
  const isActive = $derived(vaultStore.activeFilePath === entry.path);
  const paddingLeft = $derived(`${depth * 16 + 8}px`);
  const background = $derived(
    marked ? "var(--tree-selected)" : isActive ? "var(--bg-surface)" : "transparent",
  );

  function handleClick(e: MouseEvent) {
    const meaning = clickMeaning(e, isApple());
    if (meaning === "toggle") fileTreeStore.toggle(entry.path);
    if (meaning === "range") fileTreeStore.extendTo(entry.path);
    if (meaning === "toggle" || meaning === "range") onselect();
    // The second half of a right-click with Ctrl on a Mac: it must not close the menu that the first half opened
    if (meaning === "nothing") e.stopPropagation();
    if (meaning !== "open") return;
    fileTreeStore.visit(entry.path);
    if (entry.is_dir) fileTreeStore.openOrClose(entry.path);
    else void vaultStore.openFile(entry.path, entry.name);
  }

  /** The text box for the new name, as it appears. Only then: the list may be read again while somebody types. */
  function startRename(input: HTMLInputElement) {
    const { name, is_dir } = untrack(() => entry);
    renameCancelled = false;
    renameValue = name;
    input.value = name;
    input.focus();
    // The name without its extension, for convenience
    const dot = is_dir ? -1 : name.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : name.length);
  }

  async function commitRename() {
    if (!renaming || renameCancelled) return;
    fileTreeStore.renaming = null;
    if (!renameValue.trim() || renameValue.trim() === entry.name) return;
    // What no file name can have is taken out (#202). It may lead into a folder
    const parts = legalPath(renameValue);
    if (parts.length === 0) {
      await dialogStore.alert(`Nothing can be called "${renameValue.trim()}".`);
      return;
    }
    if (parts.join("/") === entry.name) return;
    await vaultStore.renameNote(entry.path, joinPath(dirname(entry.path), ...parts));
  }

  function handleRenameKeydown(e: KeyboardEvent) {
    if (e.key === "Enter") void commitRename();
    if (e.key === "Escape") {
      renameCancelled = true;
      fileTreeStore.renaming = null;
      // This Esc was for the name, not for the selection
      e.stopPropagation();
    }
  }
</script>

<div>
  {#if renaming}
    <div class="flex items-center" style="padding-left: {paddingLeft};">
      <input
        {@attach startRename}
        bind:value={renameValue}
        onblur={commitRename}
        onkeydown={handleRenameKeydown}
        autocapitalize="off"
        autocomplete="off"
        autocorrect="off"
        spellcheck="false"
        class="w-full rounded px-1 py-0.5 text-sm outline-none"
        style="background-color: var(--bg-surface); color: var(--text-primary); border: 1px solid var(--accent);"
      />
    </div>
  {:else}
    <!-- The mouse down of a Shift-click would select text on its way -->
    <button
      class="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-sm select-none hover:opacity-90"
      style="padding-left: {paddingLeft}; color: {isActive ? 'var(--accent)' : 'var(--text-primary)'}; background-color: {background}; outline: {menuFor === entry.path ? '1px solid var(--accent)' : 'none'}; outline-offset: -1px;"
      aria-pressed={marked || undefined}
      aria-expanded={entry.is_dir ? expanded : undefined}
      onmousedown={(e) => e.shiftKey && e.preventDefault()}
      onclick={handleClick}
      oncontextmenu={(e) => onmenu(e, entry, marked)}
    >
      <span class="flex-shrink-0" style="font-size: 12px; width: 18px; text-align: center;">
        {entryIcon(entry.name, entry.is_dir, expanded)}
      </span>
      <span class="truncate">{entry.name}</span>
    </button>
  {/if}

  {#if expanded && entry.children}
    {#each entry.children as child (child.path)}
      <FileTreeNode entry={child} depth={depth + 1} folderMarked={marked} {menuFor} {onmenu} {onselect} />
    {/each}
  {/if}
</div>

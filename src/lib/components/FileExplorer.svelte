<script lang="ts">
  import type { VaultEntry } from "../types";
  import { vaultStore } from "../stores/vault.svelte";
  import { fileTreeStore } from "../stores/fileTree.svelte";
  import FileTreeMenu from "./FileTreeMenu.svelte";
  import FileTreeNode from "./FileTreeNode.svelte";
  import MoveDialog from "./MoveDialog.svelte";
  import TagsPanel from "./TagsPanel.svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { isMobile } from "../services/platform";

  let { ondeleted }: { ondeleted?: () => void } = $props();

  // Mobile has one fixed vault (the app's Documents folder) and no folder picker
  const canPickVault = !isMobile();

  let treeEl = $state<HTMLDivElement>();
  let menu = $state.raw<{ x: number; y: number; entries: VaultEntry[]; selection: boolean } | null>(null);
  let moving = $state.raw<VaultEntry[] | null>(null);

  $effect(() => fileTreeStore.follow(vaultStore.tree));

  /**
   * A right-click on something selected is about all that is selected; on
   * anything else about that one item, and so is one on the only selected row.
   */
  function openMenu(e: MouseEvent, entry: VaultEntry, marked: boolean) {
    e.preventDefault();
    const { chosen } = fileTreeStore;
    const selection = marked && !(chosen.length === 1 && chosen[0].path === entry.path);
    menu = { x: e.clientX, y: e.clientY, entries: selection ? chosen : [entry], selection };
  }

  async function openVault() {
    try {
      const selected = await open({ directory: true, multiple: false });
      if (selected) await switchTo(selected as string);
    } catch (e) {
      console.error("Failed to open vault:", e);
    }
  }

  async function switchTo(path: string) {
    const refusal = await vaultStore.openVault(path);
    if (refusal) await dialogStore.alert(refusal);
  }

  async function createNote() {
    const name = await dialogStore.prompt("Note name:", "My note");
    if (name) {
      await vaultStore.createNote(name);
    }
  }
</script>

<aside
  class="flex h-full flex-col overflow-hidden"
  style="width: 260px; background-color: var(--bg-secondary); border-right: 1px solid var(--border);"
>
  <div
    class="flex h-10 shrink-0 items-center justify-between px-3"
    style="border-bottom: 1px solid var(--border);"
  >
    <span class="truncate text-xs font-semibold uppercase tracking-wider" style="color: var(--text-secondary);">
      {vaultStore.vault?.name ?? (vaultStore.starting ? "" : "No Vault")}
    </span>
    <div class="flex items-center gap-1">
      {#if vaultStore.vault}
        <button
          class="rounded p-1 text-xs hover:opacity-80"
          style="color: var(--accent);"
          onclick={createNote}
          title="New note"
        >
          +
        </button>
      {/if}
      {#if canPickVault}
        <button
          class="rounded p-1 text-xs hover:opacity-80"
          style="color: var(--accent);"
          onclick={openVault}
          title="Open vault folder"
        >
          {vaultStore.vault ? "Switch" : "Open"}
        </button>
      {/if}
    </div>
  </div>

  <!-- It takes the keyboard when something is selected, so that Esc is heard: WebKit gives a clicked button none -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    bind:this={treeEl}
    class="flex-1 overflow-y-auto px-1 py-1 outline-none"
    tabindex="-1"
    onkeydown={(e) => e.key === "Escape" && fileTreeStore.clear()}
    data-testid="file-tree"
  >
    {#if vaultStore.vault && vaultStore.error}
      <div class="px-3 py-4 text-center" role="alert">
        <p class="mb-2 text-sm" style="color: var(--text-secondary);">{vaultStore.error}</p>
        {#if !vaultStore.listed}
          <button
            class="rounded px-3 py-1 text-sm"
            style="background-color: var(--accent); color: var(--bg-primary);"
            onclick={() => vaultStore.listAgain()}
          >
            Try again
          </button>
        {/if}
      </div>
    {/if}
    {#if !vaultStore.vault && vaultStore.starting}
      <p class="px-3 py-8 text-center text-sm" style="color: var(--text-secondary);">Opening your notes…</p>
    {:else if !vaultStore.vault}
      <div class="px-3 py-8 text-center">
        <p class="mb-2 text-sm" style="color: var(--text-secondary);">No vault open</p>
        {#if canPickVault}
          <button
            class="rounded px-3 py-1 text-sm"
            style="background-color: var(--accent); color: var(--bg-primary);"
            onclick={openVault}
          >
            Open Vault
          </button>
        {/if}
      </div>
    {:else if vaultStore.tree.length === 0 && !vaultStore.listed}
      {#if !vaultStore.error}
        <p class="px-3 py-8 text-center text-sm" style="color: var(--text-secondary);">Opening your notes…</p>
      {/if}
    {:else if vaultStore.tree.length === 0}
      <!-- Open but empty: a fresh phone vault on first launch, or a new folder -->
      <div class="px-3 py-8 text-center">
        <p class="mb-2 text-sm" style="color: var(--text-secondary);">No notes yet</p>
        <button
          class="rounded px-3 py-1 text-sm"
          style="background-color: var(--accent); color: var(--bg-primary);"
          onclick={createNote}
        >
          New note
        </button>
      </div>
    {:else}
      {#each vaultStore.tree as entry (entry.path)}
        <FileTreeNode
          {entry}
          menuFor={menu && !menu.selection ? menu.entries[0].path : null}
          onmenu={openMenu}
          onselect={() => treeEl?.focus({ preventScroll: true })}
        />
      {/each}
    {/if}
  </div>

  {#if vaultStore.vault && ondeleted}
    <button
      class="shrink-0 px-3 py-2 text-left text-xs hover:opacity-80"
      style="color: var(--text-secondary); border-top: 1px solid var(--border);"
      onclick={ondeleted}
    >
      🗑 Recently deleted
    </button>
  {/if}
  <TagsPanel />

  {#if menu}
    <!-- In here for the colours of the side bar. A second right-click opens a new one, in its own place -->
    {#key menu}
      <FileTreeMenu {...menu} onclose={() => (menu = null)} onmove={(entries) => (moving = entries)} />
    {/key}
  {/if}
</aside>

{#if moving}
  <MoveDialog entries={moving} onclose={() => (moving = null)} />
{/if}

<script lang="ts">
  import type { VaultEntry } from "../types";
  import { vaultStore } from "../stores/vault.svelte";
  import FileTreeNode from "./FileTreeNode.svelte";
  import TagsPanel from "./TagsPanel.svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { isMobile } from "../services/platform";

  // Mobile has one fixed vault (the app's Documents folder) and no folder picker
  const canPickVault = !isMobile();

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
      {vaultStore.vault?.name ?? "No Vault"}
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

  <div class="flex-1 overflow-y-auto px-1 py-1">
    {#if vaultStore.vault && vaultStore.error}
      {@const { path } = vaultStore.vault}
      <div class="px-3 py-4 text-center" role="alert">
        <p class="mb-2 text-sm" style="color: var(--text-secondary);">{vaultStore.error}</p>
        {#if !vaultStore.listed}
          <button
            class="rounded px-3 py-1 text-sm"
            style="background-color: var(--accent); color: var(--bg-primary);"
            onclick={() => switchTo(path)}
          >
            Try again
          </button>
        {/if}
      </div>
    {/if}
    {#if !vaultStore.vault}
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
        <FileTreeNode {entry} depth={0} />
      {/each}
    {/if}
  </div>

  <TagsPanel />
</aside>

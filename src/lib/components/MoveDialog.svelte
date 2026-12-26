<script lang="ts">
  /**
   * "Move to…" in the file list (#174): choose a folder of the vault. Nothing
   * is ever replaced; what could not be moved is named, with the reason.
   */
  import type { VaultEntry } from "../types";
  import { vaultStore } from "../stores/vault.svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { nameEntries, notDoneText } from "../services/deleted";
  import { rememberFocus } from "../services/focusReturn";
  import { hasPictures, matchingTargets, moveTargets, type MoveTarget } from "../services/treeSelection";

  let { entries, onclose }: { entries: VaultEntry[]; onclose: () => void } = $props();

  let typed = $state("");
  let highlighted = $state(0);
  let backdropEl: HTMLDivElement;
  let inputEl: HTMLInputElement;
  let listEl: HTMLDivElement;

  const targets = $derived(moveTargets(vaultStore.tree, vaultStore.vault?.path ?? "", entries));
  const shown = $derived(matchingTargets(targets, typed));

  // As in the command palette: what had focus is read first (#131, #147)
  $effect(() => {
    const giveFocusBack = rememberFocus();
    inputEl.focus();
    return () => giveFocusBack(backdropEl);
  });

  // Another list starts again from the top
  $effect(() => {
    void typed;
    highlighted = 0;
    listEl.scrollTop = 0;
  });

  async function moveTo(target: MoveTarget | undefined) {
    if (!target) return;
    // Before the window closes: what it was opened with goes with it
    const paths = entries.map((entry) => entry.path);
    onclose();
    const { failed } = await vaultStore.moveEntries(paths, target.path);
    if (failed.length > 0) await dialogStore.alert(notDoneText("moved", failed));
  }

  function step(by: number) {
    highlighted = Math.max(0, Math.min(highlighted + by, shown.length - 1));
    listEl.querySelectorAll("button")[highlighted]?.scrollIntoView({ block: "nearest" });
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") onclose();
    else if (e.key === "ArrowDown") step(1);
    else if (e.key === "ArrowUp") step(-1);
    // On a button, Enter presses that button
    else if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) void moveTo(shown[highlighted]);
    else return;
    e.preventDefault();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
<div
  bind:this={backdropEl}
  class="fixed inset-0 z-50 flex items-start justify-center px-4 pt-20"
  style="background: var(--modal-backdrop);"
  onclick={onclose}
  onkeydown={handleKeydown}
>
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div
    class="w-full max-w-lg shadow-2xl"
    style="background-color: var(--bg-secondary); border: 1px solid var(--border); border-radius: var(--radius-lg);"
    role="dialog"
    tabindex="-1"
    aria-modal="true"
    aria-label="Move to a folder"
    onclick={(e) => e.stopPropagation()}
  >
    <div class="p-3" style="border-bottom: 1px solid var(--border);">
      <p class="mb-2 truncate text-sm" style="color: var(--text-primary);">Move {nameEntries(entries)} to:</p>
      <input
        bind:this={inputEl}
        bind:value={typed}
        type="text"
        placeholder="Type to find a folder…"
        autocapitalize="off"
        autocomplete="off"
        autocorrect="off"
        spellcheck="false"
        class="w-full rounded px-3 py-2 text-sm outline-none"
        style="background-color: var(--bg-surface); color: var(--text-primary); border: 1px solid var(--border);"
      />
      {#if hasPictures(entries)}
        <p class="mt-2 text-xs" style="color: var(--text-secondary);" data-testid="move-pictures">
          There are pictures among them. Notes that show these pictures keep looking for them in the old place.
        </p>
      {/if}
    </div>
    <div class="max-h-72 scroll-py-1 overflow-y-auto p-1" bind:this={listEl}>
      {#each shown as target, i (target.path)}
        <button
          class="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-sm"
          style="color: var(--text-primary); background-color: {i === highlighted ? 'var(--bg-surface)' : 'transparent'};"
          onmouseenter={() => (highlighted = i)}
          onclick={() => moveTo(target)}
        >
          <span style="font-size: 12px;">📁</span>
          <span class="truncate">
            {#if target.folder}{target.folder}{:else}{vaultStore.vault?.name} (not in a folder){/if}
          </span>
        </button>
      {:else}
        <p class="px-3 py-4 text-center text-sm" style="color: var(--text-secondary);">
          {targets.length === 0 ? "There is no other folder." : "No folder with that name."}
        </p>
      {/each}
    </div>
  </div>
</div>

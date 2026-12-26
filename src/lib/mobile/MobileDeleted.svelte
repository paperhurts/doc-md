<script lang="ts">
  /**
   * Recently deleted (#174): the notes deleted in the last 30 days, here or
   * on another device, to put back or to delete for good. Opened from the menu.
   */
  import { onMount } from "svelte";
  import { deletedStore } from "../stores/deleted.svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { KEPT_DAYS, deletedWhen, describeDeleted, removeQuestion } from "../services/deleted";
  import { toggled } from "./selection";
  import Icon from "./Icon.svelte";

  let { onclose }: { onclose: () => void } = $props();

  let selected = $state<ReadonlySet<string>>(new Set());
  let busy = $state(false);

  onMount(() => void deletedStore.load());

  const rows = $derived(
    (deletedStore.notes ?? []).map((note) => ({
      id: note.id,
      ...describeDeleted(note),
      when: deletedWhen(note.deletedAt),
    })),
  );
  // Only what the list still has: a note may have gone meanwhile
  const chosen = $derived(rows.filter((row) => selected.has(row.id)).map((row) => row.id));

  async function run(action: (ids: string[]) => Promise<void>, ids: string[]) {
    busy = true;
    try {
      await action(ids);
    } finally {
      busy = false;
    }
  }

  function putBack() {
    void run((ids) => deletedStore.putBack(ids), chosen);
  }

  async function removeForGood() {
    // The notes the question is about
    const asked = chosen;
    if (!(await dialogStore.confirm(removeQuestion(asked.length)))) return;
    await run((ids) => deletedStore.removeForGood(ids), asked);
  }
</script>

<div class="m-screen deleted">
  <header class="m-bar">
    <button type="button" class="m-icon-btn" aria-label="Back" onclick={onclose}>
      <Icon name="back" />
    </button>
    <span class="deleted-title">Recently deleted</span>
    {#if chosen.length < rows.length}
      <button
        type="button"
        class="bar-action"
        disabled={busy}
        onclick={() => (selected = new Set(rows.map((row) => row.id)))}
      >
        Select all
      </button>
    {/if}
  </header>

  <div class="deleted-scroll">
    {#if deletedStore.unreadable}
      <p class="deleted-empty">The list could not be read. Settings → Debug log says why.</p>
    {:else if deletedStore.notes === null}
      <!-- Being read: a moment -->
    {:else if rows.length === 0}
      <p class="deleted-empty">Nothing here. Notes you delete, here or on another device, are kept on this phone for {KEPT_DAYS} days.</p>
    {:else}
      <p class="deleted-note">
        Kept on this phone for {KEPT_DAYS} days, then deleted for good. Tap the ones you want.
      </p>
      {#each rows as row (row.id)}
        {@const on = selected.has(row.id)}
        <button
          type="button"
          class="deleted-row"
          role="checkbox"
          aria-checked={on}
          disabled={busy}
          onclick={() => (selected = toggled(selected, row.id))}
        >
          <span class="deleted-check" class:on>
            {#if on}<Icon name="check" size={16} />{/if}
          </span>
          <span class="deleted-main">
            <span class="deleted-name">{row.title}</span>
            {#if row.line}<span class="deleted-line">{row.line}</span>{/if}
            <span class="deleted-when">{row.when}{row.folder ? ` · ${row.folder}` : ""}</span>
          </span>
        </button>
      {/each}
    {/if}
  </div>

  <div class="deleted-actions">
    <button type="button" disabled={busy || chosen.length === 0} onclick={putBack}>Put back</button>
    <button
      type="button"
      class="danger"
      disabled={busy || chosen.length === 0}
      onclick={removeForGood}
    >
      Delete for good
    </button>
  </div>
</div>

<style>
  .deleted {
    z-index: 20;
    background: var(--bg-primary);
  }
  .deleted-title {
    flex: 1;
    min-width: 0;
    padding: 0 6px;
    font-family: var(--font-heading);
    font-size: 18px;
    font-weight: 600;
  }
  .bar-action {
    flex-shrink: 0;
    height: 44px;
    padding: 0 12px;
    border: none;
    background: transparent;
    color: var(--accent);
    font-size: 15px;
  }

  .deleted-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0 env(safe-area-inset-right) 16px env(safe-area-inset-left);
  }
  .deleted-note {
    margin: 14px 20px 8px;
    font-size: 13px;
    line-height: 1.4;
    color: var(--text-secondary);
  }
  .deleted-empty {
    margin: 22vh 24px 0;
    text-align: center;
    font-size: 15px;
    line-height: 1.4;
    color: var(--text-secondary);
  }

  .deleted-row {
    display: flex;
    align-items: center;
    gap: 14px;
    width: 100%;
    min-height: 60px;
    padding: 10px 20px;
    border: none;
    border-bottom: 1px solid var(--border);
    background: transparent;
    color: var(--text-primary);
    font-family: var(--font-ui);
    text-align: left;
  }
  .deleted-row:active {
    background: var(--accent-subtle);
  }
  .deleted-check {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    flex-shrink: 0;
    border: 2px solid var(--border-strong);
    border-radius: 50%;
    color: var(--bg-primary);
  }
  .deleted-check.on {
    background: var(--accent);
    border-color: var(--accent);
  }
  .deleted-main {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    gap: 2px;
  }
  .deleted-name,
  .deleted-line,
  .deleted-when {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .deleted-name {
    font-size: 16px;
  }
  .deleted-line {
    font-size: 14px;
    color: var(--text-secondary);
  }
  .deleted-when {
    font-size: 12.5px;
    color: var(--text-secondary);
  }

  .deleted-actions {
    display: flex;
    flex-shrink: 0;
    gap: 8px;
    padding: 8px calc(12px + env(safe-area-inset-right)) max(8px, env(safe-area-inset-bottom))
      calc(12px + env(safe-area-inset-left));
    background: var(--bg-secondary);
    border-top: 1px solid var(--border);
  }
  .deleted-actions button {
    flex: 1;
    height: 44px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    background: var(--bg-surface);
    color: var(--accent);
    font-family: var(--font-ui);
    font-size: 15px;
    font-weight: 600;
  }
  /* A red edge, not red letters: those are hard to read in the light themes */
  .deleted-actions button.danger {
    border-color: var(--error, #ef4444);
    color: var(--text-primary);
  }
  .deleted-actions button:disabled {
    opacity: 0.4;
  }
</style>

<script lang="ts">
  /**
   * Recently deleted on the computer (#174): the notes, files and folders
   * deleted in the last 30 days, here or on another device, to put back or to
   * delete for good. The phone's is mobile/MobileDeleted.svelte.
   */
  import { deletedStore } from "../stores/deleted.svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { KEPT_DAYS, deletedWhen, describeItem, removeQuestion } from "../services/deleted";
  import { rememberFocus } from "../services/focusReturn";
  import { entryIcon } from "../services/vaultTree";
  import { toggled } from "../mobile/selection";

  let { onclose }: { onclose: () => void } = $props();

  let selected = $state.raw<ReadonlySet<string>>(new Set());
  let busy = $state(false);
  let backdropEl: HTMLDivElement;
  let panelEl: HTMLDivElement;

  $effect(() => {
    const giveFocusBack = rememberFocus();
    panelEl.focus({ preventScroll: true });
    void deletedStore.load();
    return () => giveFocusBack(backdropEl);
  });

  const rows = $derived(
    (deletedStore.notes ?? []).map((note) => ({
      id: note.id,
      icon: entryIcon(note.path, note.kind === "folder"),
      ...describeItem(note),
      when: deletedWhen(note.deletedAt),
    })),
  );
  // Only what the list still has: one may have gone meanwhile
  const chosen = $derived(rows.filter((row) => selected.has(row.id)).map((row) => row.id));

  async function run(action: (ids: string[]) => Promise<void>, ids: string[]) {
    busy = true;
    try {
      await action(ids);
    } finally {
      busy = false;
      // The button that was pressed is switched off now, and lets go of the keyboard
      if (!backdropEl?.contains(document.activeElement)) panelEl?.focus({ preventScroll: true });
    }
  }

  async function removeForGood() {
    // What the question is about
    const asked = chosen;
    const question = removeQuestion(asked.length, deletedStore.nounOf(asked));
    if (!(await dialogStore.confirm(question, { ok: "Delete for good" }))) return;
    await run((ids) => deletedStore.removeForGood(ids), asked);
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
<div
  bind:this={backdropEl}
  class="fixed inset-0 z-50 flex items-start justify-center px-4 pt-20"
  style="background: var(--modal-backdrop);"
  onclick={onclose}
  onkeydown={(e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    onclose();
  }}
  data-testid="recently-deleted"
>
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div
    bind:this={panelEl}
    class="flex max-h-[70vh] w-full max-w-lg flex-col shadow-2xl outline-none"
    style="background-color: var(--bg-secondary); border: 1px solid var(--border-strong); border-radius: var(--radius-lg);"
    role="dialog"
    tabindex="-1"
    aria-modal="true"
    aria-labelledby="deleted-title"
    onclick={(e) => e.stopPropagation()}
  >
    <div class="px-5 pt-4 pb-3" style="border-bottom: 1px solid var(--border);">
      <div class="flex items-center justify-between">
        <h2 id="deleted-title" class="text-sm font-semibold" style="color: var(--text-primary);">Recently deleted</h2>
        <button class="close" aria-label="Close" onclick={onclose}>✕</button>
      </div>
      <p class="mt-1 text-xs" style="color: var(--text-secondary);">
        Kept on this computer, outside your notes folder, for {KEPT_DAYS} days, then deleted for good.
      </p>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto p-1">
      {#if deletedStore.unreadable}
        <p class="empty">The list could not be read. Settings → Debug log says why.</p>
      {:else if deletedStore.notes === null}
        <!-- Being read: a moment -->
      {:else if rows.length === 0}
        <p class="empty">Nothing here. What you delete, and notes you delete on another device, are kept here.</p>
      {:else}
        {#each rows as row (row.id)}
          <label class="row">
            <input
              type="checkbox"
              checked={selected.has(row.id)}
              disabled={busy}
              onchange={() => (selected = toggled(selected, row.id))}
            />
            <span style="font-size: 12px;">{row.icon}</span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm" style="color: var(--text-primary);">{row.title}</span>
              {#if row.line}<span class="block truncate text-xs">{row.line}</span>{/if}
              <span class="block truncate text-xs">{row.when}{row.folder ? ` · ${row.folder}` : ""}</span>
            </span>
          </label>
        {/each}
      {/if}
    </div>

    <div class="flex items-center gap-2 px-5 py-3" style="border-top: 1px solid var(--border);">
      <button
        class="btn"
        disabled={busy || rows.length === 0}
        onclick={() => (selected = chosen.length === rows.length ? new Set() : new Set(rows.map((row) => row.id)))}
      >
        {rows.length > 0 && chosen.length === rows.length ? "Select none" : "Select all"}
      </button>
      <span class="flex-1"></span>
      <button class="btn danger" disabled={busy || chosen.length === 0} onclick={removeForGood}>Delete for good</button>
      <button
        class="btn primary"
        disabled={busy || chosen.length === 0}
        onclick={() => run((ids) => deletedStore.putBack(ids), chosen)}
      >
        Put back
      </button>
    </div>
  </div>
</div>

<style>
  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 16px;
    border-radius: var(--radius, 6px);
    color: var(--text-secondary);
    cursor: pointer;
  }
  .row:hover {
    background: var(--accent-subtle);
  }
  .empty {
    padding: 32px 24px;
    color: var(--text-secondary);
    font-size: 14px;
    text-align: center;
  }
  .close {
    padding: 0 6px;
    color: var(--text-secondary);
    font-size: 12px;
  }
  .btn {
    padding: 4px 12px;
    border: 1px solid var(--border);
    border-radius: 4px;
    color: var(--text-primary);
    font-size: 12px;
  }
  .btn.primary {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--bg-primary);
    font-weight: 600;
  }
  /* A red edge, not red letters: those are hard to read in the light themes */
  .btn.danger {
    border-color: var(--error, #ef4444);
  }
  .btn:disabled {
    opacity: 0.4;
  }
</style>

<script lang="ts">
  import type { FolderInfo } from "../services/vaultTree";
  import type { HomeFilter } from "./homeFilter";
  import { syncStore } from "../stores/sync.svelte";
  import Icon from "./Icon.svelte";

  let {
    open,
    filter,
    labels,
    folders,
    onfilter,
    ondeleted,
    onsettings,
    onsync,
    onclose,
  }: {
    open: boolean;
    filter: HomeFilter;
    labels: { tag: string; count: number }[];
    folders: FolderInfo[];
    onfilter: (filter: HomeFilter) => void;
    /** Open Recently deleted (#174). */
    ondeleted: () => void;
    onsettings: () => void;
    /** Open Settings on its Sync screen. */
    onsync: () => void;
    onclose: () => void;
  } = $props();

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") onclose();
  }
</script>

<svelte:window onkeydown={open ? handleKeydown : undefined} />

{#if open}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="drawer-backdrop" role="presentation" onclick={onclose}>
    <!-- An <aside> on purpose: themes restyle bare aside elements (the desktop sidebar) -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <aside class="drawer" aria-label="Menu" onclick={(e) => e.stopPropagation()}>
      <div class="drawer-brand"><span>doc-md</span></div>

      <nav class="drawer-scroll">
        <button
          type="button"
          class="sheet-row"
          class:drawer-on={filter.kind === "notes"}
          onclick={() => onfilter({ kind: "notes" })}
        >
          <Icon name="notes" /><span class="sheet-row-text">Notes</span>
        </button>
        <button
          type="button"
          class="sheet-row"
          class:drawer-on={filter.kind === "archive"}
          onclick={() => onfilter({ kind: "archive" })}
        >
          <Icon name="archive" /><span class="sheet-row-text">Archive</span>
        </button>
        <button type="button" class="sheet-row" onclick={ondeleted}>
          <Icon name="trash" /><span class="sheet-row-text">Recently deleted</span>
        </button>

        {#if labels.length > 0}
          <div class="drawer-heading"><span>Labels</span></div>
          {#each labels as label (label.tag)}
            <button
              type="button"
              class="sheet-row"
              class:drawer-on={filter.kind === "label" && filter.tag === label.tag}
              onclick={() => onfilter({ kind: "label", tag: label.tag })}
            >
              <Icon name="label" />
              <span class="sheet-row-text">{label.tag}</span>
              <span class="drawer-count">{label.count}</span>
            </button>
          {/each}
        {/if}

        {#if folders.length > 0}
          <div class="drawer-heading"><span>Folders</span></div>
          {#each folders as folder (folder.path)}
            <button
              type="button"
              class="sheet-row"
              class:drawer-on={filter.kind === "folder" && filter.path === folder.path}
              style="padding-left: {20 + folder.depth * 18}px;"
              onclick={() => onfilter({ kind: "folder", path: folder.path, name: folder.name })}
            >
              <Icon name="folder" />
              <span class="sheet-row-text">{folder.name}</span>
              <span class="drawer-count">{folder.notes}</span>
            </button>
          {/each}
        {/if}
      </nav>

      {#if syncStore.active}
        <button
          type="button"
          class="sheet-row drawer-sync"
          disabled={syncStore.syncing && !syncStore.question}
          onclick={() => (syncStore.question ? onsync() : syncStore.syncNow())}
        >
          <Icon name="sync" />
          <span class="drawer-sync-text">
            <span>{syncStore.question ? "Sync" : "Sync now"}</span>
            <span class="drawer-sync-status" data-tone={syncStore.summary.tone}>{syncStore.summary.label}</span>
          </span>
        </button>
      {/if}
      <button type="button" class="sheet-row drawer-settings" onclick={onsettings}>
        <Icon name="settings" /><span class="sheet-row-text">Settings</span>
      </button>
    </aside>
  </div>
{/if}

<style>
  .drawer-backdrop {
    position: absolute;
    inset: 0;
    z-index: 30;
    background: var(--modal-backdrop);
    animation: drawer-fade 0.15s ease-out;
  }

  .drawer {
    display: flex;
    flex-direction: column;
    width: min(82%, 320px);
    height: 100%;
    background: var(--bg-secondary);
    border-right: 1px solid var(--border-strong);
    box-shadow: var(--shadow-lg);
    padding: env(safe-area-inset-top) 0 env(safe-area-inset-bottom) env(safe-area-inset-left);
    animation: drawer-in 0.18s ease-out;
  }

  .drawer-brand {
    flex-shrink: 0;
    padding: 18px 20px 12px;
    font-family: var(--font-heading);
    font-size: 20px;
    font-weight: 700;
    color: var(--accent);
  }

  .drawer-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .drawer-heading {
    padding: 14px 20px 4px;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--text-secondary);
  }

  .drawer-count {
    margin-left: auto;
    font-size: 13px;
    color: var(--text-secondary);
  }

  /* The current view */
  .drawer :global(.sheet-row.drawer-on) {
    background: var(--accent-subtle);
    font-weight: 600;
  }

  .drawer-settings {
    flex-shrink: 0;
    border-top: 1px solid var(--border);
  }

  .drawer-sync {
    flex-shrink: 0;
    border-top: 1px solid var(--border);
  }
  .drawer-sync:disabled {
    opacity: 0.6;
  }
  /* Settings sits right under it: one divider between the two is enough */
  .drawer-sync + .drawer-settings {
    border-top: none;
  }
  .drawer-sync-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 1px;
  }
  .drawer-sync-status {
    font-size: 13px;
    color: var(--text-secondary);
  }
  .drawer-sync-status[data-tone="error"] {
    color: var(--error, #ef4444);
  }

  @keyframes drawer-in {
    from {
      transform: translateX(-24px);
      opacity: 0;
    }
    to {
      transform: translateX(0);
      opacity: 1;
    }
  }
  @keyframes drawer-fade {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }
</style>

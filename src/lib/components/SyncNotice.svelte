<script lang="ts">
  /**
   * What sync has to tell the user, wherever in the app they are. "Show" leads
   * to Settings → Sync. Used by both shells; it renders nothing when there is
   * nothing to say.
   *
   * - Files are missing here, and nothing syncs until the user has said
   *   whether they were deleted (#188). It stays for as long as that is so.
   * - A sync had to keep two versions of a note (#21): the same lines were
   *   different here and on GitHub, so neither version was chosen.
   */
  import { syncStore } from "../stores/sync.svelte";
  import { conflictNoticeText } from "../sync/describe";

  let { onshow }: { onshow: () => void } = $props();

  const text = $derived(conflictNoticeText(syncStore.notice.map((c) => c.path)));
</script>

{#if syncStore.question && !syncStore.answering}
  <div class="sync-notice" role="status" data-testid="sync-question-notice">
    <span class="sync-notice-text">Files are missing here. Nothing syncs until you choose what to do.</span>
    <button type="button" class="sync-notice-btn" onclick={onshow}>Show</button>
  </div>
{/if}
{#if text}
  <div class="sync-notice" role="status">
    <span class="sync-notice-text">{text}</span>
    <button
      type="button"
      class="sync-notice-btn"
      onclick={() => {
        syncStore.dismissNotice();
        onshow();
      }}
    >
      Show
    </button>
    <button
      type="button"
      class="sync-notice-btn sync-notice-close"
      aria-label="Dismiss"
      onclick={() => syncStore.dismissNotice()}
    >
      ×
    </button>
  </div>
{/if}

<style>
  .sync-notice {
    /* The strip it sits in (.m-notice in MobileApp.svelte) lets taps through */
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 8px 8px 14px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg, 10px);
    background: var(--bg-surface);
    color: var(--text-primary);
    box-shadow: var(--shadow-lg, 0 4px 16px rgb(0 0 0 / 0.25));
    font-size: 14px;
    line-height: 1.35;
  }
  .sync-notice-text {
    flex: 1;
    min-width: 0;
  }
  .sync-notice-btn {
    flex-shrink: 0;
    min-height: 36px;
    padding: 0 12px;
    border: none;
    border-radius: var(--radius, 6px);
    background: transparent;
    /* Not in the accent: on this background, not every theme's can be read */
    color: var(--text-primary);
    font-size: 14px;
    font-weight: 600;
    text-decoration: underline;
  }
  .sync-notice-close {
    padding: 0 10px;
    color: var(--text-secondary);
    font-size: 20px;
    font-weight: 400;
    line-height: 1;
    text-decoration: none;
  }
</style>

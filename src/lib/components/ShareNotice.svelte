<script lang="ts">
  /**
   * Shown on the phone's home screen after something shared from another app
   * could not be turned into a note (#76). The item is not lost: it was set
   * aside, and "Show" leads to Settings → Shared items, where it can be tried
   * again or deleted. Renders nothing when there is nothing to say.
   */
  import { shareInboxStore } from "../stores/shareInbox.svelte";
  import { shareNoticeText } from "../services/shareInboxText";

  let { onshow }: { onshow: () => void } = $props();

  const text = $derived(shareNoticeText(shareInboxStore.notice));
</script>

{#if text}
  <div class="share-notice" role="status">
    <span class="share-notice-text">{text}</span>
    <button
      type="button"
      class="share-notice-btn"
      onclick={() => {
        shareInboxStore.dismissNotice();
        onshow();
      }}
    >
      Show
    </button>
    <button
      type="button"
      class="share-notice-btn share-notice-close"
      aria-label="Dismiss"
      onclick={() => shareInboxStore.dismissNotice()}
    >
      ×
    </button>
  </div>
{/if}

<style>
  /* The look of the sync conflict notice (SyncNotice.svelte), which sits in the same place */
  .share-notice {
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
  .share-notice-text {
    flex: 1;
    min-width: 0;
  }
  .share-notice-btn {
    flex-shrink: 0;
    min-height: 36px;
    padding: 0 12px;
    border: none;
    border-radius: var(--radius, 6px);
    background: transparent;
    color: var(--accent);
    font-size: 14px;
    font-weight: 600;
  }
  .share-notice-close {
    padding: 0 10px;
    color: var(--text-secondary);
    font-size: 20px;
    font-weight: 400;
    line-height: 1;
  }
</style>

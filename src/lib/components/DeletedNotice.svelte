<script lang="ts">
  /**
   * "12 notes deleted · Undo", for a few seconds after a delete (#174): on
   * the phone's home screen, and in the corner of the computer's window. When
   * it is gone, they are still in Recently deleted. Renders nothing when there
   * is nothing to undo.
   */
  import { deletedStore } from "../stores/deleted.svelte";
  import { deletedNoticeText } from "../services/deleted";

  const text = $derived(deletedNoticeText(deletedStore.undoCount, deletedStore.undoNoun));
</script>

{#if text}
  <div class="deleted-notice" role="status">
    <span class="deleted-notice-text">{text}</span>
    <button type="button" class="deleted-notice-btn" onclick={() => deletedStore.undo()}>Undo</button>
  </div>
{/if}

<style>
  /* The look of the other notices in the same strip (ShareNotice.svelte) */
  .deleted-notice {
    /* The strip itself (.m-notice in MobileApp.svelte) lets taps through */
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px 6px 14px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg, 10px);
    background: var(--bg-surface);
    color: var(--text-primary);
    box-shadow: var(--shadow-lg, 0 4px 16px rgb(0 0 0 / 0.25));
    font-size: 14px;
    line-height: 1.35;
  }
  .deleted-notice-text {
    flex: 1;
    min-width: 0;
  }
  .deleted-notice-btn {
    flex-shrink: 0;
    min-height: 44px;
    padding: 0 16px;
    border: none;
    border-radius: var(--radius, 6px);
    background: transparent;
    color: var(--accent);
    font-size: 15px;
    font-weight: 600;
  }
</style>

<script lang="ts">
  /**
   * One quiet line on the phone's home screen while what other apps shared
   * is being turned into notes (#170): from the moment the app sees
   * something in the share inbox until its note is on the grid. At a start
   * that is the whole first read of the notes, and without the line a share
   * looked lost for that long.
   *
   * Nothing to tap, and it lets taps through to the grid under it. Renders
   * nothing when nothing is on its way. What could not be turned into a note
   * is the notice's business (`ShareNotice.svelte`).
   */
  import { shareInboxStore } from "../stores/shareInbox.svelte";
  import { shareIncomingText } from "../services/shareInboxText";

  const text = $derived(shareIncomingText(shareInboxStore.incoming));
</script>

{#if text}
  <div class="share-incoming" role="status">{text}</div>
{/if}

<style>
  .share-incoming {
    align-self: center;
    max-width: 100%;
    padding: 6px 14px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--bg-surface);
    color: var(--text-secondary);
    box-shadow: var(--shadow-lg, 0 4px 16px rgb(0 0 0 / 0.25));
    font-size: 13px;
    line-height: 1.35;
    pointer-events: none;
    /* Shown after a quarter of a second: a run that is over by then (a link,
       with the app already open) shows nothing, the note is simply there */
    animation: share-incoming-in 0.2s ease-out 0.25s both;
  }
  @keyframes share-incoming-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }
</style>

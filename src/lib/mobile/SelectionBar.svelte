<script lang="ts">
  /**
   * What can be done with the selected notes (#174). It takes the place of
   * the "Take a note…" bar on the home screen and is as tall, so the grid
   * does not move under the finger when selecting starts.
   */
  import Icon, { type IconName } from "./Icon.svelte";

  let {
    pin,
    archive,
    busy = false,
    onpin,
    onlabels,
    onarchive,
    ondelete,
  }: {
    /** The button pins (true) or unpins. */
    pin: boolean;
    /** The button archives (true) or takes out of the archive. */
    archive: boolean;
    /** An action is under way: the buttons wait. */
    busy?: boolean;
    onpin: () => void;
    onlabels: () => void;
    onarchive: () => void;
    ondelete: () => void;
  } = $props();
</script>

{#snippet action(icon: IconName, label: string, run: () => void, danger = false)}
  <button type="button" class="action" class:danger disabled={busy} onclick={run}>
    <Icon name={icon} size={20} />
    <span>{label}</span>
  </button>
{/snippet}

<div class="actions" role="toolbar" aria-label="Selected notes">
  {@render action("pin", pin ? "Pin" : "Unpin", onpin)}
  {@render action("label", "Labels", onlabels)}
  {@render action("archive", archive ? "Archive" : "Unarchive", onarchive)}
  {@render action("trash", "Delete", ondelete, true)}
</div>

<style>
  .actions {
    display: flex;
    flex-shrink: 0;
    /* The same height as .bottom in MobileHome */
    padding: 4px calc(6px + env(safe-area-inset-right)) max(4px, env(safe-area-inset-bottom))
      calc(6px + env(safe-area-inset-left));
    background: var(--bg-secondary);
    border-top: 1px solid var(--border);
  }
  .action {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    min-width: 0;
    height: 44px;
    padding: 0;
    border: none;
    border-radius: var(--radius-lg);
    background: transparent;
    color: var(--text-primary);
    font-family: var(--font-ui);
    font-size: 11.5px;
  }
  .action:active {
    background: var(--accent-subtle);
  }
  .action:disabled {
    opacity: 0.4;
  }
  /* The icon only: small red letters are hard to read in the light themes */
  .danger :global(svg) {
    color: var(--error, #ef4444);
  }
</style>

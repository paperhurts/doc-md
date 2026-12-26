<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    open,
    onclose,
    title,
    tall = false,
    children,
  }: {
    open: boolean;
    onclose: () => void;
    title?: string;
    /** As high as a sheet can be, however little is in it: for content that changes while it is used. */
    tall?: boolean;
    children: Snippet;
  } = $props();

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") onclose();
  }
</script>

<svelte:window onkeydown={open ? handleKeydown : undefined} />

{#if open}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="sheet-backdrop" role="presentation" onclick={onclose}>
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class={["sheet", { tall }]}
      role="dialog"
      aria-modal="true"
      aria-label={title ?? "Actions"}
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
    >
      <div class="sheet-grip"></div>
      {#if title}
        <p class="sheet-title">{title}</p>
      {/if}
      {@render children()}
    </div>
  </div>
{/if}

<style>
  .sheet-backdrop {
    position: absolute;
    inset: 0;
    z-index: 40;
    display: flex;
    align-items: flex-end;
    background: var(--modal-backdrop);
    animation: sheet-fade 0.15s ease-out;
  }

  .sheet {
    width: 100%;
    max-height: 82%;
    overflow-y: auto;
    overscroll-behavior: contain;
    background: var(--bg-secondary);
    border-top: 1px solid var(--border-strong);
    border-radius: 16px 16px 0 0;
    box-shadow: var(--shadow-lg);
    padding: 0 env(safe-area-inset-right) max(12px, env(safe-area-inset-bottom))
      env(safe-area-inset-left);
    animation: sheet-up 0.18s ease-out;
    outline: none;
  }
  .sheet.tall {
    height: 82%;
  }
  /* The keyboard already covers the home-indicator area */
  :global(html.kb-open) .sheet {
    padding-bottom: 12px;
  }

  .sheet-grip {
    width: 36px;
    height: 4px;
    margin: 8px auto 4px;
    border-radius: 2px;
    background: var(--border-strong);
  }

  .sheet-title {
    margin: 0;
    padding: 6px 20px 8px;
    font-size: 13px;
    color: var(--text-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  @keyframes sheet-up {
    from {
      transform: translateY(24px);
      opacity: 0;
    }
    to {
      transform: translateY(0);
      opacity: 1;
    }
  }
  @keyframes sheet-fade {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }
</style>

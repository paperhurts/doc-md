<script lang="ts">
  import { untrack } from "svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { rememberFocus } from "../services/focusReturn";
  import { isMobile } from "../services/platform";

  const req = $derived(dialogStore.current);
  let value = $state("");
  let inputEl = $state<HTMLInputElement | null>(null);
  let panelEl = $state<HTMLDivElement>();
  let backdropEl = $state<HTMLDivElement>();

  // Reset the input each time a new request becomes active
  $effect(() => {
    if (req) {
      value = req.initial ?? "";
      // The phone focuses a prompt's text box from a timer, as it was tested
      // there. The desktop does it in the effect below, at once.
      if (req.kind === "prompt" && isMobile()) {
        setTimeout(() => inputEl?.focus(), 30);
      }
    }
  });

  // A dialog takes keyboard focus while it is up, and gives it back to
  // whatever had it when it goes (#131). A prompt focuses its text box. A
  // confirm or an alert has no text box, so the dialog itself is focused:
  // without that, Enter and Esc never reached it, and typing went into the
  // note behind it. `req` is the only trigger; a queued request that takes
  // over runs this again.
  //
  // What had focus is read first, then the dialog is focused, in the same
  // effect and with no timer: the prompt's old 30 ms timer left the keyboard
  // in the note for that long (#147).
  //
  // Desktop only. On the phone a focus made outside a tap does not raise the
  // keyboard, so handing focus back to a note would leave it focused with no
  // keyboard; the phone keeps the behaviour it was tested with.
  $effect(() => {
    if (!req || isMobile()) return;
    const giveFocusBack = rememberFocus();
    const takesKeys = req.kind === "prompt" ? untrack(() => inputEl) : untrack(() => panelEl);
    takesKeys?.focus({ preventScroll: true });
    return () => giveFocusBack(backdropEl);
  });

  /** A careful question takes no yes in its first moment (`DialogRequest.careful`). */
  const CAREFUL_MS = 700;
  let tooEarly = $state(false);
  $effect.pre(() => {
    const careful = req?.careful ?? false;
    tooEarly = careful;
    if (!careful) return;
    const timer = setTimeout(() => (tooEarly = false), CAREFUL_MS);
    return () => clearTimeout(timer);
  });

  function ok() {
    dialogStore.submit(value.trim());
  }

  function handleKeydown(e: KeyboardEvent) {
    // On a button, Enter presses that button: "Cancel" must not mean OK
    if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      if (!req?.careful) ok();
    }
    if (e.key === "Escape") {
      e.preventDefault();
      dialogStore.cancel();
    }
  }
</script>

{#if req}
  <!-- Keys are handled HERE only. The text box must not bind handleKeydown as
       well: its keys bubble up to this element, so a second binding handles
       every key twice, and the second time answers the dialog that was
       waiting behind this one (#132). -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    bind:this={backdropEl}
    class="fixed inset-0 z-[60] flex items-start justify-center pt-32"
    style="background: var(--modal-backdrop);"
    onclick={() => dialogStore.cancel()}
    onkeydown={handleKeydown}
  >
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      bind:this={panelEl}
      tabindex="-1"
      class="w-full max-w-sm p-4 shadow-2xl outline-none"
      style="background-color: var(--bg-secondary); border: 1px solid var(--border-strong); border-radius: var(--radius-lg);"
      role="dialog"
      aria-modal="true"
      onclick={(e) => e.stopPropagation()}
    >
      <p class="mb-3 text-sm" style="color: var(--text-primary);">{req.title}</p>

      {#if req.kind === "prompt"}
        <input
          bind:this={inputEl}
          bind:value
          type="text"
          placeholder={req.placeholder}
          class="mb-3 w-full rounded px-3 py-2 text-sm outline-none"
          style="background-color: var(--bg-surface); color: var(--text-primary); border: 1px solid var(--accent);"
        />
      {/if}

      <div class="flex justify-end gap-2">
        {#if req.kind !== "alert"}
          <button
            class="rounded px-3 py-1 text-xs"
            style="color: var(--text-secondary); border: 1px solid var(--border);"
            onclick={() => dialogStore.cancel()}
          >
            Cancel
          </button>
        {/if}
        <button
          class="rounded px-3 py-1 text-xs font-semibold"
          style="color: var(--bg-primary); background-color: var(--accent); opacity: {tooEarly ? 0.4 : 1};"
          disabled={tooEarly}
          onclick={ok}
        >
          {req.ok ?? "OK"}
        </button>
      </div>
    </div>
  </div>
{/if}

<script lang="ts">
  import type { EditorCommand } from "../editor/toolbar";
  import Icon, { type IconName } from "./Icon.svelte";

  let {
    oncommand,
    onphoto,
    photoBusy = false,
  }: {
    oncommand: (command: EditorCommand) => void;
    /** The photo button was tapped. Called inside the tap, so a picker may open. */
    onphoto: () => void;
    /** A photo is being prepared: the button waits. */
    photoBusy?: boolean;
  } = $props();

  interface ToolbarButton {
    /** An editor command, or "photo", which is not about the text and goes to `onphoto`. */
    command: EditorCommand | "photo";
    title: string;
    text?: string;
    icon?: IconName;
    style?: string;
  }

  const BUTTONS: ToolbarButton[] = [
    { command: "checkbox", title: "Checklist item", icon: "checklist" },
    { command: "bullet", title: "Bullet", text: "•", style: "font-size: 24px;" },
    { command: "heading", title: "Heading", text: "H" },
    { command: "bold", title: "Bold", text: "B", style: "font-weight: 700;" },
    { command: "italic", title: "Italic", text: "I", style: "font-style: italic;" },
    { command: "link-note", title: "Link to a note", text: "[[", style: "font-family: var(--font-mono);" },
    { command: "tag", title: "Label", text: "#" },
    { command: "photo", title: "Add a photo", icon: "camera" },
    { command: "undo", title: "Undo", icon: "undo" },
    { command: "redo", title: "Redo", icon: "redo" },
  ];
</script>

<!--
  Buttons act on click but cancel mousedown: mousedown's default action moves
  focus, which would take it from the editor and drop the keyboard. (Not
  ontouchstart: Svelte registers it passive, so it could not cancel anything.)
-->
<div class="kb-toolbar" role="toolbar" aria-label="Formatting">
  <div class="kb-scroll">
    {#each BUTTONS as button (button.command)}
      <button
        type="button"
        class="kb-btn"
        style={button.style}
        aria-label={button.title}
        disabled={button.command === "photo" && photoBusy}
        onmousedown={(e) => e.preventDefault()}
        onclick={() => (button.command === "photo" ? onphoto() : oncommand(button.command))}
      >
        {#if button.icon}
          <Icon name={button.icon} size={20} />
        {:else}
          {button.text}
        {/if}
      </button>
    {/each}
  </div>
  <button
    type="button"
    class="kb-btn kb-hide"
    aria-label="Hide keyboard"
    onmousedown={(e) => e.preventDefault()}
    onclick={() => oncommand("blur")}
  >
    <Icon name="keyboard-hide" size={20} />
  </button>
</div>

<style>
  .kb-toolbar {
    display: flex;
    align-items: flex-start;
    flex-shrink: 0;
    background: var(--bg-secondary);
    border-top: 1px solid var(--border);
    /* With the on-screen keyboard up, the toolbar sits on it. Without one (a
       hardware keyboard, or the simulator) it is at the bottom of the screen
       and has to clear the home indicator. */
    padding: 0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
  }
  :global(html.kb-open) .kb-toolbar {
    padding-bottom: 0;
  }

  .kb-scroll {
    display: flex;
    flex: 1;
    min-width: 0;
    overflow-x: auto;
    overscroll-behavior: contain;
    scrollbar-width: none;
  }
  .kb-scroll::-webkit-scrollbar {
    display: none;
  }

  .kb-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    /* Ten buttons share the row; 34px is the widest that still fits them
       all on a 390px phone next to the hide button. Narrower phones scroll. */
    flex: 1 0 34px;
    min-width: 34px;
    height: 46px;
    padding: 0 4px;
    border: none;
    background: transparent;
    color: var(--text-primary);
    font-size: 17px;
    font-family: var(--font-ui);
  }
  .kb-btn:active {
    background: var(--accent-subtle);
    color: var(--accent);
  }
  .kb-btn:disabled {
    opacity: 0.35;
  }

  .kb-hide {
    flex: 0 0 44px;
    border-left: 1px solid var(--border);
    color: var(--text-secondary);
  }
</style>

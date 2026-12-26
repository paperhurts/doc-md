<script lang="ts">
  import { vaultStore } from "../stores/vault.svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { linkIndex } from "../services/indexer";
  import { cleanLabel } from "../services/frontmatter";
  import { failedText } from "../services/deleted";
  import { addLabel, labelChoices, labelToAdd, matchingLabels, removeLabel, type LabelChoice } from "./selection";
  import BottomSheet from "./BottomSheet.svelte";
  import Icon from "./Icon.svelte";

  let {
    paths,
    open,
    onclose,
  }: {
    /** The notes whose labels are being edited: one, or a selection (#174). */
    paths: string[];
    open: boolean;
    onclose: () => void;
  } = $props();

  /** What is typed in the box: it narrows the list, and can be added as a new label (#273). */
  let draft = $state("");
  let input = $state<HTMLInputElement>();
  /**
   * The box was used. From then on the sheet keeps its height: it stands on
   * the bottom edge, and with every label that drops out of the list the box
   * would move down, away from the finger.
   */
  let tall = $state(false);

  // Opened again, it starts with all of them
  $effect(() => {
    if (open) return;
    draft = "";
    tall = false;
  });

  /** Every label in the vault and the notes' own, and how many of the notes have each. */
  const labels = $derived.by((): LabelChoice[] => {
    void vaultStore.indexVersion; // linkIndex is not reactive on its own
    if (!open) return [];
    const notes = paths.map((path) => ({
      path,
      content:
        vaultStore.openFiles.find((f) => f.path === path)?.content ?? linkIndex.getContent(path) ?? "",
    }));
    return labelChoices(notes, Object.keys(linkIndex.getAllTags()));
  });
  const shown = $derived(matchingLabels(labels, draft));
  const choices = $derived(shown.filter((label) => !label.fixed));
  /** `#tags` typed in the text of every one of the notes. They belong to the
   * text, so they are shown but not editable here. */
  const inText = $derived(shown.filter((label) => label.fixed));

  const ARIA = { all: "true", some: "mixed", none: "false" } as const;

  async function change(edit: (content: string) => string) {
    const { failed } = await vaultStore.editNotes(paths, edit);
    if (failed.length > 0) await dialogStore.alert(failedText("change", failed.length));
  }

  /** On for all of them, unless all of them have it already: then off. */
  function toggle({ tag, state }: LabelChoice) {
    void change((content) => (state === "all" ? removeLabel(content, tag) : addLabel(content, tag)));
  }

  function add() {
    const tag = labelToAdd(labels, draft);
    draft = "";
    if (tag) void change((content) => addLabel(content, tag));
  }

  /**
   * The keyboard's done key. With labels in view that only contain what was
   * typed, it was typed to find one of them: the keyboard goes away, and no
   * label is made of half a word. The + button always adds.
   */
  function done() {
    const tag = labelToAdd(labels, draft);
    if (shown.length === 0 || labels.some((label) => label.tag === tag)) add();
    else input?.blur();
  }
</script>

<BottomSheet {open} {onclose} {tall} title="Labels">
  <form
    class="label-new"
    onsubmit={(e) => {
      e.preventDefault();
      done();
    }}
  >
    <input
      bind:this={input}
      bind:value={draft}
      type="text"
      onfocus={() => (tall = true)}
      placeholder="Find or add a label"
      aria-label="Find or add a label"
      autocapitalize="off"
      autocomplete="off"
      autocorrect="off"
      spellcheck="false"
      enterkeyhint="done"
    />
    <button type="button" class="m-icon-btn" aria-label="Add label" disabled={!cleanLabel(draft)} onclick={add}>
      <Icon name="plus" />
    </button>
  </form>

  {#each choices as label (label.tag)}
    <button
      type="button"
      class="sheet-row"
      role="checkbox"
      aria-checked={ARIA[label.state]}
      onclick={() => toggle(label)}
    >
      <span class="label-box" class:on={label.state !== "none"}>
        {#if label.state === "all"}
          <Icon name="check" size={16} />
        {:else if label.state === "some"}
          <Icon name="minus" size={16} />
        {/if}
      </span>
      <span class="sheet-row-text">{label.tag}</span>
    </button>
  {/each}

  {#each inText as { tag } (tag)}
    <div class="sheet-row label-fixed">
      <span class="label-box on"><Icon name="check" size={16} /></span>
      <span class="sheet-row-text">{tag}</span>
      <span class="label-note">#{tag} in the note text</span>
    </div>
  {/each}

  {#if labels.length === 0 && !draft.trim()}
    <p class="label-empty">No labels yet. Type one above, or write #label in a note.</p>
  {:else if shown.length === 0}
    <p class="label-empty" role="status">
      No label with “{draft.trim()}”.{#if cleanLabel(draft)}{" "}Tap + to add it.{/if}
    </p>
  {/if}
</BottomSheet>

<style>
  .label-new {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px 12px 8px 20px;
  }
  .label-new input {
    flex: 1;
    min-width: 0;
    height: 44px;
    padding: 0 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    background: var(--bg-surface);
    color: var(--text-primary);
    font-size: 16px;
    outline: none;
  }
  .label-new input:focus {
    border-color: var(--accent);
  }

  .label-box {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    flex-shrink: 0;
    border: 2px solid var(--border-strong);
    border-radius: 5px;
    color: var(--bg-primary);
  }
  .label-box.on {
    background: var(--accent);
    border-color: var(--accent);
  }

  .label-fixed {
    opacity: 0.6;
  }
  .label-note {
    margin-left: auto;
    font-size: 12px;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .label-empty {
    margin: 0;
    padding: 12px 20px 16px;
    font-size: 14px;
    color: var(--text-secondary);
  }
</style>

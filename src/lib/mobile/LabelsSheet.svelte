<script lang="ts">
  import { vaultStore } from "../stores/vault.svelte";
  import { linkIndex } from "../services/indexer";
  import { parseNote } from "../services/parser";
  import { getTags, setTags, cleanLabel } from "../services/frontmatter";
  import BottomSheet from "./BottomSheet.svelte";
  import Icon from "./Icon.svelte";

  let {
    path,
    open,
    onclose,
  }: {
    /** The note whose labels are being edited. */
    path: string | null;
    open: boolean;
    onclose: () => void;
  } = $props();

  let draft = $state("");

  const content = $derived.by(() => {
    void vaultStore.indexVersion; // linkIndex is not reactive on its own
    if (!path) return "";
    const openFile = vaultStore.openFiles.find((f) => f.path === path);
    return openFile?.content ?? linkIndex.getContent(path) ?? "";
  });

  /** Labels stored in the note's frontmatter: the ones this sheet can switch. */
  const own = $derived(getTags(content));
  /** `#tags` typed in the note's text. They belong to the text, so they are shown but not editable here. */
  const inText = $derived(
    path ? parseNote(content, path).tags.filter((t) => !own.includes(t)) : [],
  );
  /** Every label in the vault plus this note's own, minus the in-text ones. */
  const choices = $derived.by(() => {
    void vaultStore.indexVersion;
    const all = new Set([...Object.keys(linkIndex.getAllTags()), ...own]);
    return [...all].filter((t) => !inText.includes(t)).sort((a, b) => a.localeCompare(b));
  });

  async function save(next: string[]) {
    if (path) await vaultStore.editNote(path, (c) => setTags(c, next));
  }

  function toggle(tag: string) {
    void save(own.includes(tag) ? own.filter((t) => t !== tag) : [...own, tag]);
  }

  function add() {
    const tag = cleanLabel(draft);
    draft = "";
    if (tag && !own.includes(tag)) void save([...own, tag]);
  }
</script>

<BottomSheet {open} {onclose} title="Labels">
  <form
    class="label-new"
    onsubmit={(e) => {
      e.preventDefault();
      add();
    }}
  >
    <input
      bind:value={draft}
      type="text"
      placeholder="New label"
      aria-label="New label"
      autocapitalize="off"
      autocomplete="off"
      enterkeyhint="done"
    />
    <button type="submit" class="m-icon-btn" aria-label="Add label" disabled={!cleanLabel(draft)}>
      <Icon name="plus" />
    </button>
  </form>

  {#each choices as tag (tag)}
    {@const on = own.includes(tag)}
    <button type="button" class="sheet-row" role="checkbox" aria-checked={on} onclick={() => toggle(tag)}>
      <span class="label-box" class:on>
        {#if on}<Icon name="check" size={16} />{/if}
      </span>
      <span class="sheet-row-text">{tag}</span>
    </button>
  {/each}

  {#each inText as tag (tag)}
    <div class="sheet-row label-fixed">
      <span class="label-box on"><Icon name="check" size={16} /></span>
      <span class="sheet-row-text">{tag}</span>
      <span class="label-note">#{tag} in the note text</span>
    </div>
  {/each}

  {#if choices.length === 0 && inText.length === 0}
    <p class="label-empty">No labels yet. Type one above, or write #label in a note.</p>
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

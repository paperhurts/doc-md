<script lang="ts">
  /**
   * The question on both Sync screens when a large part of the synced files is
   * missing here (#188): bring them back, or delete them everywhere? Nothing
   * syncs until it is answered, or until the files are there again. The phone
   * and the computer share it, so that what is asked before files are deleted
   * or uploaded is the same on both.
   */
  import { tick } from "svelte";
  import { syncStore } from "../stores/sync.svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { vaultStore } from "../stores/vault.svelte";
  import { describeMissing, type MissingChoice } from "../sync/describe";
  import type { MissingAnswer } from "../sync/types";

  let {
    place,
    onfocuslost,
  }: {
    place: "computer" | "phone";
    /** The keyboard focus was in here, and has nothing left to be on: take it. */
    onfocuslost: () => void;
  } = $props();

  /** How many names are listed; the rest is a number. */
  const SHOWN = 5;

  const question = $derived(syncStore.question);
  const text = $derived(question && describeMissing(question, place));
  const id = $props.id();
  let card = $state<HTMLElement>();

  // The button that the user is on can go by itself: the files are back, or GitHub
  // has none of them any more. Before it goes: afterwards, nothing tells where the focus was
  $effect.pre(() => {
    if ((!question || !text?.remove) && card?.contains(document.activeElement)) {
      void tick().then(() => card?.contains(document.activeElement) || onfocuslost());
    }
  });

  /** The button has done its work, but another message may have come up behind the question: that one comes first. */
  let isFocusLost = $state(false);
  $effect(() => {
    if (!isFocusLost || dialogStore.current) return;
    isFocusLost = false;
    onfocuslost();
  });

  async function choose(kind: MissingAnswer["kind"], { confirm }: MissingChoice) {
    // What the user has in front of them now, and the vault it is about:
    // while they think it over, a pass may find something else
    const asked = question;
    const vault = syncStore.status.vaultId;
    if (!asked) return;
    const isSure = !confirm || (await dialogStore.confirm(confirm.text, { ok: confirm.ok, careful: true }));
    const isChosen = isSure && syncStore.status.vaultId === vault;
    const done = isChosen && syncStore.answerMissing(kind, asked);
    await tick(); // the dialog has given the focus back by then, if the button is still there
    if (isChosen || !syncStore.question) isFocusLost = true;
    await done;
  }
</script>

{#snippet names(title: string, paths: string[])}
  {#if paths.length}
    <div class="names">
      <div class="names-title">{title}</div>
      <ul>
        {#each paths.slice(0, SHOWN) as path (path)}<li>{path}</li>{/each}
        {#if paths.length > SHOWN}<li>and {paths.length - SHOWN} more</li>{/if}
      </ul>
    </div>
  {/if}
{/snippet}

{#snippet choiceButton(kind: MissingAnswer["kind"], choice: MissingChoice)}
  <div class="choice">
    <button
      type="button"
      class:danger={kind === "delete"}
      disabled={syncStore.answering !== null}
      aria-describedby="{id}-{kind}"
      onclick={() => choose(kind, choice)}
    >
      {choice.label}
    </button>
    <p id="{id}-{kind}">{choice.note}</p>
  </div>
{/snippet}

{#if question && text}
  <div
    bind:this={card}
    class="missing"
    class:phone={place === "phone"}
    role="group"
    aria-labelledby="{id}-title"
    data-testid="sync-missing"
  >
    <p class="title" id="{id}-title" role="alert">{text.headline}</p>
    {#if !syncStore.answering}<p>{text.body}</p>{/if}
    {#if place === "computer" && vaultStore.vault}
      <p class="folder">This folder: {vaultStore.vault.path}</p>
    {/if}
    {#if text.hint && !syncStore.answering}<p>{text.hint}</p>{/if}
    {@render names("Missing", question.missing)}
    {@render names(place === "phone" ? "Only on this phone" : "Only in this folder", question.onlyHere)}
    {@render names("Different here than on GitHub", question.changed)}
    {#if syncStore.answerProblem}<p class="problem" role="alert">{syncStore.answerProblem}</p>{/if}
    {@render choiceButton("restore", text.restore)}
    {#if text.remove}{@render choiceButton("delete", text.remove)}{/if}
  </div>
{/if}

<style>
  .missing {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px;
    border: 1px solid var(--error, #ef4444);
    border-radius: var(--radius);
    background: var(--bg-surface);
    color: var(--text-secondary);
    font-size: 12px;
    line-height: 1.45;
  }
  .missing p {
    margin: 0;
  }
  .title {
    color: var(--text-primary);
    font-size: 14px;
    font-weight: 600;
  }
  .folder,
  .names li {
    overflow-wrap: anywhere;
  }
  .names-title {
    color: var(--text-primary);
  }
  .names ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .problem {
    color: var(--error, #ef4444);
  }
  .choice {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .choice button {
    align-self: flex-start;
    padding: 4px 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--bg-primary);
    color: var(--text-primary);
    font-size: 12px;
    font-weight: 600;
  }
  .choice button:hover {
    opacity: 0.8;
  }
  .choice button.danger {
    color: var(--error, #ef4444);
  }
  .choice button:disabled {
    opacity: 0.45;
  }

  /* As large as everything else on the phone's Sync screen */
  .phone {
    margin: 0 12px 12px;
    gap: 12px;
    padding: 14px 16px;
    border-radius: var(--radius-lg);
    font-size: 14px;
  }
  .phone .title {
    font-size: 16px;
  }
  .phone .choice button {
    align-self: stretch;
    min-height: 46px;
    font-size: 16px;
  }
</style>

<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import {
    parseKanban,
    keepIds,
    serializeKanban,
    cardsOf,
    addCard,
    updateCard,
    deleteCard,
    moveCard,
    addColumn,
    renameColumn,
    deleteColumn,
    moveColumn,
    type KanbanBoard,
    type KanbanColumn,
  } from "../services/kanban";
  import { dialogStore } from "../stores/dialogs.svelte";
  import type { OpenFile } from "../stores/vault.svelte";

  let {
    file,
    onchange,
  }: {
    /** One board per open note, like the editor: see {#key file} in EditorPane. */
    file: OpenFile;
    onchange: (path: string, content: string) => void;
  } = $props();

  // Held here: when another note is opened, `file` is that note already while
  // this board goes away, and what was typed on it is still to be saved (#225)
  const note = untrack(() => file);

  let last: KanbanBoard | undefined;
  /**
   * The board as the note has it now. For whatever comes after a wait: once
   * this board goes away, the one below no longer follows the note, and
   * another device's text would be written over (#239, #246).
   */
  const read = () => (last = keepIds(parseKanban(note.content), last));
  const board = $derived.by(read);

  /** What is being typed, in the only text box that is open, and what it belongs to. */
  type Draft =
    | { kind: "card"; card: string; column: KanbanColumn; was: string }
    | { kind: "new card" | "title"; column: KanbanColumn; was: string }
    | { kind: "new column"; was: string };
  let draft = $state.raw<Draft | null>(null);
  let typed = $state("");
  const editingCard = $derived(draft?.kind === "card" ? draft.card : null);
  const newCardIn = $derived(draft?.kind === "new card" ? draft.column.id : null);
  const titleOf = $derived(draft?.kind === "title" ? draft.column.id : null);
  const addingColumn = $derived(draft?.kind === "new column");

  // Drag state
  let dragging = $state<string | null>(null);
  let dropTarget = $state<{ colIdx: number; cardIdx: number } | null>(null);

  function commit(next: KanbanBoard) {
    onchange(note.path, serializeKanban(next));
  }

  const columnAt = (id: string, on = board) => on.columns.findIndex((col) => col.id === id);
  const columnOfCard = (id: string, on = board) =>
    on.columns.findIndex((col) => cardsOf(col).some((card) => card.id === id));

  function begin(next: Draft) {
    settle();
    draft = next;
    typed = next.was;
  }

  function cancel() {
    draft = null;
    typed = "";
    note.typing = undefined;
  }

  /** Put what was typed on the board. Nothing happens the second time: a box that goes away reports `blur` too. */
  function settle() {
    const done = draft;
    const text = typed.trim();
    cancel();
    if (!done || text === done.was) return;
    const board = read();
    if (done.kind === "new column") {
      if (text) commit(addColumn(board, text));
      return;
    }
    const column = columnAt(done.column.id, board);
    if (done.kind === "title") {
      if (text && column !== -1) commit(renameColumn(board, column, text));
      return;
    }
    if (done.kind === "card") {
      const at = columnOfCard(done.card, board);
      if (at !== -1) {
        commit(text ? updateCard(board, at, done.card, { text }) : deleteCard(board, at, done.card));
        return;
      }
    }
    // A new card, or the text for one that somebody else deleted or reworded
    if (!text) return;
    if (column !== -1) commit(addCard(board, column, text));
    else commit(addCard(addColumn(board, done.column.title || "New"), board.columns.length, text));
  }

  // What the open box belongs to is gone from the board, and the box with it
  $effect(() => {
    if (!draft || draft.kind === "new column") return;
    if ((draft.kind === "card" ? columnOfCard(draft.card) : columnAt(draft.column.id)) === -1) untrack(settle);
  });
  // Until it is on the board, nobody else knows of this text
  $effect(() => {
    note.typing = draft && typed.trim() !== draft.was ? settle : undefined;
  });
  // The whole board goes away. Not every browser reports `blur` then. A moment
  // later: while it goes, `note` still shows what it was before
  onDestroy(() => queueMicrotask(settle));

  async function handleDeleteColumn({ id }: KanbanColumn) {
    let agreed = "";
    for (;;) {
      // Read again after each question: the column may have got another place,
      // or cards that nobody was asked about, or be gone (#246)
      const board = read();
      const at = columnAt(id, board);
      if (at === -1) return;
      const cards = cardsOf(board.columns[at]);
      const ids = cards.map((card) => card.id).join();
      if (ids === agreed) return commit(deleteColumn(board, at));
      if (!(await dialogStore.confirm(`Delete column "${board.columns[at].title}" and its ${cards.length} card(s)?`))) return;
      agreed = ids;
    }
  }

  function handleDrop(colIdx: number, cardIdx: number) {
    if (dragging) {
      commit(moveCard(board, columnOfCard(dragging), dragging, colIdx, cardIdx));
    }
    dragging = null;
    dropTarget = null;
  }

  function dropIndexForColumn(colIdx: number): number {
    return cardsOf(board.columns[colIdx]).length;
  }
</script>

<div
  class="flex h-full gap-3 overflow-x-auto p-4"
  style="background-color: var(--bg-primary);"
  data-testid="kanban-board"
>
  {#each board.columns as col, colIdx (col.id)}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="flex w-64 shrink-0 flex-col rounded-lg"
      style="background-color: var(--bg-secondary); border: 1px solid var(--border); max-height: 100%;"
      ondragover={(e) => {
        e.preventDefault();
        if (dropTarget?.colIdx !== colIdx) {
          dropTarget = { colIdx, cardIdx: dropIndexForColumn(colIdx) };
        }
      }}
      ondrop={(e) => {
        e.preventDefault();
        handleDrop(colIdx, dropTarget?.colIdx === colIdx ? dropTarget.cardIdx : dropIndexForColumn(colIdx));
      }}
    >
      <div
        class="flex items-center justify-between gap-1 px-3 py-2"
        style="border-bottom: 1px solid var(--border);"
      >
        <input
          class="min-w-0 flex-1 bg-transparent text-sm font-semibold outline-none"
          style="color: var(--text-primary);"
          value={titleOf === col.id ? typed : col.title}
          oninput={(e) => {
            const { value } = e.currentTarget;
            if (titleOf !== col.id) begin({ kind: "title", column: col, was: col.title });
            typed = value;
          }}
          onblur={settle}
          onkeydown={(e) => {
            if (e.key === "Enter") settle();
            if (e.key === "Escape") cancel();
          }}
          title="Rename column"
        />
        <span class="text-xs" style="color: var(--text-secondary);">
          {cardsOf(col).length}
        </span>
        <button
          class="rounded px-1 text-xs hover:opacity-80"
          style="color: var(--text-secondary);"
          onclick={() => commit(moveColumn(board, colIdx, colIdx - 1))}
          disabled={colIdx === 0}
          title="Move column left"
        >◀</button>
        <button
          class="rounded px-1 text-xs hover:opacity-80"
          style="color: var(--text-secondary);"
          onclick={() => commit(moveColumn(board, colIdx, colIdx + 1))}
          disabled={colIdx === board.columns.length - 1}
          title="Move column right"
        >▶</button>
        <button
          class="rounded px-1 text-xs hover:opacity-80"
          style="color: var(--text-secondary);"
          onclick={() => handleDeleteColumn(col)}
          title="Delete column"
        >✕</button>
      </div>

      <div class="flex flex-col gap-2 overflow-y-auto p-2">
        {#each cardsOf(col) as card, cardIdx (card.id)}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          {#if dropTarget?.colIdx === colIdx && dropTarget.cardIdx === cardIdx && dragging}
            <div class="h-1 rounded" style="background-color: var(--accent);"></div>
          {/if}
          <div
            class="group cursor-grab rounded p-2 text-sm"
            style="background-color: var(--bg-surface); border: 1px solid var(--border); color: var(--text-primary); opacity: {dragging === card.id ? 0.4 : 1};"
            draggable="true"
            data-testid="kanban-card"
            ondragstart={() => (dragging = card.id)}
            ondragend={() => { dragging = null; dropTarget = null; }}
            ondragover={(e) => {
              e.preventDefault();
              e.stopPropagation();
              dropTarget = { colIdx, cardIdx };
            }}
            ondrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              handleDrop(colIdx, cardIdx);
            }}
          >
            {#if editingCard === card.id}
              <!-- svelte-ignore a11y_autofocus -->
              <textarea
                class="w-full resize-none bg-transparent text-sm outline-none"
                style="color: var(--text-primary);"
                rows="2"
                autofocus
                bind:value={typed}
                onblur={settle}
                onkeydown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); settle(); }
                  if (e.key === "Escape") cancel();
                }}
              ></textarea>
            {:else}
              <div class="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={card.done}
                  style="accent-color: var(--accent); margin-top: 3px;"
                  onchange={() => commit(updateCard(board, colIdx, card.id, { done: !card.done }))}
                />
                <!-- svelte-ignore a11y_click_events_have_key_events -->
                <!-- svelte-ignore a11y_no_static_element_interactions -->
                <span
                  class="min-w-0 flex-1 break-words {card.done ? 'line-through opacity-60' : ''}"
                  ondblclick={() => begin({ kind: "card", card: card.id, column: col, was: card.text })}
                  title="Double-click to edit"
                >{card.text}</span>
                <button
                  class="invisible rounded px-1 text-xs group-hover:visible"
                  style="color: var(--text-secondary);"
                  onclick={() => commit(deleteCard(board, colIdx, card.id))}
                  title="Delete card"
                >✕</button>
              </div>
            {/if}
          </div>
        {/each}
        {#if dropTarget?.colIdx === colIdx && dropTarget.cardIdx >= cardsOf(col).length && dragging}
          <div class="h-1 rounded" style="background-color: var(--accent);"></div>
        {/if}

        {#if newCardIn === col.id}
          <!-- svelte-ignore a11y_autofocus -->
          <textarea
            class="w-full resize-none rounded p-2 text-sm outline-none"
            style="background-color: var(--bg-surface); border: 1px solid var(--accent); color: var(--text-primary);"
            rows="2"
            autofocus
            placeholder="Card text..."
            bind:value={typed}
            onblur={settle}
            onkeydown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); settle(); }
              if (e.key === "Escape") cancel();
            }}
          ></textarea>
        {:else}
          <button
            class="rounded p-1.5 text-left text-xs hover:opacity-80"
            style="color: var(--text-secondary);"
            onclick={() => begin({ kind: "new card", column: col, was: "" })}
          >
            + Add card
          </button>
        {/if}
      </div>
    </div>
  {/each}

  <div class="w-64 shrink-0">
    {#if addingColumn}
      <!-- svelte-ignore a11y_autofocus -->
      <input
        class="w-full rounded p-2 text-sm outline-none"
        style="background-color: var(--bg-surface); border: 1px solid var(--accent); color: var(--text-primary);"
        autofocus
        placeholder="Column title..."
        bind:value={typed}
        onblur={settle}
        onkeydown={(e) => {
          if (e.key === "Enter") settle();
          if (e.key === "Escape") cancel();
        }}
      />
    {:else}
      <button
        class="w-full rounded p-2 text-left text-sm hover:opacity-80"
        style="color: var(--text-secondary); border: 1px dashed var(--border);"
        onclick={() => begin({ kind: "new column", was: "" })}
      >
        + Add column
      </button>
    {/if}
  </div>
</div>

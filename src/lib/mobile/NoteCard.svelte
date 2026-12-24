<script lang="ts">
  import type { NoteCard } from "../services/noteCards";
  import { resolveImageSrc } from "../services/images";
  import { noteLabel } from "../services/deleted";
  import Icon from "./Icon.svelte";
  import { vaultStore } from "../stores/vault.svelte";

  let {
    card,
    selected,
    ontap,
    onhold,
  }: {
    card: NoteCard;
    /** While selecting: this card is one of them. Undefined when nothing is being selected. */
    selected?: boolean;
    ontap: (card: NoteCard) => void;
    /** Press and hold (or right-click in a desktop browser). */
    onhold: (card: NoteCard) => void;
  } = $props();

  const MAX_CHIPS = 3;
  const LONG_PRESS_MS = 500;
  /** How long a late timer waits for touches that are still on their way to the page. */
  const LATE_MS = 50;
  /** A finger that travels further than this is scrolling, not pressing. */
  const MOVE_TOLERANCE = 10;

  const image = $derived(
    card.image ? resolveImageSrc(card.image, vaultStore.vault?.path ?? "") : null,
  );
  const empty = $derived(!card.title && card.lines.length === 0 && !card.image);

  let pressTimer: ReturnType<typeof setTimeout> | undefined;
  /** Where and when the finger landed; `at` is the touch's own time, not when the page heard of it. */
  let pressStart = { x: 0, y: 0, at: 0 };
  /** Set when a long-press fired, so the click that follows the lift is ignored. */
  let longPressed = false;

  function cancelPress() {
    clearTimeout(pressTimer);
    pressTimer = undefined;
  }

  function handlePointerDown(e: PointerEvent) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    longPressed = false;
    pressStart = { x: e.clientX, y: e.clientY, at: e.timeStamp };
    cancelPress();
    pressTimer = setTimeout(timeIsUp, LONG_PRESS_MS);
  }

  /**
   * The half second is over. A page that was busy hears of that late, and
   * perhaps before it hears that the finger was lifted or moved long ago. So
   * then those get a moment to be heard first.
   */
  function timeIsUp() {
    if (performance.now() - pressStart.at > LONG_PRESS_MS + LATE_MS) pressTimer = setTimeout(heardHold, LATE_MS);
    else heardHold();
  }

  function heardHold() {
    cancelPress();
    longPressed = true;
    onhold(card);
  }

  /**
   * A page that is busy (a search through thousands of notes) hears of the
   * finger late, and of the lift right after it, before the timer is up. The
   * times of the two touches say how long it really was; without this look, a
   * hold would open the note.
   */
  function handlePointerUp(e: PointerEvent) {
    if (pressTimer && e.timeStamp - pressStart.at >= LONG_PRESS_MS && !travelled(e)) heardHold();
    else cancelPress();
  }

  function handlePointerMove(e: PointerEvent) {
    if (pressTimer && travelled(e)) cancelPress();
  }

  function travelled(e: PointerEvent): boolean {
    return Math.hypot(e.clientX - pressStart.x, e.clientY - pressStart.y) > MOVE_TOLERANCE;
  }

  function handleClick() {
    if (longPressed) {
      longPressed = false;
      return;
    }
    ontap(card);
  }

  function handleContextMenu(e: MouseEvent) {
    e.preventDefault();
    cancelPress();
    // A touch long-press was already heard; this is the mouse route
    if (!longPressed) onhold(card);
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      ontap(card);
    }
  }
</script>

<!-- All card text is rendered by interpolation, never as HTML: a note's
     content cannot inject markup into the grid. -->
<div
  class="card"
  class:card-pinned={card.pinned}
  class:card-selected={selected}
  role="button"
  tabindex="0"
  aria-label={noteLabel(card)}
  aria-pressed={selected}
  onpointerdown={handlePointerDown}
  onpointermove={handlePointerMove}
  onpointerup={handlePointerUp}
  onpointercancel={cancelPress}
  onpointerleave={cancelPress}
  onclick={handleClick}
  oncontextmenu={handleContextMenu}
  onkeydown={handleKeydown}
>
  {#if selected}
    <span class="card-check"><Icon name="check" size={16} /></span>
  {/if}

  {#if image}
    <img class="card-image" src={image} alt="" loading="lazy" draggable="false" />
  {/if}

  <div class="card-body">
    {#if card.title}
      <h3 class="card-title">{card.title}</h3>
    {/if}

    {#each card.lines as line}
      {#if line.kind === "task"}
        <div class="card-task" class:card-task-done={line.checked}>
          <span class="card-box" aria-hidden="true">{line.checked ? "☑" : "☐"}</span>
          <span class="card-task-text">{line.text}</span>
        </div>
      {:else}
        <p class="card-line">{line.text}</p>
      {/if}
    {/each}

    {#if card.more > 0}
      <p class="card-more">+ {card.more} more</p>
    {/if}

    {#if empty}
      <p class="card-more">Empty note</p>
    {/if}

    {#if card.tags.length > 0 || card.archived}
      <div class="card-chips">
        {#if card.archived}
          <span class="card-chip card-chip-quiet">Archived</span>
        {/if}
        {#each card.tags.slice(0, MAX_CHIPS) as tag}
          <span class="card-chip">{tag}</span>
        {/each}
        {#if card.tags.length > MAX_CHIPS}
          <span class="card-chip card-chip-quiet">+{card.tags.length - MAX_CHIPS}</span>
        {/if}
      </div>
    {/if}
  </div>
</div>

<style>
  .card {
    position: relative;
    display: block;
    overflow: hidden;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    background: var(--bg-surface);
    color: var(--text-primary);
    /* Long-press is ours: no text selection, no iOS callout, no image preview */
    -webkit-user-select: none;
    user-select: none;
    -webkit-touch-callout: none;
    touch-action: pan-y;
    outline: none;
  }
  .card:active {
    border-color: var(--accent);
  }
  .card:focus-visible {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-subtle);
  }

  /* Selected: a ring and a check mark that take no room, so nothing moves */
  .card-selected {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent);
  }
  .card-check {
    position: absolute;
    top: 6px;
    right: 6px;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--accent);
    color: var(--bg-primary);
  }

  .card-image {
    display: block;
    width: 100%;
    /* Fixed shape: the grid does not jump as photos load */
    aspect-ratio: 16 / 10;
    object-fit: cover;
    pointer-events: none;
    -webkit-touch-callout: none;
    background: var(--bg-secondary);
  }

  .card-body {
    padding: 10px 12px 11px;
  }

  .card-title {
    margin: 0 0 4px;
    font-family: var(--font-heading);
    font-size: 15px;
    font-weight: 600;
    line-height: 1.3;
    color: var(--heading-2);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }

  .card-line,
  .card-task-text {
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }

  .card-line {
    margin: 0;
    font-size: 13.5px;
    line-height: 1.4;
    color: var(--text-secondary);
  }

  .card-task {
    display: flex;
    gap: 6px;
    font-size: 13.5px;
    line-height: 1.4;
    color: var(--text-secondary);
  }
  .card-box {
    flex-shrink: 0;
  }
  .card-task-done .card-task-text {
    text-decoration: line-through;
    opacity: 0.65;
  }
  .card-task-done .card-box {
    opacity: 0.65;
  }

  .card-more {
    margin: 2px 0 0;
    font-size: 12.5px;
    color: var(--text-secondary);
    opacity: 0.75;
  }

  .card-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 8px;
  }
  .card-chip {
    max-width: 100%;
    padding: 1px 8px;
    border-radius: 999px;
    background: var(--tag-bg);
    color: var(--tag-color);
    font-size: 11.5px;
    line-height: 1.6;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .card-chip-quiet {
    background: transparent;
    border: 1px solid var(--border-strong);
    color: var(--text-secondary);
  }
</style>

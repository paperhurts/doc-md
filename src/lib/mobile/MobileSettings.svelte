<script lang="ts">
  import { version } from "../../../package.json";
  import { themeStore } from "../stores/theme.svelte";
  import { settingsStore } from "../stores/settings.svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { getDebugLog, debugLogText, clearDebugLog } from "../services/debugLog";
  import { syncStore } from "../stores/sync.svelte";
  import { shareInboxStore } from "../stores/shareInbox.svelte";
  import { vaultStore } from "../stores/vault.svelte";
  import { usedInstead } from "../services/vaultTree";
  import { discardQuestion, setAsideRowText, waitingRowText } from "../services/shareInboxText";
  import Icon from "./Icon.svelte";
  import MobileSync from "./MobileSync.svelte";

  let {
    onclose,
    startOnSync = false,
  }: {
    onclose: () => void;
    /** Open straight on the Sync screen (from the conflict notice or the menu). */
    startOnSync?: boolean;
  } = $props();

  let syncOpen = $state(startOnSync);

  let logOpen = $state(false);
  let logText = $state("");
  let logCount = $state(getDebugLog().length);
  let copied = $state(false);
  let logArea = $state<HTMLTextAreaElement | null>(null);

  function openLog() {
    logText = debugLogText();
    logCount = getDebugLog().length;
    copied = false;
    logOpen = true;
  }

  async function copyLog() {
    try {
      // Needs a secure context, which a dev build served over the LAN is not
      await navigator.clipboard.writeText(logText);
      copied = true;
    } catch {
      // Fallback: select it all, so iOS's own Copy is one tap away
      logArea?.focus();
      logArea?.select();
      copied = document.execCommand?.("copy") ?? false;
    }
  }

  async function clearLog() {
    if (!(await dialogStore.confirm("Clear the debug log?"))) return;
    clearDebugLog();
    logText = "";
    logCount = 0;
  }

  /** Delete what could not be turned into notes, after asking: there is no way back. */
  async function discardShared() {
    // The items the question is about: more may be set aside while it is up
    const asked = [...shareInboxStore.setAside];
    if (!(await dialogStore.confirm(discardQuestion(asked.length)))) return;
    await shareInboxStore.discard(asked);
  }

  /** Where new notes go, if not to the folder that is typed here (#264). */
  const notesInstead = $derived(usedInstead(vaultStore.tree, settingsStore.settings.quickNoteFolder));

  /** Keep the folder a plain vault-relative path: no leading slash, no "..", forward slashes. */
  function setQuickNoteFolder(raw: string) {
    const folder = raw
      .split(/[/\\]/)
      .map((part) => part.trim())
      .filter((part) => part && part !== "." && part !== "..")
      .join("/");
    settingsStore.update({ quickNoteFolder: folder });
  }
</script>

<div class="m-screen settings">
  {#if !logOpen}
    <header class="m-bar">
      <button type="button" class="m-icon-btn" aria-label="Back" onclick={onclose}>
        <Icon name="back" />
      </button>
      <span class="settings-title">Settings</span>
    </header>

    <div class="settings-scroll">
      <!-- Only there when something shared from another app is not a note yet (#76) -->
      {#if shareInboxStore.setAside.length > 0 || shareInboxStore.waiting > 0}
        <h3>Shared items</h3>
        <div class="group" data-testid="shared-items">
          {#if shareInboxStore.waiting > 0}
            <div class="sheet-row">
              <span class="row-main">
                <span class="row-name">{waitingRowText(shareInboxStore.waiting)}</span>
              </span>
            </div>
          {/if}
          {#if shareInboxStore.setAside.length > 0}
            <div class="sheet-row">
              <span class="row-main">
                <span class="row-name">{setAsideRowText(shareInboxStore.setAside.length)}</span>
                <span class="row-note">Kept on this phone. The debug log says why.</span>
              </span>
            </div>
            <button
              type="button"
              class="sheet-row"
              disabled={shareInboxStore.busy}
              onclick={() => shareInboxStore.retry()}
            >
              <span class="row-main"><span class="row-name">Try again</span></span>
            </button>
            <button
              type="button"
              class="sheet-row sheet-row-danger"
              disabled={shareInboxStore.busy}
              onclick={discardShared}
            >
              <span class="row-main"><span class="row-name">Delete…</span></span>
            </button>
          {/if}
        </div>
      {/if}

      <h3>Theme</h3>
      <div class="group">
        {#each themeStore.themes as theme (theme.id)}
          {@const on = themeStore.current === theme.id}
          <button
            type="button"
            class="sheet-row"
            role="radio"
            aria-checked={on}
            onclick={() => themeStore.setTheme(theme.id)}
          >
            <span class="row-main">
              <span class="row-name">{theme.name}</span>
              <span class="row-note">{theme.description}</span>
            </span>
            {#if on}<span class="row-check"><Icon name="check" size={20} /></span>{/if}
          </button>
        {/each}
      </div>

      <h3>Editor</h3>
      <div class="group">
        <label class="sheet-row">
          <span class="row-main"><span class="row-name">Text size</span></span>
          <input
            type="range"
            min="14"
            max="24"
            step="1"
            value={settingsStore.settings.editorFontSize}
            oninput={(e) => settingsStore.update({ editorFontSize: Number(e.currentTarget.value) })}
          />
          <span class="row-value">{settingsStore.settings.editorFontSize}</span>
        </label>
        <label class="sheet-row">
          <span class="row-main">
            <span class="row-name">Autocorrect and auto-capitals</span>
            <span class="row-note">Applies the next time you open a note. Turn it off if Return adds blank lines in checklists with an external keyboard</span>
          </span>
          <input
            type="checkbox"
            class="switch"
            checked={settingsStore.settings.mobileAutocorrect}
            onchange={(e) => settingsStore.update({ mobileAutocorrect: e.currentTarget.checked })}
          />
        </label>
      </div>

      <h3>Notes</h3>
      <div class="group">
        <label class="sheet-row">
          <span class="row-main">
            <span class="row-name">New notes go to</span>
            <span class="row-note">
              {#if notesInstead === null}
                A folder in your vault. Empty = the top level
              {:else}
                They go to {notesInstead ? `“${notesInstead}”` : "the top level"}: doc-md hides folders with the name typed here, or cannot use them
              {/if}
            </span>
          </span>
          <input
            type="text"
            class="folder"
            value={settingsStore.settings.quickNoteFolder}
            placeholder="(top level)"
            aria-label="Folder for new notes"
            autocapitalize="off"
            autocomplete="off"
            autocorrect="off"
            spellcheck="false"
            onchange={(e) => {
              setQuickNoteFolder(e.currentTarget.value);
              e.currentTarget.value = settingsStore.settings.quickNoteFolder;
            }}
          />
        </label>
      </div>

      <h3>Sync</h3>
      <div class="group">
        <button type="button" class="sheet-row" onclick={() => (syncOpen = true)}>
          <span class="row-main">
            <span class="row-name">GitHub sync</span>
            <span class="row-note" data-testid="sync-row-status">
              {syncStore.summary.label}{syncStore.active ? ` · ${syncStore.status.repo}` : ""}
            </span>
            {#if syncStore.conflictCopies.length}
              <span class="row-note">
                {syncStore.conflictCopies.length}
                {syncStore.conflictCopies.length === 1 ? "conflict copy" : "conflict copies"} to look at
              </span>
            {/if}
          </span>
        </button>
      </div>

      <h3>Help</h3>
      <div class="group">
        <button type="button" class="sheet-row" onclick={openLog}>
          <span class="row-main">
            <span class="row-name">Debug log</span>
            <span class="row-note">{logCount} lines. Stays on this phone unless you copy it</span>
          </span>
        </button>
      </div>

      <p class="about">doc-md {version}</p>
    </div>
  {:else}
    <header class="m-bar">
      <button type="button" class="m-icon-btn" aria-label="Back to settings" onclick={() => (logOpen = false)}>
        <Icon name="back" />
      </button>
      <span class="settings-title">Debug log</span>
      <button type="button" class="bar-action" onclick={copyLog} disabled={!logText}>
        {copied ? "Copied" : "Copy"}
      </button>
      <button type="button" class="bar-action" onclick={clearLog} disabled={!logText}>Clear</button>
    </header>
    <textarea
      class="log"
      readonly
      bind:this={logArea}
      value={logText}
      placeholder="Nothing logged yet."
      aria-label="Debug log"
      spellcheck="false"
    ></textarea>
  {/if}
</div>

{#if syncOpen}
  <MobileSync onclose={() => (syncOpen = false)} onopennote={onclose} />
{/if}

<style>
  .settings {
    z-index: 20;
    background: var(--bg-primary);
  }

  .settings-title {
    flex: 1;
    min-width: 0;
    padding: 0 6px;
    font-family: var(--font-heading);
    font-size: 18px;
    font-weight: 600;
  }

  .bar-action {
    flex-shrink: 0;
    height: 44px;
    padding: 0 12px;
    border: none;
    background: transparent;
    color: var(--accent);
    font-size: 15px;
  }
  .bar-action:disabled {
    opacity: 0.4;
  }

  .settings-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 4px env(safe-area-inset-right) calc(24px + env(safe-area-inset-bottom))
      env(safe-area-inset-left);
  }

  h3 {
    margin: 20px 20px 6px;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--text-secondary);
  }

  .group {
    margin: 0 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg-surface);
    overflow: hidden;
  }
  .group > :global(.sheet-row) {
    min-height: 56px;
    padding: 8px 16px;
    gap: 12px;
  }
  .group > :global(.sheet-row + .sheet-row) {
    border-top: 1px solid var(--border);
  }

  .row-main {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    gap: 2px;
  }
  .row-name {
    font-size: 16px;
    color: var(--text-primary);
  }
  .row-note {
    font-size: 13px;
    line-height: 1.35;
    color: var(--text-secondary);
    white-space: normal;
  }
  /* The row's own colour does not reach the name, which sets one itself */
  :global(.sheet-row-danger) .row-name {
    color: var(--error, #ef4444);
  }
  .group > :global(button.sheet-row:disabled) {
    opacity: 0.5;
  }
  .row-check {
    display: flex;
    flex-shrink: 0;
    color: var(--accent);
  }
  .row-value {
    width: 24px;
    flex-shrink: 0;
    text-align: right;
    font-size: 14px;
    color: var(--text-secondary);
  }

  input[type="range"] {
    width: 120px;
    flex-shrink: 0;
    accent-color: var(--accent);
  }

  .switch {
    width: 22px;
    height: 22px;
    flex-shrink: 0;
    accent-color: var(--accent);
  }

  .folder {
    width: 120px;
    flex-shrink: 0;
    height: 40px;
    padding: 0 10px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--bg-primary);
    color: var(--text-primary);
    font-size: 16px;
    outline: none;
  }
  .folder:focus {
    border-color: var(--accent);
  }

  .about {
    margin: 24px 0 0;
    text-align: center;
    font-size: 13px;
    color: var(--text-secondary);
  }

  .log {
    flex: 1;
    min-height: 0;
    margin: 0;
    padding: 12px calc(12px + env(safe-area-inset-right)) calc(12px + env(safe-area-inset-bottom))
      calc(12px + env(safe-area-inset-left));
    border: none;
    resize: none;
    background: var(--bg-primary);
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.5;
    white-space: pre;
    outline: none;
  }
</style>

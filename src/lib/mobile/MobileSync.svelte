<script lang="ts">
  /**
   * Settings → Sync on the phone (#21): connect this phone to the notes
   * repository, see what connecting will do before it happens, then status,
   * "Sync now", conflict copies and disconnect.
   *
   * When the keychain could not be read, or has not answered yet, the screen
   * says so and offers "Try again", and nothing else. It must not show the
   * Connect form then: a saved connection is still in the keychain, and
   * connecting over it starts again as a first connect (#158).
   *
   * The token field is the only place a token is ever typed. It goes from
   * this component straight to the backend (and from there to the keychain)
   * and the field is emptied at once.
   */
  import { syncStore } from "../stores/sync.svelte";
  import { settingsStore } from "../stores/settings.svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { describePreview, describeTokenLeft, describeUnread } from "../sync/describe";
  import { defaultDeviceName } from "../services/platform";
  import MissingFiles from "../components/MissingFiles.svelte";
  import Icon from "./Icon.svelte";

  let { onclose, onopennote }: { onclose: () => void; onopennote: () => void } = $props();

  let repo = $state(syncStore.status.repo ?? "");
  let token = $state("");
  let statusEl = $state<HTMLElement>();

  const pending = $derived(syncStore.pending);
  /** Connected and agreed to; not yet while "Checking…" is up (#180). */
  const connected = $derived(syncStore.active);
  /** Set when the keychain was not read, so the connection is not known: how it went. */
  const unread = $derived(syncStore.status.keychain === "ok" ? null : syncStore.status.keychain);
  const summary = $derived(syncStore.summary);
  const previewText = $derived(
    pending ? describePreview(pending.preview, pending.info.repo, "phone") : null,
  );
  const leftOut = $derived(syncStore.lastResult?.excluded ?? []);
  const canConnect = $derived(repo.trim() !== "" && token.trim() !== "" && !syncStore.connecting);

  async function connect(e: SubmitEvent) {
    e.preventDefault();
    if (!canConnect) return;
    // Out of the field (and this component) before anything else happens
    const secret = token;
    token = "";
    await syncStore.connect(repo, secret);
  }

  async function disconnect() {
    const ok = await dialogStore.confirm(
      "Stop syncing this phone? The token is removed from this phone. Your notes stay here and in the repository.",
    );
    if (ok) await syncStore.disconnect();
  }

  async function openCopy(path: string) {
    await syncStore.openConflict(path);
    onopennote();
  }
</script>

<div class="m-screen sync">
  <header class="m-bar">
    <button type="button" class="m-icon-btn" aria-label="Back to settings" onclick={onclose}>
      <Icon name="back" />
    </button>
    <span class="sync-title">Sync</span>
  </header>

  <div class="sync-scroll">
    {#if syncStore.tokenLeft}
      <!-- In every state below: disconnected, but the token would not go -->
      <div class="form" data-testid="sync-token-left">
        <p class="warn" role="alert">
          <Icon name="alert" size={16} />
          {describeTokenLeft(syncStore.tokenLeft, "phone")}
        </p>
        <button
          type="button"
          class="btn btn-wide"
          disabled={syncStore.removing || syncStore.connecting}
          onclick={() => syncStore.disconnect()}
        >
          Remove token
        </button>
      </div>
    {/if}
    {#if pending && previewText}
      <!-- First connect: say what will happen, do nothing until agreed -->
      <h3>Connect to {pending.info.repo}</h3>
      <div class="card" data-testid="sync-preview">
        <p>{previewText.headline}</p>
        {#if previewText.lines.length}
          <ul>
            {#each previewText.lines as line}
              <li>{line}</li>
            {/each}
          </ul>
        {/if}
        <p class="promise">{previewText.footer}</p>
        {#if pending.info.warning}
          <p class="warn"><Icon name="alert" size={16} /> {pending.info.warning}</p>
        {/if}
      </div>
      <div class="actions">
        <button type="button" class="btn" onclick={() => syncStore.cancelConnect()}>Cancel</button>
        <button
            type="button"
            class="btn btn-primary"
            disabled={syncStore.confirming}
            onclick={() => syncStore.confirmConnect()}
          >
          {previewText.action}
        </button>
      </div>
    {:else if connected}
      <h3>GitHub sync</h3>
      <MissingFiles place="phone" onfocuslost={() => statusEl?.focus()} />
      <div class="group">
        <div class="sheet-row">
          <span class="row-main">
            <span
              bind:this={statusEl}
              tabindex="-1"
              class="row-name"
              data-tone={summary.tone}
              data-testid="sync-status">{summary.label}</span
            >
            <span class="row-note">{syncStore.status.repo}</span>
            {#if summary.detail}<span class="row-note">{summary.detail}</span>{/if}
          </span>
        </div>
        <button
          type="button"
          class="sheet-row"
          disabled={syncStore.syncing}
          onclick={() => syncStore.syncNow()}
        >
          <Icon name="sync" />
          <span class="row-main"><span class="row-name">Sync now</span></span>
        </button>
      </div>

      {#if syncStore.conflictCopies.length}
        <h3>Kept in two versions</h3>
        <p class="hint">
          These were different here and on GitHub. Each copy below holds the other version: compare,
          keep what you want, then delete the copy.
        </p>
        <div class="group">
          {#each syncStore.conflictCopies as copy (copy.path)}
            <button type="button" class="sheet-row" onclick={() => openCopy(copy.path)}>
              <span class="row-main">
                <span class="row-name">{copy.name.replace(/\.(md|markdown)$/, "")}</span>
              </span>
            </button>
          {/each}
        </div>
      {/if}

      {#if leftOut.length}
        <h3>Not synced on this phone</h3>
        <div class="group">
          {#each leftOut.slice(0, 5) as item (item.path)}
            <div class="sheet-row">
              <span class="row-main">
                <span class="row-name">{item.path}</span>
                <span class="row-note">{item.reason}</span>
              </span>
            </div>
          {/each}
          {#if leftOut.length > 5}
            <div class="sheet-row"><span class="row-note">and {leftOut.length - 5} more</span></div>
          {/if}
        </div>
      {/if}

      <h3>This phone</h3>
      <div class="group">
        <label class="sheet-row">
          <span class="row-main">
            <span class="row-name">Name</span>
            <span class="row-note">Shown in the repository's history and on conflict copies</span>
          </span>
          <input
            type="text"
            class="field field-short"
            value={settingsStore.settings.syncDeviceName}
            placeholder={defaultDeviceName()}
            aria-label="Name of this phone"
            autocomplete="off"
            onchange={(e) => settingsStore.update({ syncDeviceName: e.currentTarget.value.trim() })}
          />
        </label>
        <button type="button" class="sheet-row sheet-row-danger" onclick={disconnect}>
          <span class="row-main"><span class="row-name danger">Disconnect</span></span>
        </button>
      </div>
    {:else if unread}
      <!-- Not "not connected": the keychain has not said. No form, no token field -->
      <h3>GitHub sync</h3>
      <div class="group" data-testid="sync-unread">
        <div class="sheet-row">
          <span class="row-main">
            <span class="row-name" data-tone={summary.tone} data-testid="sync-status" role="status">
              {summary.label}
            </span>
            {#if summary.detail}<span class="row-note">{summary.detail}</span>{/if}
          </span>
        </div>
        <button
          type="button"
          class="sheet-row"
          disabled={syncStore.asking || syncStore.opening}
          onclick={() => syncStore.retryKeychain()}
        >
          <Icon name="sync" />
          <span class="row-main"><span class="row-name">Try again</span></span>
        </button>
      </div>
      {#if !syncStore.opening}
        <p class="hint">{describeUnread(unread, syncStore.status, "phone")}</p>
      {/if}
    {:else}
      <p class="intro">
        Keep your notes in step with your other devices through a private GitHub repository. Notes
        stay plain files; GitHub keeps every earlier version.
      </p>

      {#if syncStore.status.problem}
        <p class="warn"><Icon name="alert" size={16} /> {syncStore.status.problem}</p>
      {/if}

      <form class="form" onsubmit={connect}>
        <label class="form-label" for="sync-repo">Repository</label>
        <input
          id="sync-repo"
          type="text"
          class="field"
          bind:value={repo}
          placeholder="owner/name"
          autocapitalize="off"
          autocomplete="off"
          autocorrect="off"
          spellcheck="false"
          inputmode="url"
        />

        <label class="form-label" for="sync-token">Access token</label>
        <input
          id="sync-token"
          type="password"
          class="field"
          bind:value={token}
          placeholder="github_pat_…"
          autocapitalize="off"
          autocomplete="off"
          autocorrect="off"
          spellcheck="false"
        />
        <p class="hint">
          On github.com: Settings → Developer settings → Fine-grained tokens → Generate new token.
          Repository access: only your notes repository. Permissions: Contents → Read and write. The
          token is kept in this phone's keychain.
        </p>

        {#if syncStore.connectError}
          <p class="warn" role="alert"><Icon name="alert" size={16} /> {syncStore.connectError}</p>
        {/if}

        <button type="submit" class="btn btn-primary btn-wide" disabled={!canConnect}>
          {syncStore.connecting ? "Checking…" : "Connect"}
        </button>
      </form>
    {/if}
  </div>
</div>

<style>
  .sync {
    z-index: 21;
    background: var(--bg-primary);
  }

  .sync-title {
    flex: 1;
    min-width: 0;
    padding: 0 6px;
    font-family: var(--font-heading);
    font-size: 18px;
    font-weight: 600;
  }

  .sync-scroll {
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

  .intro,
  .hint {
    margin: 12px 20px;
    font-size: 14px;
    line-height: 1.45;
    color: var(--text-secondary);
  }
  .intro {
    margin-top: 16px;
    font-size: 15px;
    color: var(--text-primary);
  }

  .group,
  .card {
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
  .group > :global(button.sheet-row:disabled) {
    opacity: 0.45;
  }

  .card {
    padding: 14px 16px;
    font-size: 15px;
    line-height: 1.45;
  }
  .card p {
    margin: 0 0 10px;
  }
  .card ul {
    margin: 0 0 10px;
    padding-left: 20px;
  }
  .card li {
    margin: 4px 0;
  }
  .card .promise {
    margin-bottom: 0;
    font-weight: 600;
  }
  .card .warn {
    margin: 12px 0 0;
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
    overflow-wrap: anywhere;
  }
  .row-name:focus {
    outline: none;
  }
  .row-name[data-tone="error"],
  .danger {
    color: var(--error, #ef4444);
  }
  .row-name[data-tone="warn"] {
    color: var(--warning, #d97706);
  }
  .row-note {
    font-size: 13px;
    line-height: 1.35;
    color: var(--text-secondary);
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .warn {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin: 12px 20px;
    font-size: 14px;
    line-height: 1.4;
    color: var(--error, #ef4444);
  }
  .warn :global(svg) {
    flex-shrink: 0;
    margin-top: 2px;
  }

  .form {
    display: flex;
    flex-direction: column;
    padding: 0 20px;
  }
  .form .hint,
  .form .warn {
    margin-left: 0;
    margin-right: 0;
  }
  .form-label {
    margin: 14px 0 6px;
    font-size: 13px;
    font-weight: 600;
    color: var(--text-secondary);
  }

  .field {
    height: 44px;
    padding: 0 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--bg-surface);
    color: var(--text-primary);
    /* 16px: anything smaller makes iOS zoom the page when the field is focused */
    font-size: 16px;
    outline: none;
  }
  .field:focus {
    border-color: var(--accent);
  }
  .field-short {
    width: 130px;
    flex-shrink: 0;
    height: 40px;
    background: var(--bg-primary);
  }

  .actions {
    display: flex;
    gap: 12px;
    margin: 16px 12px 0;
  }
  .btn {
    flex: 1;
    min-height: 46px;
    padding: 0 16px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--bg-surface);
    color: var(--text-primary);
    font-size: 16px;
  }
  .btn-primary {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--accent-contrast, #fff);
    font-weight: 600;
  }
  .btn:disabled {
    opacity: 0.45;
  }
  .btn-wide {
    margin-top: 8px;
  }
</style>

<script lang="ts">
  /**
   * Settings → Sync on desktop (#21): connect this vault to the notes
   * repository, see what connecting will do before it happens, then status,
   * "Sync now", conflict copies and disconnect. The phone has its own screen
   * (mobile/MobileSync.svelte); both are thin views over the sync store.
   *
   * When the keychain could not be read, or has not answered yet, the screen
   * says so and offers "Try again", and nothing else. It must not show the
   * Connect form then: a saved connection is still in the keychain, and
   * connecting over it starts again as a first connect (#158).
   *
   * The token field is the only place a token is ever typed. It goes from
   * this component straight to the backend (and from there to the OS
   * keychain) and the field is emptied at once.
   */
  import { syncStore } from "../stores/sync.svelte";
  import { settingsStore } from "../stores/settings.svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { vaultStore } from "../stores/vault.svelte";
  import { describePreview, describeTokenLeft, describeUnread } from "../sync/describe";
  import { defaultDeviceName } from "../services/platform";
  import MissingFiles from "./MissingFiles.svelte";

  let { onopennote }: { onopennote: () => void } = $props();

  let repo = $state(syncStore.status.repo ?? "");
  let token = $state("");
  let statusEl = $state<HTMLDivElement>();

  const pending = $derived(syncStore.pending);
  /** Connected and agreed to; not yet while "Checking…" is up (#180). */
  const connected = $derived(syncStore.active);
  /** Set when the keychain was not read, so the connection is not known: how it went. */
  const unread = $derived(syncStore.status.keychain === "ok" ? null : syncStore.status.keychain);
  const summary = $derived(syncStore.summary);
  const previewText = $derived(
    pending ? describePreview(pending.preview, pending.info.repo, "computer") : null,
  );
  const leftOut = $derived(syncStore.lastResult?.excluded ?? []);
  const canConnect = $derived(repo.trim() !== "" && token.trim() !== "" && !syncStore.connecting);

  const toneColor = $derived(
    summary.tone === "error"
      ? "var(--error, #ef4444)"
      : summary.tone === "warn"
        ? "var(--warning, #d97706)"
        : "var(--text-primary)",
  );

  async function connect(e: SubmitEvent) {
    e.preventDefault();
    if (!canConnect) return;
    // Out of the field (and this component) before anything else happens
    const secret = token;
    token = "";
    await syncStore.connect(repo, secret);
  }

  async function disconnect() {
    const vault = syncStore.status.vaultId;
    const ok = await dialogStore.confirm(
      "Stop syncing this vault? The token is removed from this computer. Your notes stay here and in the repository.",
    );
    // The answer is about the vault the question was about
    if (ok && syncStore.status.vaultId === vault) await syncStore.disconnect();
  }

  async function openCopy(path: string) {
    await syncStore.openConflict(path);
    onopennote();
  }

  const inputStyle =
    "background-color: var(--bg-surface); color: var(--text-primary); border: 1px solid var(--border); border-radius: var(--radius);";
  const buttonStyle = "color: var(--text-secondary); border: 1px solid var(--border); border-radius: var(--radius);";
</script>

<section data-testid="sync-settings">
  <h3 class="mb-3 text-xs font-semibold uppercase tracking-wider" style="color: var(--text-secondary);">
    Sync
  </h3>

  {#if syncStore.tokenLeft}
    <!-- In every state below: disconnected, but the token would not go -->
    <div class="mb-3 flex items-start justify-between gap-3" data-testid="sync-token-left">
      <p class="min-w-0 text-xs" style="color: var(--error, #ef4444);" role="alert">
        {describeTokenLeft(syncStore.tokenLeft, "computer")}
      </p>
      <button
        class="shrink-0 px-3 py-1 text-xs hover:opacity-80 disabled:opacity-40"
        style={buttonStyle}
        disabled={syncStore.removing || syncStore.connecting}
        onclick={() => syncStore.disconnect()}
      >
        Remove token
      </button>
    </div>
  {/if}

  {#if !vaultStore.vault}
    <p class="text-xs" style="color: var(--text-secondary);">Open a vault to set up sync.</p>
  {:else if pending && previewText}
    <!-- First connect: say what will happen, do nothing until agreed -->
    <div class="space-y-2 text-sm" style="color: var(--text-primary);" data-testid="sync-preview">
      <p class="font-semibold">Connect to {pending.info.repo}</p>
      <p>{previewText.headline}</p>
      {#if previewText.lines.length}
        <ul class="list-disc space-y-1 pl-5">
          {#each previewText.lines as line}
            <li>{line}</li>
          {/each}
        </ul>
      {/if}
      <p class="font-semibold">{previewText.footer}</p>
      {#if pending.isGitRepo}
        <p class="text-xs" style="color: var(--warning, #d97706);">
          This folder is itself a git repository. Sync does not use it and leaves its .git folder
          alone, but do not also commit these notes by hand to the same GitHub repository.
        </p>
      {/if}
      {#if pending.info.warning}
        <p class="text-xs" style="color: var(--warning, #d97706);">{pending.info.warning}</p>
      {/if}
      <div class="flex justify-end gap-2 pt-1">
        <button class="px-3 py-1 text-xs hover:opacity-80" style={buttonStyle} onclick={() => syncStore.cancelConnect()}>
          Cancel
        </button>
        <button
          class="px-3 py-1 text-xs font-semibold hover:opacity-80"
          style="background-color: var(--accent); color: var(--bg-primary); border-radius: var(--radius);"
          disabled={syncStore.confirming}
          onclick={() => syncStore.confirmConnect()}
        >
          {previewText.action}
        </button>
      </div>
    </div>
  {:else if connected}
    <div class="space-y-3">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <div
            bind:this={statusEl}
            tabindex="-1"
            class="text-sm outline-none"
            style="color: {toneColor};"
            data-testid="sync-status"
          >
            {summary.label}
          </div>
          <div class="text-xs" style="color: var(--text-secondary);">{syncStore.status.repo}</div>
          {#if summary.detail}
            <div class="text-xs" style="color: var(--text-secondary);">{summary.detail}</div>
          {/if}
        </div>
        <button
          class="shrink-0 px-3 py-1 text-xs hover:opacity-80 disabled:opacity-40"
          style={buttonStyle}
          disabled={syncStore.syncing}
          onclick={() => syncStore.syncNow()}
        >
          Sync now
        </button>
      </div>

      <MissingFiles place="computer" onfocuslost={() => statusEl?.focus()} />

      {#if syncStore.conflictCopies.length}
        <div>
          <div class="text-sm" style="color: var(--text-primary);">Kept in two versions</div>
          <p class="mb-1 text-xs" style="color: var(--text-secondary);">
            These were different here and on GitHub. Each copy holds the other version: compare, keep
            what you want, then delete the copy.
          </p>
          <ul class="space-y-1">
            {#each syncStore.conflictCopies as copy (copy.path)}
              <li>
                <button
                  class="w-full truncate px-2 py-1 text-left text-xs hover:opacity-80"
                  style={inputStyle}
                  onclick={() => openCopy(copy.path)}
                >
                  {copy.name}
                </button>
              </li>
            {/each}
          </ul>
        </div>
      {/if}

      {#if leftOut.length}
        <div>
          <div class="text-sm" style="color: var(--text-primary);">Not synced on this computer</div>
          <ul class="text-xs" style="color: var(--text-secondary);">
            {#each leftOut.slice(0, 5) as item (item.path)}
              <li class="truncate">{item.path}: {item.reason}</li>
            {/each}
            {#if leftOut.length > 5}<li>and {leftOut.length - 5} more</li>{/if}
          </ul>
        </div>
      {/if}

      <div class="flex items-center justify-between">
        <label class="text-sm" style="color: var(--text-primary);" for="sync-device">Name of this computer</label>
        <input
          id="sync-device"
          type="text"
          value={settingsStore.settings.syncDeviceName}
          placeholder={defaultDeviceName()}
          onchange={(e) => settingsStore.update({ syncDeviceName: e.currentTarget.value.trim() })}
          class="w-28 px-2 py-1 text-xs outline-none"
          style={inputStyle}
        />
      </div>

      <div class="flex justify-end">
        <button class="px-3 py-1 text-xs hover:opacity-80" style="color: var(--error, #ef4444); border: 1px solid var(--border); border-radius: var(--radius);" onclick={disconnect}>
          Disconnect
        </button>
      </div>
    </div>
  {:else if unread}
    <!-- Not "not connected": the keychain has not said. No form, no token field -->
    <div class="space-y-2" data-testid="sync-unread">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <div class="text-sm" style="color: {toneColor};" data-testid="sync-status" role="status">
            {summary.label}
          </div>
          {#if summary.detail}
            <div class="text-xs" style="color: var(--text-secondary);">{summary.detail}</div>
          {/if}
        </div>
        <button
          class="shrink-0 px-3 py-1 text-xs hover:opacity-80 disabled:opacity-40"
          style={buttonStyle}
          disabled={syncStore.asking || syncStore.opening}
          onclick={() => syncStore.retryKeychain()}
        >
          Try again
        </button>
      </div>
      {#if !syncStore.opening}
        <p class="text-xs" style="color: var(--text-secondary);">
          {describeUnread(unread, syncStore.status, "computer")}
        </p>
      {/if}
    </div>
  {:else}
    <form class="space-y-3" onsubmit={connect}>
      <p class="text-xs" style="color: var(--text-secondary);">
        Keep this vault in step with your other devices through a private GitHub repository. Notes
        stay plain files; GitHub keeps every earlier version.
      </p>
      {#if syncStore.status.problem}
        <p class="text-xs" style="color: var(--error, #ef4444);">{syncStore.status.problem}</p>
      {/if}
      <div class="flex items-center justify-between gap-3">
        <label class="text-sm" style="color: var(--text-primary);" for="sync-repo">Repository</label>
        <input
          id="sync-repo"
          type="text"
          bind:value={repo}
          placeholder="owner/name"
          autocomplete="off"
          spellcheck="false"
          class="w-48 px-2 py-1 text-xs outline-none"
          style={inputStyle}
        />
      </div>
      <div class="flex items-center justify-between gap-3">
        <label class="text-sm" style="color: var(--text-primary);" for="sync-token">Access token</label>
        <input
          id="sync-token"
          type="password"
          bind:value={token}
          placeholder="github_pat_…"
          autocomplete="off"
          spellcheck="false"
          class="w-48 px-2 py-1 text-xs outline-none"
          style={inputStyle}
        />
      </div>
      <p class="text-xs" style="color: var(--text-secondary);">
        On github.com: Settings → Developer settings → Fine-grained tokens → Generate new token.
        Repository access: only your notes repository. Permissions: Contents → Read and write. The
        token is kept in this computer's keychain, not in the vault.
      </p>
      {#if syncStore.connectError}
        <p class="text-xs" style="color: var(--error, #ef4444);" role="alert">{syncStore.connectError}</p>
      {/if}
      <div class="flex justify-end">
        <button
          type="submit"
          class="px-3 py-1 text-xs font-semibold hover:opacity-80 disabled:opacity-40"
          style="background-color: var(--accent); color: var(--bg-primary); border-radius: var(--radius);"
          disabled={!canConnect}
        >
          {syncStore.connecting ? "Checking…" : "Connect"}
        </button>
      </div>
    </form>
  {/if}
</section>

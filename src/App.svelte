<script lang="ts">
  import { untrack } from "svelte";
  import FileExplorer from "./lib/components/FileExplorer.svelte";
  import TabBar from "./lib/components/TabBar.svelte";
  import EditorPane from "./lib/components/EditorPane.svelte";
  import BacklinksPanel from "./lib/components/BacklinksPanel.svelte";
  import SearchModal from "./lib/components/SearchModal.svelte";
  import GraphView from "./lib/components/GraphView.svelte";
  import CommandPalette from "./lib/components/CommandPalette.svelte";
  import SettingsPanel from "./lib/components/SettingsPanel.svelte";
  import DialogHost from "./lib/components/DialogHost.svelte";
  import KeepImportDialog from "./lib/components/KeepImportDialog.svelte";
  import RecentlyDeleted from "./lib/components/RecentlyDeleted.svelte";
  import ZoomIndicator from "./lib/components/ZoomIndicator.svelte";
  import DeletedNotice from "./lib/components/DeletedNotice.svelte";
  import SyncNotice from "./lib/components/SyncNotice.svelte";
  import { vaultStore } from "./lib/stores/vault.svelte";
  import { deletedStore } from "./lib/stores/deleted.svelte";
  import { fileTreeStore } from "./lib/stores/fileTree.svelte";
  import { syncStore } from "./lib/stores/sync.svelte";
  import { themeStore } from "./lib/stores/theme.svelte";
  import { settingsStore } from "./lib/stores/settings.svelte";
  import { dialogStore } from "./lib/stores/dialogs.svelte";
  import { answerQuit, askBeforeReload, initCloseToTray } from "./lib/services/appWindow";
  import { initStickies } from "./lib/services/stickyWindows";
  import { initScreenshots } from "./lib/services/screenshot";
  import { applyUiZoom, clampZoom, zoomKeyAction, ZOOM_STEP } from "./lib/services/zoom";
  import { isShortcut } from "./lib/services/shortcuts";

  let searchOpen = $state(false);
  let graphOpen = $state(false);
  let paletteOpen = $state(false);
  let settingsOpen = $state(false);
  /** Open Settings where its Sync section is (from the sync status and the sync notices). */
  let settingsOnSync = $state(false);
  let deletedOpen = $state(false);
  let initialized = false;

  $effect(() => {
    if (!initialized) {
      initialized = true;
      untrack(() => {
        themeStore.init();
        settingsStore.init();
        // Before the vault opens, so sync hears about it. Only this (main)
        // window syncs: sticky notes and the capture overlay never get here.
        syncStore.start();
        // These hear about it too: what is old goes, and nothing stays selected
        deletedStore.start();
        fileTreeStore.start();
        vaultStore.init();
        initCloseToTray(() => vaultStore.saveAll());
        answerQuit(
          () => vaultStore.finish(),
          (unsaved) =>
            void dialogStore.alert(
              `Could not save ${unsaved.join(", ")}. What you typed is still here, and doc-md tries again when you go on typing.`,
            ),
        );
        initStickies();
        initScreenshots();
      });
    }
  });

  $effect(() => askBeforeReload(() => vaultStore.hasUnsaved(), () => vaultStore.saveAll()));

  // Zoom applies only in this (main-window) code path — the sticky and
  // capture windows must stay at 100% (the overlay's crop math depends on it).
  $effect(() => {
    applyUiZoom(settingsStore.settings.uiZoom);
  });

  function openSettings(onSync = false) {
    settingsOnSync = onSync;
    settingsOpen = true;
  }

  function zoomBy(delta: number) {
    // Inner clamp normalizes an out-of-range stored value before stepping.
    settingsStore.update({ uiZoom: clampZoom(clampZoom(settingsStore.settings.uiZoom) + delta) });
  }

  // Ctrl+wheel zoom (and trackpad pinch, which Chromium reports as ctrl+wheel).
  // Manual listener: window wheel handlers are passive by default, and we must
  // preventDefault so the page doesn't scroll while zooming.
  $effect(() => {
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || e.altKey) return;
      if ((e.target as Element | null)?.closest?.("[data-zoom-exempt]")) return; // graph zooms itself
      e.preventDefault();
      if (e.deltaY !== 0) zoomBy(e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP);
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  });

  function handleKeydown(e: KeyboardEvent) {
    const zoomAction = zoomKeyAction(e);
    if (zoomAction) {
      e.preventDefault();
      if (zoomAction === "in") zoomBy(ZOOM_STEP);
      else if (zoomAction === "out") zoomBy(-ZOOM_STEP);
      else settingsStore.update({ uiZoom: 1 });
    }
    // Letter shortcuts go through isShortcut: `e.key` is not reliably "F" for
    // Shift+F (macOS under ⌘, Caps Lock), so never compare it to a letter here.
    if (isShortcut(e, "f", { shift: true })) {
      e.preventDefault();
      searchOpen = !searchOpen;
    }
    if (isShortcut(e, "g", { shift: true })) {
      e.preventDefault();
      graphOpen = !graphOpen;
    }
    if (isShortcut(e, "k")) {
      e.preventDefault();
      paletteOpen = !paletteOpen;
    }
    if (isShortcut(e, "d")) {
      e.preventDefault();
      vaultStore.openDailyNote();
    }
    if ((e.ctrlKey || e.metaKey) && e.key === ",") {
      e.preventDefault();
      if (settingsOpen) settingsOpen = false;
      else openSettings();
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<main class="flex h-full flex-col">
  <header
    class="flex h-10 shrink-0 items-center justify-between border-b px-4"
    style="border-color: var(--border); background-color: var(--bg-secondary);"
  >
    <span class="text-sm font-semibold" style="color: var(--accent);">doc-md</span>
    <div class="flex items-center gap-3">
      <button
        class="rounded px-2 py-0.5 text-xs hover:opacity-80"
        style="color: var(--text-secondary); border: 1px solid var(--border);"
        onclick={() => (paletteOpen = true)}
        title="Command palette (Ctrl+K)"
      >
        Commands
      </button>
      <button
        class="rounded px-2 py-0.5 text-xs hover:opacity-80"
        style="color: var(--text-secondary); border: 1px solid var(--border);"
        onclick={() => (graphOpen = true)}
        title="Graph view (Ctrl+Shift+G)"
      >
        Graph
      </button>
      <button
        class="rounded px-2 py-0.5 text-xs hover:opacity-80"
        style="color: var(--text-secondary); border: 1px solid var(--border);"
        onclick={() => (searchOpen = true)}
        title="Search (Ctrl+Shift+F)"
      >
        Search
      </button>
      <!-- Also while the keychain of a vault that has synced is unread: sync is not running, and only this says so (#158) -->
      {#if syncStore.inTopBar}
        <button
          class="rounded px-2 py-0.5 text-xs hover:opacity-80"
          style="color: {syncStore.summary.tone === 'error'
            ? 'var(--error, #ef4444)'
            : syncStore.summary.tone === 'warn'
              ? 'var(--warning, #d97706)'
              : 'var(--text-secondary)'}; border: 1px solid var(--border);"
          onclick={() => openSettings(true)}
          title={syncStore.summary.detail ?? (syncStore.status.repo ? `Sync with ${syncStore.status.repo}` : "Sync")}
          data-testid="sync-chip"
        >
          {syncStore.summary.label}
        </button>
      {/if}
      <span class="text-xs" style="color: var(--text-secondary);">
        {vaultStore.vault?.name ?? (vaultStore.starting ? "" : "No vault open")}
      </span>
    </div>
  </header>

  <div class="flex flex-1 overflow-hidden">
    <FileExplorer ondeleted={() => (deletedOpen = true)} />
    <div class="flex flex-1 flex-col overflow-hidden">
      <TabBar />
      <EditorPane />
    </div>
    <BacklinksPanel />
  </div>
</main>

<SearchModal open={searchOpen} onclose={() => (searchOpen = false)} />
<CommandPalette open={paletteOpen} onclose={() => (paletteOpen = false)} onsearch={() => { paletteOpen = false; searchOpen = true; }} ongraph={() => { paletteOpen = false; graphOpen = true; }} onsettings={() => { paletteOpen = false; openSettings(); }} ondeleted={() => { paletteOpen = false; deletedOpen = true; }} />
<SettingsPanel open={settingsOpen} startOnSync={settingsOnSync} onclose={() => (settingsOpen = false)} />
<KeepImportDialog />
{#if deletedOpen}
  <RecentlyDeleted onclose={() => (deletedOpen = false)} />
{/if}
<DialogHost />
<ZoomIndicator />

<!-- What was just deleted, with Undo; and what sync has to say (two versions kept, an answer needed): wherever the user is -->
<div class="notice-dock">
  <DeletedNotice />
  <SyncNotice onshow={() => openSettings(true)} />
</div>

{#if graphOpen}
  <GraphView onclose={() => (graphOpen = false)} />
{/if}

<style>
  /* Bottom right, over the editor; it has no size when there is no notice */
  .notice-dock {
    display: flex;
    flex-direction: column;
    gap: 8px;
    position: fixed;
    right: 16px;
    bottom: 16px;
    z-index: 40;
    width: min(440px, calc(100vw - 32px));
  }
</style>

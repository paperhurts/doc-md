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
  import ZoomIndicator from "./lib/components/ZoomIndicator.svelte";
  import { vaultStore } from "./lib/stores/vault.svelte";
  import { themeStore } from "./lib/stores/theme.svelte";
  import { settingsStore } from "./lib/stores/settings.svelte";
  import { initCloseToTray } from "./lib/services/appWindow";
  import { initStickies } from "./lib/services/stickyWindows";
  import { initScreenshots } from "./lib/services/screenshot";
  import { applyUiZoom, clampZoom, zoomKeyAction, ZOOM_STEP } from "./lib/services/zoom";
  import { isMobile } from "./lib/services/platform";

  // iOS/Android (or ?mobile=1): no tray, stickies, screenshot capture or UI
  // zoom — those are desktop windowing features (docs/MOBILE.md).
  const mobile = isMobile();

  let searchOpen = $state(false);
  let graphOpen = $state(false);
  let paletteOpen = $state(false);
  let settingsOpen = $state(false);
  // M1 stopgap until the mobile shell (#73): the file tree is a toggle on
  // phones, because the fixed-width sidebars leave no room for the editor.
  let filesOpen = $state(false);
  let initialized = false;

  $effect(() => {
    if (!initialized) {
      initialized = true;
      untrack(() => {
        themeStore.init();
        settingsStore.init();
        vaultStore.init();
        if (!mobile) {
          initCloseToTray();
          initStickies();
          initScreenshots();
        }
      });
    }
  });

  // Zoom applies only in this (main-window) code path — the sticky and
  // capture windows must stay at 100% (the overlay's crop math depends on it).
  $effect(() => {
    if (!mobile) applyUiZoom(settingsStore.settings.uiZoom);
  });

  // Close the mobile file tree once a note opens
  $effect(() => {
    if (mobile && vaultStore.activeFilePath) untrack(() => (filesOpen = false));
  });

  function zoomBy(delta: number) {
    // Inner clamp normalizes an out-of-range stored value before stepping.
    settingsStore.update({ uiZoom: clampZoom(clampZoom(settingsStore.settings.uiZoom) + delta) });
  }

  // Ctrl+wheel zoom (and trackpad pinch, which Chromium reports as ctrl+wheel).
  // Manual listener: window wheel handlers are passive by default, and we must
  // preventDefault so the page doesn't scroll while zooming.
  $effect(() => {
    if (mobile) return;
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
    const zoomAction = mobile ? null : zoomKeyAction(e);
    if (zoomAction) {
      e.preventDefault();
      if (zoomAction === "in") zoomBy(ZOOM_STEP);
      else if (zoomAction === "out") zoomBy(-ZOOM_STEP);
      else settingsStore.update({ uiZoom: 1 });
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "F") {
      e.preventDefault();
      searchOpen = !searchOpen;
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "G") {
      e.preventDefault();
      graphOpen = !graphOpen;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === "k") {
      e.preventDefault();
      paletteOpen = !paletteOpen;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === "d") {
      e.preventDefault();
      vaultStore.openDailyNote();
    }
    if ((e.ctrlKey || e.metaKey) && e.key === ",") {
      e.preventDefault();
      settingsOpen = !settingsOpen;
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
      {#if mobile}
        <button
          class="rounded px-2 py-0.5 text-xs hover:opacity-80"
          style="color: var(--text-secondary); border: 1px solid var(--border);"
          onclick={() => (filesOpen = !filesOpen)}
          aria-pressed={filesOpen}
        >
          Files
        </button>
      {/if}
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
      <!-- Mobile has one fixed vault; its name only crowds the phone header -->
      {#if !mobile}
        <span class="text-xs" style="color: var(--text-secondary);">
          {vaultStore.vault?.name ?? "No vault open"}
        </span>
      {/if}
    </div>
  </header>

  <div class="flex flex-1 overflow-hidden">
    {#if !mobile || filesOpen}
      <FileExplorer />
    {/if}
    <div class="flex flex-1 flex-col overflow-hidden">
      <TabBar />
      <EditorPane />
    </div>
    {#if !mobile}
      <BacklinksPanel />
    {/if}
  </div>
</main>

<SearchModal open={searchOpen} onclose={() => (searchOpen = false)} />
<CommandPalette open={paletteOpen} onclose={() => (paletteOpen = false)} onsearch={() => { paletteOpen = false; searchOpen = true; }} ongraph={() => { paletteOpen = false; graphOpen = true; }} onsettings={() => { paletteOpen = false; settingsOpen = true; }} />
<SettingsPanel open={settingsOpen} onclose={() => (settingsOpen = false)} />
<DialogHost />
{#if !mobile}
  <ZoomIndicator />
{/if}

{#if graphOpen}
  <GraphView onclose={() => (graphOpen = false)} />
{/if}

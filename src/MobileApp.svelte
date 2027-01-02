<script lang="ts">
  /**
   * The phone shell (docs/MOBILE.md → Mobile shell): a Keep-style home grid
   * with one note open at a time. Mounted by main.ts instead of App.svelte
   * on iOS/Android, or with ?mobile=1 in a browser. It shares every store
   * and service with the desktop shell; only the layout is its own.
   */
  import { flushSync, untrack } from "svelte";
  import "./lib/mobile/mobile.css";
  import MobileHome from "./lib/mobile/MobileHome.svelte";
  import MobileNote from "./lib/mobile/MobileNote.svelte";
  import MobileSettings from "./lib/mobile/MobileSettings.svelte";
  import MobileDeleted from "./lib/mobile/MobileDeleted.svelte";
  import DialogHost from "./lib/components/DialogHost.svelte";
  import SyncNotice from "./lib/components/SyncNotice.svelte";
  import ShareNotice from "./lib/components/ShareNotice.svelte";
  import DeletedNotice from "./lib/components/DeletedNotice.svelte";
  import ShareIncoming from "./lib/components/ShareIncoming.svelte";
  import { vaultStore } from "./lib/stores/vault.svelte";
  import { syncStore } from "./lib/stores/sync.svelte";
  import { shareInboxStore } from "./lib/stores/shareInbox.svelte";
  import { deletedStore } from "./lib/stores/deleted.svelte";
  import { themeStore } from "./lib/stores/theme.svelte";
  import { settingsStore, type AppSettings } from "./lib/stores/settings.svelte";
  import { dialogStore } from "./lib/stores/dialogs.svelte";
  import { savePhoto, photoFailureMessage } from "./lib/mobile/photo";

  /** Where the phone differs from the built-in defaults until the user says otherwise. */
  const PHONE_DEFAULTS: Partial<AppSettings> = { editorFontSize: 17 };

  let initialized = false;
  $effect(() => {
    if (initialized) return;
    initialized = true;
    untrack(() => {
      themeStore.init();
      settingsStore.init(PHONE_DEFAULTS);
      // Before the vault opens, so sync hears about it
      syncStore.start();
      // ...and so what other apps shared while this one was closed becomes
      // notes (#76). It looks at the share inbox at once, so the home screen
      // can say that something is on its way while the notes are read (#170)
      shareInboxStore.start();
      // Notes deleted more than 30 days ago go for good once the vault is open (#174)
      deletedStore.start();
      // With no vault to open, no run follows that look: the store takes back what it said
      void vaultStore.init().then(() => shareInboxStore.startUpEnded());
    });
  });

  // There is no file watcher on the phone, and iOS may suspend or kill the
  // app any time it is in the background. So: write everything the moment
  // the app is hidden, and catch up with the disk when it comes back.
  // Sync follows both: a pass when the app is shown (what did the other
  // devices do?), and one when it is hidden, so a note jotted down and
  // pocketed still reaches the repository. On iOS the page is frozen about
  // a second after it is hidden, so there the native side asks for time and
  // runs the same step through a hook (services/background.ts); the two
  // calls become one pass. If iOS cuts it short anyway, that is safe: the
  // next pass picks up wherever it stopped.
  //
  // Coming back is also when shares from other apps arrive (#76): the share
  // sheet runs while this app is in the background or closed, so the inbox
  // is emptied before the pass, which then carries the new notes along.
  async function comeToFront() {
    // In the debug log, the wait for a shared note is read from this line to
    // "[share] … on the grid" (#170)
    console.log("[app] came to the front");
    // Beside the re-read of the folder, not after it: the home screen says
    // that something is on its way from the first moment
    void shareInboxStore.look();
    try {
      await vaultStore.refreshFromDisk();
    } catch (e) {
      // The shares and the pass do not hang on this: each looks at the disk itself
      console.error("[app] catching up with the disk failed:", e instanceof Error ? e.message : String(e));
    }
    await shareInboxStore.drain();
    await syncStore.request();
  }

  $effect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        shareInboxStore.putAway();
        void syncStore.beforeSuspend();
      } else void comeToFront();
    };
    const onPageHide = () => void vaultStore.flushAll();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    };
  });

  const note = $derived(vaultStore.activeFile);
  let settingsOpen = $state(false);
  /** Open Settings straight on its Sync screen (from a sync notice, or the menu while sync needs an answer). */
  let settingsOnSync = $state(false);
  /** The Recently deleted screen (#174). */
  let deletedOpen = $state(false);
  /** Something covers the home screen. */
  const covered = $derived(!!note || settingsOpen || deletedOpen);

  function openSettings(onSync = false) {
    settingsOnSync = onSync;
    settingsOpen = true;
  }

  /** The open note's editor focus function, handed up by MobileNote. */
  let focusEditor: ((atEnd?: boolean) => void) | null = null;

  /**
   * Start a new note and put the cursor in it. Everything here is
   * synchronous: iOS only raises the keyboard for a focus made inside the
   * tap, so the note screen is mounted and focused before this returns. The
   * note is a draft; nothing is written until something is typed.
   */
  function newNote(checklist = false) {
    const dir = vaultStore.quickNoteDir();
    if (!dir) return;
    focusEditor = null;
    vaultStore.createDraft(dir, checklist ? "- [ ] " : "");
    flushSync(); // sets focusEditor, which the type checker cannot know
    (focusEditor as ((atEnd?: boolean) => void) | null)?.(true);
  }

  /**
   * Start a new note from a picture (the 📷 button on the home bar, #75).
   * The picker has already closed: there is no note until a picture came
   * back, so cancelling leaves nothing. The picture is written first and the
   * note second; a note on disk never points at a picture that is not there.
   */
  let photoBusy = $state(false);
  async function newPhotoNote(picked: File) {
    const dir = vaultStore.quickNoteDir();
    if (!dir || photoBusy) return;
    photoBusy = true;
    try {
      let markdown: string;
      try {
        markdown = await savePhoto(picked);
      } catch (e) {
        console.error("[photo] new note from a photo failed:", e);
        await dialogStore.alert(photoFailureMessage(e));
        return;
      }
      const draft = vaultStore.createDraft(dir, `${markdown}\n`);
      try {
        if (draft) await vaultStore.flush(draft.path);
      } catch (e) {
        console.error("[photo] saving the new note failed:", e);
        await dialogStore.alert(
          "The photo was saved, but its note could not be just now. The note is open; it is saved again when you leave it.",
        );
      }
    } finally {
      photoBusy = false;
    }
  }

  // ---- status bar contrast (see .m-statusbar in mobile.css) ----
  let shellEl: HTMLDivElement;
  let statusBarContrast = $state(false);

  /** True for a CSS rgb()/rgba() colour that is dark; null when it is transparent or unreadable. */
  function isDark(color: string): boolean | null {
    const m = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)/.exec(color);
    if (!m) return null;
    if (m[4] !== undefined && parseFloat(m[4]) === 0) return null;
    const [r, g, b] = [m[1], m[2], m[3]].map(Number);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5;
  }

  $effect(() => {
    void themeStore.current; // re-check when the theme changes
    void note; // ...and when the screen (and so the top bar) changes
    const system = window.matchMedia?.("(prefers-color-scheme: dark)");
    const check = () => {
      const bar = shellEl?.querySelector(".m-bar");
      const barDark =
        (bar && isDark(getComputedStyle(bar).backgroundColor)) ??
        isDark(getComputedStyle(document.body).backgroundColor);
      // iOS picks the status bar text colour from the system mode
      statusBarContrast = barDark !== null && barDark !== (system?.matches ?? false);
    };
    // After the theme's CSS has applied
    const frame = requestAnimationFrame(check);
    system?.addEventListener?.("change", check);
    return () => {
      cancelAnimationFrame(frame);
      system?.removeEventListener?.("change", check);
    };
  });
</script>

<div class="m-shell" bind:this={shellEl}>
  <!-- Home stays mounted under an open note, so its scroll position and
       filters are as you left them when you come back -->
  <div class="m-layer" class:m-layer-covered={covered} inert={covered}>
    <MobileHome
      onnew={newNote}
      onphoto={newPhotoNote}
      {photoBusy}
      ondeleted={() => (deletedOpen = true)}
      onsettings={() => openSettings()}
      onsync={() => openSettings(true)}
    />
  </div>

  {#if note}
    <!-- Keyed on the note object: a different note gets a fresh editor (and
         undo history); a rename keeps the same object and so the same editor -->
    {#key note}
      <MobileNote file={note} onfocusready={(focus) => (focusEditor = focus)} />
    {/key}
  {/if}

  {#if settingsOpen}
    <MobileSettings startOnSync={settingsOnSync} onclose={() => (settingsOpen = false)} />
  {/if}

  {#if deletedOpen}
    <MobileDeleted onclose={() => (deletedOpen = false)} />
  {/if}

  {#if !covered}
    <div class="m-notice">
      <DeletedNotice />
      <ShareIncoming />
      <ShareNotice onshow={() => openSettings()} />
      <SyncNotice onshow={() => openSettings(true)} />
    </div>
  {/if}

  <div class="m-statusbar" class:m-statusbar-contrast={statusBarContrast}></div>
</div>

<DialogHost />

<style>
  .m-layer {
    position: absolute;
    inset: 0;
  }
  /* Hidden, not removed: display:none would throw away the scroll position */
  .m-layer-covered {
    visibility: hidden;
  }

  /* Notices (a sync conflict, a shared item that was set aside) and the
     line that says a shared note is on its way float over the home grid,
     clear of the bottom bar. The strip itself takes no taps (each notice
     does, the line does not), so the grid beside the short line stays in
     reach */
  .m-notice {
    pointer-events: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
    position: absolute;
    left: calc(12px + env(safe-area-inset-left));
    right: calc(12px + env(safe-area-inset-right));
    bottom: calc(84px + env(safe-area-inset-bottom));
    z-index: 15;
  }
</style>

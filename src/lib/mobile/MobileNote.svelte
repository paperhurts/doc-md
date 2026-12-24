<script lang="ts">
  import { untrack } from "svelte";
  import Editor from "../components/Editor.svelte";
  import KeyboardToolbar from "./KeyboardToolbar.svelte";
  import PhotoPicker from "./PhotoPicker.svelte";
  import BottomSheet from "./BottomSheet.svelte";
  import LabelsSheet from "./LabelsSheet.svelte";
  import Icon from "./Icon.svelte";
  import { vaultStore, type OpenFile } from "../stores/vault.svelte";
  import { settingsStore } from "../stores/settings.svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { deletedStore } from "../stores/deleted.svelte";
  import { KEPT_DAYS, failedText } from "../services/deleted";
  import { splitFrontmatter, composeNote, isPinned, isArchived, setFlag } from "../services/frontmatter";
  import { resolveImageSrc } from "../services/images";
  import { noteStem } from "../services/paths";
  import { isTimestampName } from "../services/noteNames";
  import { blockInsertion, type EditorCommand } from "../editor/toolbar";
  import { savePastedPicture, savePhoto, photoFailureMessage } from "./photo";
  import { phoneEditorExtensions } from "./editorExtensions";
  import { editedLabel } from "./format";

  let {
    file,
    onfocusready,
  }: {
    /** The open note. The same object for as long as this screen is up, across renames. */
    file: OpenFile;
    /** Hands out the editor's focus function (the shell focuses a new note inside the tap). */
    onfocusready?: (focus: (atEnd?: boolean) => void) => void;
  } = $props();

  // ------------------------------------------------------------- the text
  // The editor works on the body alone; the frontmatter block (pinned,
  // archived, tags) stays out of sight and is put back on every change.
  // Split ONCE, here: re-deriving the split from the whole note on each
  // keystroke would swallow a "---" block the user types at the top the
  // moment it became valid frontmatter, deleting it from under the cursor.
  const initial = splitFrontmatter(untrack(() => file.content));
  let block = $state(initial.block);
  let body = $state(initial.body);
  /** The note text as we last produced it. Anything else in `file.content` came from outside. */
  let lastComposed = untrack(() => file.content);

  $effect(() => {
    const content = file.content;
    if (content === lastComposed) return;
    // Changed from outside the editor: a pin or label edit, or a refresh
    // from disk. Take the new split; the editor re-syncs only if the body moved.
    lastComposed = content;
    const next = splitFrontmatter(content);
    untrack(() => {
      block = next.block;
      body = next.body;
    });
  });

  function handleChange(newBody: string) {
    body = newBody;
    lastComposed = composeNote(block, newBody);
    vaultStore.updateContent(file.path, lastComposed);
    vaultStore.scheduleSave(file.path);
  }

  async function handlePasteImage(blob: File): Promise<string | null> {
    try {
      return await savePastedPicture(blob);
    } catch (e) {
      console.error("[note] paste image failed:", e);
      // Nothing was saved; a paste that silently does nothing looks like a bug
      void dialogStore.alert(photoFailureMessage(e));
      return null;
    }
  }

  // ---------------------------------------------------------------- photos
  // The 📷 button on the keyboard toolbar (#75): the picture is shrunk,
  // saved to the attachment folder, and its link put at the cursor. The
  // picture is written before the note, so a note on disk never points at a
  // picture that is not there.
  let photoPicker: PhotoPicker;
  let photoBusy = $state(false);
  /** The editor's insert function; answers false once this screen (and its editor) is gone. */
  let insertAtCursor: ((text: string, options?: { block?: boolean }) => boolean) | undefined;

  function pickPhoto() {
    if (photoBusy) return;
    // Not waited for: the picker has to open inside this tap. Saving first
    // matters all the same. The camera is heavy, and if iOS reloads this
    // page while it is up, only what is on disk comes back.
    void vaultStore.flushAll();
    photoPicker.open();
  }

  async function handlePhoto(picked: File) {
    if (photoBusy) return;
    photoBusy = true;
    // Held here: if the note is closed while the picture is being prepared,
    // this screen is gone and so is its `file` prop. The object itself lives
    // on, and still knows the note's path.
    const note = file;
    try {
      let markdown: string;
      try {
        markdown = await savePhoto(picked);
      } catch (e) {
        console.error("[note] photo failed:", e);
        await dialogStore.alert(photoFailureMessage(e));
        return;
      }
      try {
        if (insertAtCursor?.(markdown, { block: true })) {
          // Now, not after the auto-save delay: a new note becomes a file here
          await vaultStore.flush(note.path);
        } else if (!(await vaultStore.editNote(note.path, (content) => appendBlock(content, markdown)))) {
          // The note was closed while the picture was being prepared, and is
          // gone or cannot be written. The user has been told which
          await dialogStore.alert("The photo is not in a note, but it was saved to your attachments.");
        }
      } catch (e) {
        console.error("[note] saving the note after a photo failed:", e);
        await dialogStore.alert(
          "The photo is in the note, but the note could not be saved just now. It is saved again when you leave the note.",
        );
      }
    } finally {
      photoBusy = false;
    }
  }

  /** `block` on a line of its own at the end of a note (the note was closed meanwhile). */
  function appendBlock(content: string, block: string): string {
    const change = blockInsertion(content, content.length, content.length, block);
    return content.slice(0, change.from) + change.insert + content.slice(change.to);
  }

  // Read once: the editor is created once per note
  const editorExtensions = phoneEditorExtensions({
    autocorrect: untrack(() => settingsStore.settings.mobileAutocorrect),
  });

  let runCommand: ((command: EditorCommand) => void) | undefined;

  // ------------------------------------------------------------ the title
  // The title is the file name. An untitled note (timestamp name) shows an
  // empty field.
  const titleOf = (path: string) => {
    const stem = noteStem(path);
    return isTimestampName(stem) ? "" : stem;
  };
  let title = $state(titleOf(untrack(() => file.path)));
  /**
   * Something was typed in it that the note is not called yet. Only then does
   * it say how the note should be called: a name from elsewhere may be one
   * that nobody could type here, or be newer than the field (#254).
   */
  let titleTyped = false;
  let titleCommit: Promise<void> | null = null;

  $effect(() => {
    const now = titleOf(file.path);
    if (!titleTyped && !titleFocused) title = now;
  });

  /** Rename the note to match the title field. One at a time: blur and Back can both ask. */
  function commitTitle(): Promise<void> {
    titleCommit ??= (async () => {
      try {
        // Once more for what was typed meanwhile, unless the cursor is still
        // there: then leaving the field asks again
        while (titleTyped) {
          titleTyped = false;
          await vaultStore.renameToTitle(file.path, title);
          if (titleFocused) break;
        }
      } finally {
        // Shows the cleaned-up name; an emptied title goes back to what it was.
        // Not under the hands of whoever is still typing it
        if (!titleFocused) title = titleOf(file.path);
        titleCommit = null;
      }
    })();
    return titleCommit;
  }

  /**
   * The app is put away with the cursor still in the title: iOS may end it at
   * any moment, and nobody else knows of this text yet (#213). Before the app
   * saves everything, hence `capture` below.
   */
  function handleVisibility() {
    if (document.hidden && titleFocused) void commitTitle();
  }

  // --------------------------------------------------------------- actions
  const pinned = $derived(isPinned(file.content));
  const archived = $derived(isArchived(file.content));
  let menuOpen = $state(false);
  let labelsOpen = $state(false);

  async function back() {
    await commitTitle();
    // closeFile writes anything still waiting on the auto-save delay
    vaultStore.closeFile(file.path);
  }

  function togglePin() {
    void vaultStore.editNote(file.path, (c) => setFlag(c, "pinned", !isPinned(c)));
  }

  async function toggleArchive() {
    menuOpen = false;
    const archiving = !archived;
    await vaultStore.editNote(file.path, (c) => setFlag(c, "archived", archiving));
    // Like Keep: archiving puts the note away, so leave it
    if (archiving) await back();
  }

  async function remove() {
    menuOpen = false;
    const question = `Delete this note? It stays in Recently deleted for ${KEPT_DAYS} days.`;
    if (!(await dialogStore.confirm(question))) return;
    // A tap on a button does not take the cursor out of the title on iOS, and
    // a title may be all there is to keep (#213)
    await commitTitle();
    const failed = await deletedStore.deleteNotes([file.path]);
    if (failed.length > 0) await dialogStore.alert(failedText("delete", failed.length));
  }

  // ----------------------------------------------------------------- focus
  let editorEl: HTMLDivElement;
  let editorFocused = $state(false);
  let titleFocused = $state(false);

  function handleFocusIn(e: FocusEvent) {
    editorFocused = editorEl.contains(e.target as Node);
  }
  function handleFocusOut() {
    // activeElement only settles after the event
    setTimeout(() => {
      editorFocused = !!editorEl && editorEl.contains(document.activeElement);
    }, 0);
  }

  const edited = $derived(
    editedLabel(vaultStore.notes.find((n) => n.path === file.path)?.modified ?? 0),
  );
</script>

<svelte:document onvisibilitychangecapture={handleVisibility} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="m-screen m-note" onfocusin={handleFocusIn} onfocusout={handleFocusOut}>
  <header class="m-bar">
    <button type="button" class="m-icon-btn" aria-label="Back to notes" onclick={back}>
      <Icon name="back" />
    </button>
    <input
      class="m-title"
      type="text"
      bind:value={title}
      placeholder="Title"
      aria-label="Title"
      autocapitalize="sentences"
      autocomplete="off"
      enterkeyhint="done"
      oninput={() => (titleTyped = true)}
      onfocus={() => (titleFocused = true)}
      onblur={() => {
        titleFocused = false;
        void commitTitle();
      }}
      onkeydown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
    />
    <button
      type="button"
      class="m-icon-btn"
      class:m-on={pinned}
      aria-label={pinned ? "Unpin" : "Pin"}
      aria-pressed={pinned}
      onclick={togglePin}
    >
      <Icon name="pin" filled={pinned} />
    </button>
    <button type="button" class="m-icon-btn" aria-label="More" onclick={() => (menuOpen = true)}>
      <Icon name="more" />
    </button>
  </header>

  <div class="m-note-editor" bind:this={editorEl}>
    <Editor
      content={body}
      livePreview={true}
      listWidgetsOnActiveLine={true}
      extraExtensions={editorExtensions}
      resolveImage={(src) => resolveImageSrc(src, vaultStore.vault?.path ?? "")}
      onchange={handleChange}
      onsave={() => void vaultStore.saveNow(file.path)}
      onformatready={(handler) => (runCommand = handler)}
      oninsertready={(handler) => (insertAtCursor = handler)}
      onfocusready={(focus) => onfocusready?.(focus)}
      onpasteimage={handlePasteImage}
    />
  </div>

  <!-- Kept mounted and only hidden, so a focus flicker can't remove a
       button between the touch and its click -->
  <div hidden={!editorFocused}>
    <KeyboardToolbar oncommand={(command) => runCommand?.(command)} onphoto={pickPhoto} {photoBusy} />
  </div>
  {#if !editorFocused && !titleFocused}
    <div class="m-note-footer">
      {#if archived}<span class="m-note-flag">Archived</span>{/if}
      <span role="status">{photoBusy ? "Adding photo…" : edited || (file.draft ? "New note" : "")}</span>
    </div>
  {/if}

  <PhotoPicker bind:this={photoPicker} onpick={handlePhoto} />

  <BottomSheet open={menuOpen} onclose={() => (menuOpen = false)}>
    <button
      type="button"
      class="sheet-row"
      onclick={() => {
        menuOpen = false;
        labelsOpen = true;
      }}
    >
      <Icon name="label" /><span class="sheet-row-text">Labels</span>
    </button>
    <button type="button" class="sheet-row" onclick={toggleArchive}>
      <Icon name="archive" /><span class="sheet-row-text">{archived ? "Unarchive" : "Archive"}</span>
    </button>
    <button type="button" class="sheet-row sheet-row-danger" onclick={remove}>
      <Icon name="trash" /><span class="sheet-row-text">Delete</span>
    </button>
  </BottomSheet>

  <LabelsSheet paths={[file.path]} open={labelsOpen} onclose={() => (labelsOpen = false)} />
</div>

<style>
  .m-note {
    z-index: 10;
    background: var(--bg-primary);
  }

  .m-title {
    flex: 1;
    min-width: 0;
    height: 40px;
    padding: 0 6px;
    border: none;
    background: transparent;
    color: inherit;
    font-family: var(--font-heading);
    /* 16px+ or iOS zooms the page on focus */
    font-size: 18px;
    font-weight: 600;
    outline: none;
    text-overflow: ellipsis;
  }
  .m-title::placeholder {
    color: var(--text-secondary);
    font-weight: 400;
    opacity: 0.7;
  }

  .m-note-editor {
    flex: 1;
    min-height: 0;
    padding: 0 env(safe-area-inset-right) 0 env(safe-area-inset-left);
  }

  .m-note-footer {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    flex-shrink: 0;
    min-height: 34px;
    padding: 4px 16px max(6px, env(safe-area-inset-bottom));
    font-size: 12px;
    color: var(--text-secondary);
    border-top: 1px solid var(--border);
    background: var(--bg-secondary);
  }
  .m-note-flag {
    padding: 1px 8px;
    border-radius: 999px;
    background: var(--tag-bg);
    color: var(--tag-color);
  }
</style>

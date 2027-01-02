# Changelog

## Unreleased

### Features
- **Computer: select several files and folders, move them, and get deleted ones back** (#174) — click with Ctrl (⌘ on a Mac) or Shift in the file list, then right-click to move or delete all of them in one go.
  - Deleting is no longer final. Notes, other files and whole folders stay in Recently deleted for 30 days, with Undo right after the delete. Until now the computer removed them at once. Open the list from the line under the file list or from the command palette.
  - Notes that you delete on another device are kept there too, as on the phone.
  - **Move to…** in the right-click menu, for one item or many. Nothing is ever replaced.
  - What cannot be kept (more than 200 MB on another drive than the app's data) stays where it is, and is deleted for good only after a second question. A folder is deleted for good whole or not at all.
- **Mac: no autocorrect where you type to find something** (#276) — in "Move to…", the command palette, Search, and when you rename a file. "wor" turned into "For".
- **Phone: select several notes at once, and get deleted notes back** (#174) — press and hold a card to select it, tap others to add them, then Pin, Labels, Archive or Delete all of them in one go. This replaces the menu that came up when you held a card.
  - Select all takes what the screen shows: search for a word or tap a label first. In a search, near matches (a word with a letter off) are only added when you tap a second time.
  - Delete asks once, says how many, and offers Undo. Deleted notes stay on the phone for 30 days under ☰ → Recently deleted, where you can put them back or delete them for good. Until now, a deleted note was gone from the phone at once.
  - Notes deleted on another device are kept there too when the delete reaches the phone.
  - All of it goes to your other devices as one change, not one per note.
  - In Labels, the list shows the matching labels while you type (#273). A name that is there already in other capitals gives the notes that label, not a second one.
  - The phone now saves a note in one step: if iOS closes the app in the middle, you have the old note or the new one, never half of one (#93).
- **Share into doc-md on the iPhone** (#76) — doc-md is in the share sheet of other apps: a link from Safari, selected text, or pictures from Photos (up to ten at once) become a new note. Choose doc-md, add a line of your own if you like, tap Save; the note is there the next time doc-md is opened, dated when you shared it.
  - A link carries the page's title. Text arrives as it was. Pictures get the same treatment as photos: made smaller, with location and camera details removed.
  - Sharing works while doc-md is closed. A share reaches your other devices once doc-md has been opened on the phone, and the share card says so: "Syncs when you open doc-md" (#164).
  - Nothing shared is thrown away: if something cannot be turned into a note (a picture the phone cannot read, say), doc-md says so once and keeps it under Settings → Shared items, where you can try again or delete it.
  - If the app is stopped in the middle, the next start finishes the job: every share becomes one note, not none and not two.
- **Preview mode shows escaped characters as themselves** — `\<`, `\*`, `` \` `` and the like show without their backslash away from the line you are editing, as the Split preview always did; the cards on the phone's home grid do the same. A link whose text holds an address keeps it: only the link's destination is hidden.
- **Photos on the phone** (#75) — a camera button on the toolbar above the keyboard puts a photo into the note you are in, and one on the home bar starts a new note from a photo. Take one, or choose from your library or Files.
  - Each picture is made smaller before it is saved (a JPEG of at most 2048 pixels on its longer side), so photos do not bloat your notes or slow sync down.
  - Its location, time and camera details are removed. Your notes go to a GitHub repository; where a photo was taken does not. Anything of that kind is cut out of the file, and the file is checked once more before it is saved.
  - A picture you paste into a note on the phone gets the same treatment. A pasted PNG, such as a screenshot, keeps every pixel and loses only its extra data. Pasting on a computer is unchanged (#153).
  - The picture is saved before the note, so a note never points at a picture that is missing; cancelling the picker leaves nothing behind.
- **Import from Google Keep** (#74) — bring your Keep notes in from a Google Takeout export. On a computer, run **Import from Google Keep…** from the command palette and choose the unzipped `Takeout/Keep` folder; with sync on, the notes reach the phone by themselves.
  - Checklists become checkboxes, labels become tags, pinned and archived notes stay pinned and archived, pictures are copied to `attachments/keep/` and shown in the note, voice recordings are linked, and link previews become a Links list. Notes in Keep's trash are skipped.
  - Each note keeps the date it was last edited in Keep, so the newest-first grid on the phone is in the order you know.
  - The app shows what it found before writing anything, and reports afterwards: imported, pictures, skipped, and any file it could not import, by name.
  - Nothing in the vault is replaced (a taken name gets a number), and running the import again does not import anything twice.
  - Notes with nothing in them (no title, no text, nothing attached) are skipped and counted, so they do not arrive as blank cards.
  - Not carried over: note colours, who a note was shared with, reminders, and bold / italics / headings inside a note (#125). Steps: README → "Import from Google Keep".
- **Sync between devices** (#21) — connect a vault to a private GitHub repository that you own (Settings → Sync) and it stays in step on every device: when the app starts, about 20 seconds after you stop editing, whenever the phone app is opened or put away, and on a computer on window focus and about every 5 minutes, also while its window is hidden. "Sync now" does it at once.
  - Connecting shows what it will do first (files to upload, to download, in both) and never deletes or overwrites: a note that exists on both sides with different text is kept twice.
  - Two devices editing different lines of a note are merged, including ticks on neighbouring checklist items. Editing the same line keeps both versions: the other device's is saved beside the note as `Name (conflict from <device> <date> <time>).md`, with a notice and a list in Settings → Sync. An edit always beats a delete.
  - A pulled note keeps the time it was last edited on the other device, so the phone's newest-first grid stays in order.
  - On the iPhone, a note written and put away at once is on its way within seconds: the app asks iOS for the short time it grants to finish work, instead of being frozen mid-sync until it is next opened.
  - The access token (fine-grained, one repository, Contents: Read and write) is kept in the operating system's keychain and can only be used for that repository. A public repository is refused.
  - Set-up and details: README → "Sync between devices".
- **iPhone app** (#71, #72) — doc-md runs on iOS, built in CI and installed through TestFlight. The vault is the app's own folder, visible in Files → On My iPhone → doc-md.
- **Keep-style phone UI** (#73) — a home grid of note cards (pinned first, newest first), search that narrows the grid as you type, label chips, and a menu with Archive, labels and folders. Notes open full screen with a title field, tappable checkboxes, and a toolbar above the keyboard (checklist, bullet, heading, bold, italic, `[[`, `#`, undo, redo). Pin, archive, labels and delete from the note or by pressing and holding a card. Pin, archive and labels are stored in the note's frontmatter, so desktop sees them too.
- **Open notes come back after a restart** (#84) — the desktop app reopens the tabs you had open, with the same one active; the phone reopens the note you were in when iOS reloads the app.

### Fixes
- **Mac: ⌘Q no longer loses what you typed last** (#196). It ended doc-md on the spot, and with it went what was typed in the last second. Now ⌘Q, Quit in the Dock, and signing out, restarting or shutting down save everything first, sticky notes too, as Quit in the tray menu does. If a note cannot be saved, doc-md asks, and "Go back" stops the sign-out.
- **What you type on a board stays** (#216, #225, #226, #236, #239, #245, #246, #249). A card or column title that was still being typed was lost when the note changed, doc-md ended or another vault was opened; opening another note with a key while typing wrote the whole board into that note; and only the first line of a card's text stayed on the card. Now an open box stays open when the note changes on another device, is saved before anything closes, and line breaks in it become spaces. Renaming two columns one after the other names the right ones, deleting a column asks again if it got other cards meanwhile, and a board with Windows line endings shows its columns.
- **The last words of a recording are kept** (#221, #227, #237, #247, #248, #257). What was said just before Stop, before another note was opened or before Quit gets into its note; Quit waits up to ten seconds for it, then asks. Renaming the note no longer ends the recording, and none can be left running without a way to stop it. If another vault cannot be opened because a note is not saved, the recording goes on; if the folder itself cannot be opened, doc-md says that the recording has ended (#257).
- **A rename that changes only capitals works** (#184, #220, #230, #232, #241, #250, #251, #253). On Windows it did nothing. With sync, `plan.md` renamed to `Plan.md` could leave two notes, and in the end none; a renamed folder did not arrive on a Mac. Every device now takes over the new spelling, and an open note, search and the links follow it, also when another program does the renaming. All your devices need this version for it. The first sync after the update also brings back a note that the older version had dropped from a computer that way (#262); if something new has its old name meanwhile, Settings → Sync lists it instead. That list now stays as long as the reason does; it used to be empty again after a minute (#270).
- **Sync asks before it deletes a large part of your notes everywhere** (#188). If another folder or drive was at the place of your notes, or a cloud program had emptied the folder, sync took all of them for deleted, and deleted them from GitHub and then from your other devices. Now it stops when half or more of the files are missing (at least five), or more than a hundred, and Settings → Sync asks: **Bring them back**, or **Delete them everywhere**. Until you choose nothing is sent, fetched or deleted, and if the right folder is back, sync carries on by itself. What you delete in doc-md itself needs no second answer.
- **Notes that sync brings back all come back** (#292). If doc-md was closed while it did that, the rest was deleted from GitHub the next time.
- **More ways in which sync took notes for deleted are closed** (#217, #234, #235, #252): a folder that another program renames to a name doc-md hides (`target`, `node_modules`, a dot in front), and a folder that is moved or replaced by a link just while sync looks at the notes. doc-md itself no longer gives a folder such a name, nor does one from Settings (#233), which now says where the notes go instead (#264), and a new folder `Target` no longer leads into a hidden `target` on Windows and macOS (#244).
- **Deleting or renaming a link in the file list touches only the link** (#218), not the folder it points to. And no path leads out of the vault by way of a `/` in Windows' long form (#231).
- **A save that breaks off leaves the note as it was** (#212). With a full disk, half a note could be left, and the next save made that final.
- **A save that fails is always said, and tried again** (#215, #238, #257): also with Ctrl+S, when pinning, archiving or labelling, and when the window is closed to the tray. Once per failure, not twice; and a screenshot that is already in the open daily note is no longer called "not added".
- **Phone: a text shared from another app arrives once** (#271). Text from Gemini could stand in the note twice: the phone hands it over in two copies that look the same but differ in a character nobody sees. That character no longer gets into the note either. Several texts shared at once arrive once, too, and one that you delete from the share card stays out. So does a phone number or mail address that an app hands over in two ways.
- **Phone: a new note that only has a title is kept** (#213), also when you put the app away while the cursor is still in the title. It was thrown away.
- **Phone: only a title that you type renames a note** (#254). Opening a note called `C# notes` and going back renamed it, and going back could undo a rename from another device.
- **Phone: deleting a new, empty note** can no longer take the next new note with it (#255).
- **Notes with Windows line endings** (#214), as Notepad writes them, no longer get an extra empty line when another program changes them, or a needless second copy.
- **One note, one tab** (#219, #222, #224, #242, #243, #256). Two open notes could end up with the same path, and one wrote over the other, or the window was no longer redrawn. In a vault on a network share no note could be opened, and in one that is a whole drive notes opened twice.
- **A key pressed and taken back while another program writes** no longer leaves the older text on the screen (#223).
- **Search shows a note's HTML as text** (#229). In one case it was put into the page as HTML.
- **Ctrl+Shift+Z redoes on Windows, too** (#258). Only Ctrl+Y did.
- **Pasted pictures and screenshots use the attachment folder as the disk spells it** (#154), so that a phone finds them.
- **doc-md runs only once at a time on a computer** (#185). Closing the window only hides it, so it was easy to start a second copy; both then synced the same notes, and Disconnect in one did not stop the other. Starting doc-md again now brings the running window back.
- **The main window can always be brought back** (#190). With "Close to tray" off and a sticky note open, closing the main window left doc-md running with no way to its window. It is now only hidden then, comes back from the tray or with a second start, and doc-md ends when the last sticky note is closed. On a Mac, choosing doc-md in the Dock brings back a window that was closed to the menu bar.
- **Text is no longer lost at the moment something closes** (#191). Quit, the window's X, un-sticking a sticky note, closing a tab and opening another vault all save first. If a note cannot be saved (the disk is full, the drive is gone), doc-md says which one and does not go on without you. Reloading the window asks first while something is unsaved. From the moment doc-md quits, nothing more can be typed; if you choose "Go back", everything goes on where it was.
- **A note closed and opened again at once shows what you typed** (#197). If saving was slow, the older text came back, and the next key saved it over the newer one. Saving no longer waits for pictures that sync is downloading.
- **A daily note that cannot be read is left alone** (#198). A note in another encoding, or one in use by another program, was replaced with an empty one from the template.
- **A note that changes in two places at once keeps both changes** (#203, #204). A note can be open in the main window and as a sticky note, and sync and other programs write to it as well. Saving now looks at what the file holds first: other lines are brought together; if the same lines were changed, your text stays in the note and the other version is kept next to it, and doc-md says where, in a sticky note too (#263). The main window used to write its text over everything else.
- **A colon in a new note's name no longer hides the note** (#202). On Windows, `Meeting: plan` was written where neither doc-md nor Explorer shows it. Characters that Windows does not allow are now taken out (`Meeting plan`), and if a note cannot be created, doc-md says why. Notes with very long names can be saved again (#210).
- **Renaming or deleting a folder with an open note in it** (#205) moves or closes that note too. It used to stay open under the old path and bring the old folder back. If a note cannot be deleted, it stays open with what you typed (#208).
- **If saving fails while you type, doc-md says so** (#211), once, and tries again when you go on.
- **The folder for daily notes can be written with `/` or `\`, at the end too, and in any capitals** (#206). Some spellings opened the same daily note twice, or put it where sync and the file list did not find it.
- **Coming back to doc-md no longer closes a note you have just started, or shows an older text** for a moment after sync has brought a newer one (#207).
- **Notes that iCloud has moved off a Mac's disk are not taken for deleted** (#209; macOS 13 and older).
- **A sticky note keeps what another device changed** (#199), also when you press a key in the moment it saves.
- **Replacing a synced folder with a link no longer deletes it from GitHub and your other devices** (#200). The same goes for a folder that cannot be read. Settings → Sync names what is left out, and what changed there meanwhile arrives once it can be read again. If you then rename or remove the link, its notes come back from GitHub.
- **A note that cannot be opened says why** (#201). A click on it did nothing.
- **Changes made by another program while a vault is opening are noticed** (#192). They were missed, and the next keystroke wrote the older text back over them.
- **A folder that Windows does not let programs read no longer keeps a whole vault from being listed** (#193), such as "My Music" inside Documents. If a vault cannot be listed at all, the sidebar says why, no longer shows the notes of the vault before, and its open tabs are remembered.
- **Notes that were deleted or renamed by another program leave the graph, the backlinks and the links** (#194).
- **After deleting and reinstalling the app, a connection you had not agreed to does not start syncing** (#195). iPhones keep an app's token when the app is deleted.
- **Opening another vault while one is still loading no longer mixes the two** (#189): the later one could show the earlier one's files, links and search results. A folder that cannot be opened leaves the open vault as it was.
- **Your go-ahead for syncing is kept with the connection** (#186). It was remembered in a separate place, which could be missing, late or belong to another vault when you switched vaults while connecting or disconnecting. The part of doc-md that talks to GitHub now checks it itself before anything is sent, and an attempt to connect that you gave up can no longer replace or remove a connection made after it. Connections you already have carry on as they are.
- **A token that could not be removed is now reported properly** (#187): the message stays until the token is gone, is shown for the right vault, and has a button to try again.
- **Connecting to sync waits for your go-ahead, without a gap** (#180). While doc-md was still working out what connecting would do, it already counted as connected: the connected screen showed for a moment, and a sync could start before you had seen the preview. Now nothing is uploaded or downloaded until you choose Combine and sync. Cancel and Disconnect stop syncing at once in the same way, a sync that is already running included (#182); if the token cannot be removed from the keychain, doc-md says so and tries again at its next start, instead of carrying on syncing.
- **Phone: a shared note no longer looks lost while it is on its way** (#170) — after sharing into doc-md and opening it, nothing said that the note was being added, and it could appear a moment after the rest. A small line above the bottom bar now says "Adding 1 shared item…" from the moment doc-md sees the share until the note is on the grid, also while it still says "Opening your notes…". When the note is there within a quarter of a second, nothing is shown.
  - Coming back to doc-md no longer skips shared items and sync when re-reading the notes folder fails.
  - The debug log (Settings → Debug log) now holds the times: how long taking the shares in took, and how long after the app started or came to the front the note was on the grid.
- **Opening a large vault takes less waiting** (#168). To build its index the app asked the backend for each note separately, one after the other; it now gets the text of up to 200 notes per call. On an iPhone with a large notes folder that read took about 0.7 to 1.2 seconds, during which the home screen says "Opening your notes…"; it now takes a little under half a second.
- **Phone: no more bare cards on opening** (#165) — with a large notes folder, the home grid first showed every note as a title with "Empty note", without pins, labels or pictures, and changed into the real grid a moment later. It now says "Opening your notes…" until the notes have been read, then shows them as they are.
- **Sync no longer looks disconnected when the keychain could not be read** (#158). If the app was started while the computer was asleep, or the system's keychain prompt was closed, denied or left open, Settings → Sync used to show the empty Connect form, as if sync had never been set up, until the app was restarted. The saved connection was there all along. Now it says "Keychain could not be read" (or "Waiting for the keychain") with the reason, for example that the Mac was asleep, and a **Try again** button; on a computer the top bar says so too. Unless you said no to the prompt yourself, the app also asks again by itself when you come back to its window and every five minutes; after a no it waits for Try again. Then it carries on syncing where it left off. Nothing has to be typed again.
  - Why it mattered: connecting again starts over as a first connect, after which a note deleted on another device could come back.
  - An unanswered keychain prompt no longer makes the app ask the keychain a second time.
- **Closing the command palette, search, Settings, the graph or a dialog puts the cursor back in the note** (#129, #131). After Esc the note used to have no cursor, and typing went nowhere until you clicked into it again. The same holds after a command from the palette, and after opening a note from the palette, search or the graph: the cursor is in that note.
- **Settings and the graph take the keyboard while they are open** (#131). Opened with Ctrl+, from a note, Settings used to leave the cursor in the note behind it: typing changed that note, and Esc did not close Settings.
- **Confirm and alert dialogs answer to Enter (OK) and Esc (Cancel)** (#131). The keys used to go to whatever was behind the dialog.
- **A key pressed in a "name this note" dialog no longer also answers a dialog waiting behind it** (#132).
- **The command palette, search and "name this note" take the keyboard the moment they appear** (#147). They used to take it 50 ms later, and a key that arrived in between was typed into the note behind them.
- **Ctrl+D no longer selects the word under the cursor before opening the daily note** (#101). With the cursor in a word, the editor ran its own command for the key (select the next occurrence) as well as the app's. ⌘D on a Mac did the same.
- **Split view: lines stay lines** (#124). The rendered pane used to join lines that had no blank line between them into one paragraph, so a note typed line by line read as one run-on sentence. Each line break now shows as typed. A change to know about: lines you wrapped by hand inside one paragraph also stay separate lines now.
- **Split view: a checklist no longer shows `[ ]` next to each checkbox** (#126). The rendered pane drew the box and then the marker as text, "☐ [ ] Milk". The marker is gone; an empty task shows as a box as well.
- **Split view: frontmatter is no longer shown as a big heading** (#127). A note with `pinned`, `tags` or other frontmatter (every pinned, labelled or imported note) opened in Split with a rule and a line like "pinned: true tags: [shopping]" in heading size. The rendered pane now leaves the block out; the source pane and Preview mode show it as before.
- **The repository can be checked out on Windows again** (#145). One of the invented notes that the Google Keep import is tested with was a file named `CON.json`; Windows keeps that name for a device, so `git pull` stopped with "invalid path". The file has a plain name now, and a test fails if a file with such a name is ever added.
- **A note title that Windows reserves with an extension is now made safe** (found while building #74). `aux.notes`, `con.2024` and the like name a device on Windows whatever follows the dot, so a note with such a title could not be created or synced there. The file is now named `aux_.notes`; `CON` alone was already handled.
- **Ctrl+I (Cmd+I on a Mac) now italicises the selected text** (#100). The key used to grow the selection to the whole line and leave the text unchanged. Pressing it again removes the `_…_` markers. Contributed by paarthjawalkar (PR #109).
- **Undo right after switching tabs no longer replaces the note with the previous tab's text** (#91). Before, pressing Ctrl+Z in a tab you had just switched to brought back the other tab's text, and auto-save wrote it over the note. Each open note now has its own editor, so Undo only undoes edits made in the note you are looking at. A tab's undo history starts fresh each time you switch to it.
- **Undo no longer reverts changes that came from outside the editor** (#91): another program changing the open file, or transcript lines being added. Undoing one of those used to save the older text over the file. Your own edits from before such a change can still be undone.
- **The daily note is now picked by your local date** (#96). "Today" used to be the UTC date, so in US time zones Ctrl+D opened, and created, tomorrow's note from early evening on (7 pm Eastern in winter). A screenshot taken with no note open landed in tomorrow's note too. East of UTC the early morning got yesterday's note. The `{{date}}` and `{{datetime}}` template variables were off in the same hours and `{{datetime}}` showed UTC time; both are local now and always agree with `{{time}}`, `{{year}}`, `{{month}}` and `{{day}}`. Notes already created under the wrong date are left as they are.
- **macOS: Ctrl+D and Ctrl+K no longer change the note** (#97). With the cursor in the editor, Ctrl+D deleted the character after the cursor before opening the daily note, and Ctrl+K deleted the rest of the line before opening the command palette; auto-save then wrote the damaged note. Ctrl+Shift+F and Ctrl+Shift+E also grew the selection behind the search box and the view-mode switch. All four now only run the app's shortcut. Windows and Linux were not affected and behave as before.
- **Settings → Keyboard Shortcuts shows ⌘ on a Mac** (#97), and the README says which keys work on each platform.
- **macOS: ⌘Shift+F, ⌘Shift+G and ⌘Shift+E work** (#137). Search, the graph and the view-mode switch only answered to Ctrl on a Mac, although Settings and the README list them with ⌘. With ⌘ held, macOS reports the letter in lower case even while Shift is down, and the app accepted only the upper-case letter.
- **The app's shortcuts no longer depend on Caps Lock** (#137). With Caps Lock on, the letter arrives in the other case (Ctrl+K as "K"; on Windows and Linux Ctrl+Shift+F as "f"), so the command palette, daily note, save, search, graph and view-mode shortcuts could do nothing. The letter's case is ignored now, and Shift is read from the Shift key itself.
- **The graph shortcut no longer opens the editor's find bar as well** (#101). With the cursor in a note, Ctrl+Shift+G (⌘Shift+G on a Mac) opened the graph and, behind it, the editor's find bar, which took the keyboard focus and showed at the bottom of the graph. Only the graph opens now. In the editor, "find previous" is still Shift+F3, or Shift+Enter in the find bar.
- macOS: ⌘Shift+K, ⌘Shift+D and ⌘Shift+S no longer also open the command palette, open the daily note, or save (#137). They did so through the same quirk, on top of what those keys are for (⌘Shift+K deletes the line in the editor, ⌘Shift+S is strikethrough). ⌘ now behaves as Ctrl always did.
- **Command palette: arrow keys move one row at a time** (#106). Each key press was handled twice, so Down and Up skipped every second command, Enter on "Open file…" or "Switch theme…" went straight on to pick the first entry, and Escape inside one of those lists closed the palette instead of going back.
- **Command palette: the list scrolls with the arrow keys** (#106). The highlight used to walk off the bottom of the list, out of sight. The highlighted row now stays in view, and typing a filter or leaving a sub-list takes the list back to the top.
- **"New note" with a name that is already taken no longer replaces the existing note.** The new note gets a number ("Ideas 2").
- **Renaming a note onto another note's name is refused** instead of replacing that note.
- **Windows: deleting or renaming an open note from the file tree now closes or renames its tab** (#144). The tab used to stay as it was, and the next key typed in it wrote the deleted note back, or made a second copy under the old name. The same cause listed an edited note twice in search and kept the file tree from marking the open note.
- **Closing a tab right after typing no longer drops the last edit.** Edits still waiting on the auto-save delay are written when the tab closes, and before a rename.
- Renaming in the file tree keeps the vault's own path separator.
- **A formula written on one line as `$$…$$` is a block formula** (#135). It used to show as an inline formula with a `$` on each side, and a three-line block further down the note was merged with it into one formula that could not be read.

### Infrastructure
- Sync (#21): new Rust dependencies `keyring-core` with one keychain store per platform, `sha1`, and `ureq` on every platform (it was desktop-only, for the transcription model download); new npm dependency `node-diff3` (three-way merge).
- Tauri 2.10 → 2.13 (required for iOS 27); iOS builds on Xcode 27.
- Dependencies brought up to date; `npm audit` reports no advisories (#133; it reported 13, one of them critical, in the dev server). Vite 8.0 → 8.4, Vitest 4.1.12, Svelte 5.63, markdown-it 14.3.4, KaTeX 0.16 → 0.19.1.
- Auto-save, rename and delete run on a single write queue in the vault store.
- The file listing reports each file's modified time.
- 178 new frontend tests and 4 new Rust tests.

## v0.3.0 — 2026-08-12

### Features
- **Screenshot capture** (#47) — press Ctrl+Shift+S anywhere (even with doc-md in the tray, OneNote-style): the screen freezes, drag a region, and the shot lands in `attachments/` with a link inserted at the cursor — or appended to today's daily note when no note is open. Hotkey rebindable in Settings with conflict detection.
- **Transcription notes** (#48) — a note with `transcription: true` frontmatter (or Ctrl+K → "Transcribe in this note") gets a recorder bar: listens to your mic (`[me]`) and/or system audio (`[audio]`) and appends timestamped transcript lines, transcribed **locally** by Whisper — audio never leaves your machine. In-app model download with progress; live partial line while speech is in flight.
- **Transcript follow mode** (#59) — the editor follows new transcript lines terminal-style: scroll up to read back and it stops tracking; **⤓ Scroll to end** in the bar catches back up.
- **UI zoom** (#56) — browser-style whole-app zoom: Ctrl+MouseWheel, Ctrl+= / Ctrl+- / Ctrl+0, or a Settings → Display slider (50–200%). Persisted; native WebView2 zoom so text stays crisp; sticky and capture windows deliberately stay at 100%.
- **New app icon** (#54) — "MD" monogram whose D-stem is a cyan down-arrow; vector master in `src-tauri/app-icon.svg`.
- **Per-sticky themes** — sticky notes keep the theme that was active when popped out; switch themes between pop-outs for a color-coded desktop (now documented as a feature; restart persistence tracked in #58).
- Live-preview upgrades (#49–#51 rounds): images render inline, empty `- [ ]` tasks get checkboxes, prose font with shaded code blocks and hidden fences, frontmatter as dimmed metadata, whole-note render when the editor is unfocused. Subfolder "New note" context-menu action.

### Fixes
- **View-mode switch silently lost unsaved edits** (#49) — the editor rebuilt itself from file-open-time content on every MD/Split/Preview switch; fixed with a regression test.
- External changes (watcher refreshes, transcript lines) now apply as a minimal span diff: cursor, scroll, and dirty state survive; the save/watcher echo loop is gone.
- Screenshot capture into a vault without an `attachments/` folder no longer fails path validation (also closed a Windows vault-escape hole); capture failures surface as in-app alerts; overlay shows only after the frozen frame is painted.
- FS watcher ignores `.git`/`node_modules`/`target`/dot-dirs — the repo-as-vault no longer floods the app with refreshes.
- Switching to a different transcription note mid-session now stops the session instead of silently recording into the newly opened note.

### Infrastructure
- Whisper toolchain in CI/release (CMake + libclang); `transcription` is a default-on cargo feature with mobile/feature-off stubs.
- Linux builds gained xcap/pipewire link deps (`libpipewire-0.3-dev`, `libgbm-dev`, `libegl1-mesa-dev`, `libwayland-dev`); release artifacts are now built on Ubuntu 24.04 (glibc ≥ 2.39 required — distros from ~2024).
- macOS minimum system version is now 10.15 Catalina (whisper.cpp requires `std::filesystem`).
- Test suite: 132 Vitest + 29 cargo tests.

## v0.2.0 — 2026-07-18

### Features
- **Preview-edit view mode** (#36) — three view modes per note: MD source, Split, and Preview — an Obsidian-style live-preview editing surface (markdown syntax hidden, formatted text rendered inline, active line reveals its source). Cycle with Ctrl+Shift+E.
- **Clipboard image paste** (#39) — paste an image to save it as `attachments/pasted-<timestamp>.png` in the vault with a markdown link inserted at the cursor; images render in the preview via the Tauri asset protocol.
- **Kanban boards** (#40) — notes with `kanban: true` frontmatter open as a drag & drop board (`## headings` = columns, `- [ ]` items = cards). Lossless markdown round-trip keeps boards diffable and sync-friendly. "New kanban board" in the command palette.
- **System tray & close-to-tray** (#37) — closing the main window hides it to the tray (setting-gated, default on). Tray menu: Show doc-md, Toggle sticky notes, Quit.
- **Desktop sticky notes** (#38) — pop any note out as a small always-on-top sticky window (📌 Stick). Global show/hide toggle; sticky set and window positions persist across restarts.
- **In-app dialogs** (#41) — native prompt/alert/confirm replaced with themed in-app modals (no more "localhost says" browser chrome).

### Infrastructure
- Test suite (#35): Vitest (65 frontend tests) + cargo tests (7); `npm test`.
- Browser mock mode: the full app runs in a plain browser against an in-memory demo vault — used for automated screenshot verification.
- Security hardening: asset protocol scoped to the open vault at runtime; image src resolution rejects path traversal and unsafe URL schemes; binary writes are path-validated in Rust.
- CI now runs the frontend test suite.
- Release scaffolding (#42): installer bundling (MSI/NSIS, DMG, deb/rpm/AppImage), full icon set, tag-triggered release workflow drafting GitHub Releases — see RELEASING.md.

### Design
- All new data (boards, attachments, notes) is plain files in the vault — groundwork for team sharing via git sync (#21); see `docs/COLLABORATION.md`.

## v0.1.0 — 2026-04-03

Initial release: vault management, CodeMirror 6 markdown editor with wikilinks/tags/KaTeX, live preview, full-text search, backlinks, D3 graph view, tabs, daily notes, templates, command palette, 5 themes, settings panel, floating formatting toolbar, FS watcher.

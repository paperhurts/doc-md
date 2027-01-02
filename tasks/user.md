# #188 and #292: sync asks before it deletes a large part of your notes. The test passed, and it is open as a pull request; it merges when you say so

**What was wrong, if you have been away:** sync takes a note that is not there any more for deleted, and deletes it on GitHub and on your other devices. That is right when you deleted it. But if another folder is at the place of your notes, if the drive is not connected, or if a cloud program has emptied the folder, sync deleted *all* of them, everywhere.

**What happens now:** when half of the synced files or more are missing (at least five), or more than a hundred, sync stops and asks, on the computer and on the phone. Until you answer, nothing is uploaded, downloaded or deleted. If the right folder comes back, sync goes on by itself. What you delete or move in doc-md itself needs no such question.

**The test, done on 2027-01-02.** You connected the test copy, I did the steps below in it. After each one I compared the files on the disk and the repository on GitHub:

| Step | What happened |
|---|---|
| 1. Connect | 12 files came down, nothing went up |
| 2. Another folder in its place | the red card, "All 12 files are missing from this folder", with the three files that are only there. Nothing changed on GitHub |
| 3. The right folder back | "Synced", every file as before. Once more without pressing anything: sync went on by itself after about five minutes |
| 4. Folder emptied, "Bring them back" | it asked once more, then all 12 files were back, byte for byte. Nothing changed on GitHub |
| 5. Everything deleted in doc-md | no red card, and the 12 files were gone from GitHub |
| 6. Three put back, folder emptied, "Delete them everywhere" | it asked once more. Cancel: nothing was deleted. Yes: the three were gone from GitHub |

**What I noticed:** while another folder was in place, the file list on the left still showed the old notes. That is older than this change; it is #297.

**Nothing is left for you to test.** The steps below stay for the record. The repository and the test folder are not as they were at the start any more (four files are left in each), so the numbers would be different now.

**This test does not touch your notes.** It is a separate copy of the app, "doc-md missing files test", with its own settings, a folder with made-up notes and the throwaway repository `paperhurts/dm-notes-wintest` from the Windows pass. Your own doc-md can stay open.

**Before you start, you need a token for the throwaway repository.** The one from December works if you still have it. If not: github.com → Settings → Developer settings → Fine-grained tokens → Generate new token; *Only select repositories* → `dm-notes-wintest`; *Repository permissions* → *Contents* → *Read and write*. You type it into the app's own field, never into a chat.

**The short way: only step 1 is yours.** I cannot type the token, the rest I can do. Tell me that I may open the test copy. It comes up on the PC, you do step 1 and say "connected". Then I do steps 2 to 6 in that window and tell you what I saw.

**The long way,** if you want to see it for yourself, is all six steps. Start the test copy with this line:

```powershell
& "C:\dev\doc-md\.verify\missing-files-test\doc-md missing files test.exe"
```

1. The window "doc-md: missing files test" opens with the empty folder `notes`. Press **Ctrl + ,** and go to **Sync**. Repository `paperhurts/dm-notes-wintest`, your token, **Connect**. **Expected:** it says that the folder has no notes yet and 12 files will be downloaded. Press **Download and sync**. **Expected:** "Synced", and the notes are in the list.
2. **Another folder in its place.** In Explorer, open `C:\dev\doc-md\.verify\missing-files-test`. Rename `notes` to `notes away`, and `another folder` to `notes`. In the app, press **Sync now**. **Expected:** "Sync needs an answer", and a red card: "All 12 files are missing from this folder". It names some of them, and the three files that are only in this folder. Choose nothing.
3. **The right folder comes back.** In Explorer, rename `notes` back to `another folder`, and `notes away` back to `notes`. Press **Sync now**. **Expected:** the card is gone, and it says "Synced".
4. **Bring them back.** In Explorer, open `notes` and delete everything in it. Press **Sync now**. **Expected:** the red card again. Press **Bring them back**, and say yes. **Expected:** all 12 files are in the folder again, and it says "Synced".
5. **Deleted in doc-md.** Close the settings. In the file list, click the first line, hold **Shift** and click the last one, right-click → **Delete** (all of them), and say yes. Then Settings → Sync → **Sync now**. **Expected:** no red card. It says "Synced", and on github.com the notes are gone from `dm-notes-wintest`.
6. **Only if you like:** Recently deleted, below the file list → put three notes back → **Sync now**. Then delete everything in `notes` in Explorer, press **Sync now** and choose **Delete them everywhere**. **Expected:** it asks once more, with the number of files, and then they are gone from GitHub, too.

To end it: tray icon of the test copy → **Quit doc-md**.

**If something is different:** stop there and tell me which step and what you saw.

**What I checked myself:** 2,252 frontend tests pass; the Rust side is unchanged. Three independent checks tried to make it lose a note; what they found is fixed, each with a test that failed first. In the real Windows app, in a hidden test copy with 5,000 made-up notes: what you delete, rename, move and undo is noted down with exactly the files and texts that are on the disk, also in the first second after the start, and a folder can be swapped while doc-md is open. Both screens looked at, on computer and phone size.

**What I could not check:** a Mac, the phone itself, a second device on the same repository, a drive that is pulled out, iCloud. I pressed the buttons with a script, not with the mouse.

**Good to know**
- A loss below the limits still syncs as a deletion, and a vault with only one note is not protected.
- An *older copy* of your notes in their place is not noticed yet (#293). That comes next.
- The protection is on a device only when that device has this version. Until then, please do not put another folder at the place of synced notes there.

**Next:** you said "Push it", so the pull request is open. I merge it when you say so. After that the test copy, its folders and the token stored for it can go; I ask you first.

---

# #196: ⌘Q on your Mac saves what you typed last. DONE: your test passed, and it merged on your word as pull request #290 (2027-01-02). Nothing left for you to test

**What changed, if you have been away:** until now ⌘Q, Quit in the Dock, and signing out or shutting down ended doc-md on the spot, and what you typed in the last second was lost. Now doc-md saves first, sticky notes too. Your own notes are not touched by this test.

**The test you ran (for the record; the test copy is deleted, so this command no longer works).** It was a separate copy of the app, "doc-md quit test", with two made-up notes in `~/doc-md-quit-test`.

```bash
open "src-tauri/target/debug/bundle/macos/doc-md quit test.app"
```

1. Click **Plan**, click at the end of its last line, type a word and press **⌘Q** at once, within a second. **Expected:** the window closes.
2. Start it again with the same line. **Expected:** your word is in **Plan**.
3. Click **Locked**, type a word and press **⌘Q**. This note cannot be saved, on purpose. **Expected:** a question, "Quit doc-md?", that names `Locked.md`. (doc-md may say before that that the note could not be saved. That is right.)
4. Click **Go back**. **Expected:** doc-md stays, says that `Locked.md` could not be saved, and your word is still there. You can type again.
5. Press **⌘Q** again and click **Quit anyway**. **Expected:** doc-md ends. The word in Locked is lost, as the question said.
6. Only if you like, because it closes everything else you have open: start it again, type a word in **Plan**, and choose **Log Out** in the Apple menu at once. **Expected:** you are signed out as usual, and the word is there when you come back.

**If something is different:** stop there and tell me which step and what you saw.

**What I checked myself,** in a test copy, by comparing the files: Quit right after typing in the main window, in a sticky note and with the window hidden; twice in a row; while doc-md starts; the signal that a sign-out sends, and what it hears back; a note that cannot be saved; a save that takes longer than ten seconds. 1,915 frontend and 269 Rust tests pass.

**What I could not check:** the two buttons (macOS lets only a person press them; steps 4 and 5) and a real sign-out (step 6).

**Good to know:** signing out of Windows does not wait for doc-md yet. That part needs your PC and comes next; the steps are on #196. On the PC, use Quit in the tray menu before you shut down, as before.

**Afterwards:** you said "Test passed", and then to merge it and delete the leftovers. Both are done: the test copy, its settings and its two made-up notes are gone. The copy of doc-md you use for your own notes on the Mac does not have this fix yet; say "update my Mac copy" and I do it. Until then, wait a second after typing before you press ⌘Q there.

---

# The new installer for your PC (2026-12-28): `main` at `41df669`. DONE: you installed it, and it works. Nothing left for you

You said "Build it", ran it the same evening and answered "It works". Your PC has `0.3.2-main.554.41df669` now; the steps stay here for the next time. Before, it had `0.3.2-main.477.085caf1` from 2026-12-24. The new one has everything merged since: pictures that show, no frozen window at the start, several files selected at once, and Recently deleted.

**The file:** `C:\dev\doc-md\src-tauri\target\release\bundle\nsis\doc-md_0.3.2-main.554.41df669_x64-setup.exe` (6.7 MB, not signed, only on this PC, not a release).

1. In doc-md: Settings → Sync → **Sync now**, and wait until it says "Synced".
2. Tray icon → right-click → **Quit doc-md** (the X only hides the window).
3. Run the installer. Windows may warn about an unknown publisher (More info → Run anyway). On the page "Already Installed" choose **Do not uninstall**; the other choice is preselected and only takes a detour. If an uninstaller opens all the same, leave "Delete the application data" without a tick.
4. Start doc-md. **Expected:** your notes, open tabs, theme and settings as before, and Settings → Sync still connected, without a question.
5. Open a note with a picture in it. **Expected:** the picture shows. Until now its place stayed empty.
6. In the file list, hold **Ctrl** and click two or three notes, then right-click one of them. **Expected:** they are marked, and the menu speaks of all of them ("Delete 3 notes"). Press **Esc** twice to leave everything as it is. (The real mouse is the one thing I could not try: computer control is off on this PC.)
7. Below the file list there is **Recently deleted**. What you delete from now on stays there for 30 days.

**If something looks wrong:** stop there and tell me which step and what you saw.

**To go back:** Quit doc-md and run `doc-md_0.3.2-main.477.085caf1_x64-setup.exe` from the same folder. It says that a newer version is installed: choose **Do not uninstall** there too. You need not disconnect sync for this one. What is in Recently deleted stays on the disk but cannot be seen in the older version, so put back first what you still want.

**What I checked myself:** 1,915 frontend and 253 Rust tests pass on exactly this version. The installer, opened without running it, holds the program as built, with all 180 page files. The update in hidden test copies with made-up notes: your version until then was used, the new one started on what it left, then the old one again. Settings, theme and open notes were kept, no question came up, no note was touched, a stored picture showed, and a deleted note came back the same.

**What I could not check:** running the installer itself, with your own notes and your real sync connection. You ran it and said "It works", without a word on each step. The record that sync keeps has the same form in both versions (read through).

**Merged with these steps:** #286, a harmless compiler warning on Windows, as pull request #287 on your word. It changes nothing in the app and is not in this installer, so you need no new one for it.

---

# #280, #281, #282: three things the Windows pass of #174 turned up. DONE: your test passed, and they merged on your word as pull requests #283, #284 and #285 (2026-12-28). Nothing left for you

**What was wrong, if you have been away:**

- **#282, the one you would notice:** on Windows, a picture stored with your notes never showed in a note; its place stayed empty. That goes for pasted pictures and screenshots too. The files were always fine.
- **#280:** if the drive with your notes was busy or away when doc-md started, the window stayed empty and frozen until the drive answered. In a test with a network drive that does not exist, that was 43 seconds; now the window is there after 1 second and says "Opening your notes…".
- **#281:** every run of the developer tests left about 66 MB in the temp folder of the PC. No effect on the app.

**Your test:** in a test copy with made-up notes, a stored picture and a pasted screenshot both showed. The test copy, its notes and the old test folders in the temp folder (6.1 GB) are deleted, on your word.

**What I checked myself:** 1,915 frontend tests and 253 Rust tests pass with all three together. In the real app on Windows: the picture before (blocked) and after (shown); the start with a network drive that does not answer, before and after.

**Good to know:** your own doc-md gets the fixes with the installer above.

# #174, the computer: select several files, move them, and get deleted ones back. Tested on the Mac and on Windows; a look of your own is optional

**What is new, if you have been away:** in the file list on the left you can now select several files and folders, move them to another folder, or delete them. Deleting is no longer final on a computer: everything stays in **Recently deleted** for 30 days, also what you delete on your phone. Merged on your word as pull request #279 (2026-12-28). Your own notes are not touched by this test.

A second reader has looked for ways to lose a file and found none. Eight smaller faults came up on the way and are fixed.

**Already done for you (2026-12-26):** you asked me to do the screen test, and I went through steps 1 to 6 below in the real app, on made-up files. All passed. I found and fixed three small things on the way. What is left for you is step 7, the look, if you want one; the other steps are here in case you want to try them yourself.

**Start it.** Tell me "start the files test", or run these two yourself. The first makes a small folder with made-up notes in your home folder, the second starts a separate copy of the app with its own settings. The window opens after about half a minute, longer the first time.

```bash
node scripts/make-test-vault.mjs ~/doc-md-files-test
```

```bash
npx tauri dev --config '{"identifier":"com.docmd.app.filestest","build":{"devUrl":"http://localhost:5428","beforeDevCommand":"npx vite --port 5428 --strictPort"},"app":{"windows":[{"title":"doc-md (files test)","width":1200,"height":800,"resizable":true,"fullscreen":false,"disableInputAccessoryView":true}]}}' -- --no-default-features
```

In the window **doc-md (files test)**: **Open Vault**, press **⌘⇧G**, type `~/doc-md-files-test`, Return, **Open**. (If macOS asks for access to a folder: Allow.)

1. **Select and move.** Hold **⌘** and click `Ideas.md` and `Shopping.md`: both are marked. Right-click one of them → **Move 2 notes to…**, type `tra`, press Return. **Expected:** both are in `Travel` now, and nothing is marked any more.
2. **A folder, and Undo.** Click `Work` to open it, then hold ⌘ and click `Work` once more. **Expected:** the folder and everything in it is marked. Right-click it → **Delete**. **Expected:** the question says "the folder "Work" and the 4 files in it". Press **Delete**, then **Undo** at the bottom right. **Expected:** `Work` is back with all four files.
3. **What you just typed is kept.** Open `Plan.md`, type a few words, and straight away right-click it in the list → Delete → **Delete**. Then **Undo**, and open it again. **Expected:** your words are there.
4. **Recently deleted.** Select `Work` and `Plan.md` (⌘-click), delete them, and let the Undo line go away. Quit the app (right-click its **MD** icon at the top of the screen → **Quit doc-md**) and start it again with the second command (or tell me "start the files test again"). Click **Recently deleted** under the list. **Expected:** both are there. Tick `Work` → **Put back**. **Expected:** it is in the list on the left again, with everything in it.
5. **For good.** Still there: tick `Plan.md` → **Delete for good**. **Expected:** a question that says it cannot be undone. Yes: the list is empty.
6. **Shift, Esc.** Click `Travel` to open it, click the first note in it, then hold **Shift** and click the last. **Expected:** all notes from the one to the other are marked. **Esc**: nothing is marked.
7. **By look:** is it clear enough what is marked? Is "Recently deleted" in a good place?

**Afterwards:** quit the test app. The folder `doc-md-files-test` can go; tell me, or put it in the Trash yourself.

**If something looks wrong:** stop there and tell me which step and what you saw.

**The Windows PC (2026-12-28):** the session there went through the steps. Everything passed but two things, and both are fixed: if your notes are on another drive than the app's data and another program was using a file, doc-md asked whether to delete the whole folder for good, instead of leaving it alone; and one automatic test could not pass on Windows. No file was lost.

The repeat with both fixed passed the same day, also on a USB stick. The session there also found that doc-md's window freezes at the start while the drive with the notes is busy; that is older than this and has its own issue, #280.

**One thing to try yourself on the PC, with the installer at the top of this file:** Ctrl-click and Shift-click a few files in the list, then right-click one of them. The session there had to send its clicks another way, because computer control is off on that PC. **Expected:** the files are marked, and the menu says "Delete … items" or "… notes".

**Merged** on your word as pull request #279 (2026-12-28).

---

# #277: the downloads page names its new address. Merged on your word as pull request #278 (2026-12-26). DONE, nothing left for you

The page is at https://paperhurts.dev/doc-md/. The old github.io address sends people there, so nothing was broken, but the page still called the old address the official one. Nothing you see on the page changes.

1. Open https://paperhurts.dev/doc-md/ (GitHub publishes it again a few minutes after the merge). **Expected:** the page looks as before, and its buttons offer v0.3.0.

**Not for updating your own PC:** the page has v0.3.0 from August, which is older than what you run. Use the installer further down in this file.

---

# #174: select several notes on the phone, with Undo and Recently deleted. Done: your tests passed, merged as pull request #269 (2026-12-26). Nothing left to test

You said "174 passed" on 2026-12-24, after the eight steps below on your iPhone (TestFlight build 0.3.0.11), and "all tests passed" on 2026-12-26, after the short repeat (build 0.3.0.14). Your phone has it all. The computer's file list comes next (part 2 of #174).

**Why there was a repeat.** The fixes for the computer app and sync (pull request #260, further down) were merged the same afternoon. They had rewritten the same saving and deleting code, so I had to bring the two together, and that combination was not what you had tried the first time. It also brings what you missed in step 2: a new note with only a title is kept (#213).

**The short repeat you did** (build 0.3.0.14, which holds this, the fixes of #260 and #267, the one for texts from Gemini (#271, next entry) and the label search (#273, further down)):
1. In TestFlight, wait until it shows **0.3.0 (0.3.0.14)**, then update and open doc-md. **Expected:** your notes are there as before.
2. Tap **+**, type `zebra one` as the title and nothing else, and go back. **Expected:** a card "zebra one".
3. Tap **+**, type `zebra two` as the title, and right away tap **⋮ → Delete**, then OK. **Expected:** "Note deleted" with **Undo**. Tap **Undo**. **Expected:** a card "zebra two".
4. Search for `zebra`, hold one card, **Select all**, **Labels**, add `testing`: type the whole word and tap **+** (in 0.3.0.13 the list below does not follow what you type yet). **Expected:** both have it.
5. Select both again, **Delete**, OK, and let Undo disappear. Then ☰ → **Recently deleted**. **Expected:** both are there. Leave them; they go by themselves after 30 days.
6. Open one of your own notes, type a word at the end, go back, and open it again. **Expected:** the word is there.

**For the clean-up:** search or tap a label, Select all, look at the number, Delete. For the first real one, choose a small group.

Branch `issue-174-select-several`. You chose: press and hold selects; Recently deleted and Undo; the phone first, the computer later.

**What is different**
- **Hold a card** and it is selected (the old menu is gone). Tap others to add them. The buttons are at the bottom: Pin, Labels, Archive, Delete.
- **Select all** takes what the screen shows. Search for a word or tap a label first, and it takes only those.
- **Delete** asks once and says how many, then offers **Undo** for about ten seconds.
- **☰ → Recently deleted** keeps deleted notes for 30 days, also the ones you delete on a computer (once the phone has synced).

**The test you did** (build 0.3.0.11). Steps 1 to 5 use three throwaway notes. Your computers follow a delete and keep no copy of their own yet; the phone is the one that does.

1. In TestFlight, wait until it shows **0.3.0 (0.3.0.11)**, then update and open doc-md. Before Apple has processed it, TestFlight still offers 0.3.0.10, which has none of this. **Expected:** your notes are there as before.
2. Make three notes: `zebra one`, `zebra two`, `zebra three`. **Type at least one word in the text below the title** (in that build the title alone was not enough: a new note with only a title was thrown away, an older bug you found on 2026-12-24, #213). Go back to the grid. **Expected:** three new cards.
3. Tap the search bar and type `zebra`. Hold one of the three cards until it gets a check mark, then tap **Select all** at the top. **Expected:** "3 selected", only your three notes, and the grid did not jump.
4. Tap **Delete**, and confirm. **Expected:** the question says 3 notes; afterwards "3 notes deleted" with **Undo**. Tap **Undo**. **Expected:** all three are back.
5. Delete the three again, and this time let Undo disappear. Then ☰ → **Recently deleted**, select the three, **Put back**. **Expected:** the three are on the grid again, with their old times. Wait for a sync (or ☰ → Sync now) and look on the Mac: they are there.
6. Hold one card, tap a second one, tap **Labels**, add the label `testing`. **Expected:** both have it. Take it off again the same way.
7. Scroll the grid with a quick flick, and tap a card to open it. **Expected:** neither of them selects anything.
8. On a computer that syncs, delete `zebra three` and let it sync. Then open doc-md on the phone and wait for its sync. **Expected:** the note is gone from the grid and is in ☰ → **Recently deleted**. You can leave it there; it goes by itself after 30 days.

**If something looks wrong later:** stop there and tell me what you saw. Notes you deleted on the phone are in ☰ → Recently deleted.

---

# #271: text shared from Gemini arrived twice. Done: fixed, merged as pull request #272, and your test passed (2026-12-26)

You found it on 2026-12-25. The phone hands a shared text to doc-md in two copies. They looked the same, but one had invisible characters where Gemini shows pictures or buttons, so doc-md took them for two texts. Now it compares what one can see, and keeps those characters out of the note.

**The test you did** (build 0.3.0.14):
1. In Gemini, open an answer with several paragraphs → Share → doc-md → Save.
2. Open doc-md. **Expected:** a new note with the text once, and no small boxes at the start of lines.
3. Share another answer, but type a line of your own in the box, above the text. **Expected:** your line and the text, once.

**Notes you already have are not changed.** You left the two notes tagged `doc-md-bug` as they were so that the fault could be looked at. That is done: delete one copy in each whenever you like.

---

# #273: the Labels list shows what matches while you type. Done: your test passed, merged as pull request #274 (2026-12-26)

You asked for it while testing #174. Your phone has it already, with TestFlight build 0.3.0.14.

**The test you did** (build 0.3.0.14):
1. Hold a card, tap **Labels**, tap the box. **Expected:** the sheet is tall and the keyboard comes up under it.
2. Type the first letters of a label you have. **Expected:** only labels with these letters, those that start with them first. The box does not move.
3. Tap the blue **✓** on the keyboard. **Expected:** the keyboard goes away and no new label is made. Tap the label you were looking for: it gets a tick.
4. Type `zebra`. **Expected:** "No label with “zebra”. Tap + to add it." Tap **+**: the label is made. Tap its tick to take it off again.
5. Close the sheet and open it again. **Expected:** the box is empty and all labels are there.

---

# #185 to #270: the fixes for the computer app, sync and the phone since #182 (2026-12-24). Merged as pull requests #260 and #267. DONE: you run this version on the PC; a newer installer is at the top of this file

After #182 you said: file everything you find and fix it. Seventy-two faults were found and filed; all are fixed but one (#196, Cmd+Q on a Mac). Merged on your word (pull request #260). Your installed doc-md is unchanged until you run the installer.

**The installer:** `C:\dev\doc-md\src-tauri\target\release\bundle\nsis\doc-md_0.3.2-main.477.085caf1_x64-setup.exe` (6.6 MB, not signed, only on the PC, not a release). It takes the place of the one ending in `fb81e8b`, which lacks the last fixes; leave that one alone.

1. In doc-md: Settings → Sync → **Sync now**, and wait until it says "Synced".
2. Wait five seconds after your last typing. Then tray icon → right-click → **Quit doc-md** (the X only hides the window; the installed version does not save on Quit).
3. Run the installer. Windows may warn about an unknown publisher (More info → Run anyway). On the page "Already Installed" choose **Do not uninstall**; the other choice is preselected and only takes a detour. If an uninstaller opens all the same, leave "Delete the application data" without a tick.
4. Start doc-md. **Expected:** your notes and open tabs as before, and Settings → Sync still connected, without a question. Do not rename or delete folders until it has said "Synced" once.

**To go back:** in the new version first Settings → Sync → **Disconnect**, then Quit, then run `doc-md_0.3.1-main.475f380_x64-setup.exe` from the same folder. It says that a newer version is installed: choose **Do not uninstall** there too. Connecting again takes your token and deletes nothing.

**This installer is for the PC only.** The phone gets all of this with TestFlight build 0.3.0.13 or later (top of this file), the Mac with its next build. **Until every device has it:**
- Do not rename a note or folder in its capitals only, on any device, also not by way of another name. An older Mac would lose the note from its disk (it stays on GitHub), and an older phone may start a second folder.
- On the Mac, do not rename a synced folder to `target`, `node_modules` or a name with a dot in front, and do not replace one with a link. The old version there would delete its notes everywhere.
- On the phone, a note with `#`, `[`, `]` or `^` in its name is renamed when you open it and go back.

**What is different for you**

*Notes and saving*
- **The same note open twice** (a sticky note and the main window), or changed by sync while you type: both changes are kept (#203, #204). Until now the main window saved its text over the other. If the same line was changed, one text stays and the other is a copy next to the note. doc-md says so, in the main window and in a sticky note (#263). If the last save before you close a sticky made such a copy, it stays open once to tell you; the next click on ✕ closes it.
- **Text is not lost when something closes** (#191). Quit, the X, un-sticking a sticky note, closing a tab and opening another vault save first. If a note cannot be saved, doc-md names it and asks. If saving fails while you type, it says so and tries again (#211, #215, #238, #257).
- **Phone:** a new note that only has a title is kept (#213). Looking at a note called `C# notes` no longer renames it (#254).
- **A daily note that cannot be read** is left alone instead of being replaced with an empty one (#198), and a note that cannot be opened says why (#201).

*Names and folders*
- **Changing only capitals** (`plan` to `Plan`) works now, for notes and folders, and reaches your other devices (#220, #230, #184). It could end with no note at all. **Do it only once the PC, the phone and the Mac all have the new version.**
- **Names with a colon** (#202): on this PC, a note called `Meeting: plan` was written to a place that neither doc-md nor Explorer shows. It is now called `Meeting plan`. I looked through your notes folder (only looked): no note of yours was hidden this way.
- **Folders** (#205, #208): rename or delete one while a note in it is open, and the note goes along or closes. Deleting a link in the list deletes only the link (#218).

*Sync*
- **A synced folder that you replace with a link, or that another program renames to a name doc-md hides** (`target`, say), stays on GitHub and on your phone (#200, #217, #234). Until now sync could delete it there. A folder that you simply move out of your notes folder still counts as deleted, everywhere.
- **Settings → Sync lists what this computer cannot hold** for as long as that is so (#270); the list used to be empty again after a minute. And Settings says so if your daily notes go to another folder than the one you typed (#264).
- Nothing is sent without your yes to exactly that connection, also after a reinstall (#186, #187, #195). You are connected already; you will not be asked again.

*Boards and recordings*
- **What you type on a card stays** (#216, #225, #226, #236, #239, #245), also when you quit, open another vault, press a shortcut, or the board changes on another device.
- **The last words before Stop, or before Quit, get into the note** (#227, #237).

*The app itself*
- **Ctrl+Shift+Z redoes on Windows** (#258); until now only Ctrl+Y did. The README lists the keys for a Mac next to those for Windows (#259).
- **doc-md runs once** (#185). Starting it again brings the running window back. And the window always comes back, also with "Close to tray" off and a sticky note open (#190).
- **Opening a vault** (#189, #192, #193): two vaults no longer mix, and one unreadable folder no longer empties the list.

**Checked:** the installer holds exactly this version. In two hidden test copies with their own data, the version you have now was used, the new one started on what it had left, and then the old one again: settings and open notes are kept, no question comes up, no note is touched. The same run tried the newest fixes in the built program (#244, #246, #249, #256, #257, #258, #263, #264, and what steps 2, 5 and 6 below do). 1,620 frontend tests and 195 Rust tests pass (Windows), the macOS code passes the type check. Also tried in the real app on this PC, in a separate test copy. (That copy is where the messages "Could not save Probe.md" came from on 2026-12-24. `Probe.md` was a made-up note; it had nothing to do with yours.)

**If you want to try it yourself** (about ten minutes, on the PC, after installing). The steps make a few test notes. They sync to GitHub and your other devices like any note; the last step removes them, but GitHub's history keeps them. Use only the test notes, not your own.
1. Start doc-md twice. **Expected:** one window, in front.
2. New note, name `Test: one`. **Expected:** `Test one.md` in the list. Type three lines into it.
3. Type one more word and at once choose **Quit doc-md** in the tray menu. Start it again. **Expected:** the word is there. (This click is the one thing I could not try myself.)
4. Pop `Test one` out with 📌 **Stick**. Type a word in its first line in the main window and at once one in its last line in the sticky. **Expected:** after two or three seconds both windows show both words.
5. Ctrl+K → "New kanban board", name it `Test board`. Click **+ Add card**, type a word, press Enter. Double-click the card, type another word, and without pressing Enter press Ctrl+D. Click the tab `Test board.md` again. **Expected:** both words are on the card, and today's daily note has nothing of the board in it.
6. In `Test one`, in the main window, type one more word; then Ctrl+Z, then Ctrl+Shift+Z. **Expected:** the word goes and comes back.
7. Settings → turn "Close to tray" off, and close the main window with the X. **Expected:** the sticky stays; the tray icon brings the window back. Close the window again, then the sticky with ✕. **Expected:** doc-md ends, the tray icon goes. (With other sticky notes out, or hidden, it goes on. That is right: leave them, and use Quit doc-md.)
8. Start doc-md again and turn "Close to tray" back **on**. Settings → Sync. **Expected:** still connected, no question.
9. Only if you want to record: Ctrl+K → "New transcription note", name it `Test recording`. If it offers **⬇ Download**, click it and wait. Take the tick out of **System audio**, or whatever is playing is written down as well. **● Listen**; when the button says **■ Stop**, say a sentence, and press it in the middle of the next one. **Expected:** both are in the note a few seconds later. doc-md remembers the tick you took out: put it back before your next real recording, or the other people in a call are not written down.
10. Clean up: right-click `Test one.md`, `Test board.md` and `Test recording.md` in the list → **Delete**; today's daily note too, if step 5 made it.

**Not checked:** the Mac, the phone, sync with your real token, the two newest sync fixes against a real repository (#262, #270), a recording that ends in one of the newest ways (#247, #248), and opening another vault with a card still being typed (#245) in the real app. The phone's part has only been through the tests and a browser with demo notes.

**Found while checking the first installer:** seven faults or gaps. Six are fixed and in this installer (pull request #267). **#261 needs your choice:** the themes' own fonts have never loaded in the installed app, because it asks two other sites for them and its own safety rule forbids that. Ship the fonts in the app (the themes then look different from what you are used to), or drop them and keep today's look.

**Please keep in mind until this PC, the phone and the Mac have the fix of #188 (top of this file):** do not put a different folder at the path of a synced vault. doc-md would delete the missing notes from GitHub and your other devices. **A backup of your notes counts as a different folder:** notes made since would be deleted, and newer texts replaced by the old ones. Disconnect first (Settings → Sync), put it back, then connect again. Then nothing is deleted, but a note that you changed since the backup gets the backup's text, on all devices, and the newer text is next to it as `… (conflict from …)`. Look at these copies before you delete any.

---

# #182: Disconnect did not stop a sync that was already running. Fixed, and merged on your word (2026-12-24)

I had told you that Cancel and Disconnect stop syncing the moment you click. That was true for the next sync, not for one already running: it went on until the token was removed, and to its end if the token could not be removed. The automatic security check found it right after #181 had merged.

**What is different:** a running sync stops at its next step. One request that is already on its way to GitHub still arrives; nothing follows it, and nothing more is written into your vault.

**Checked:** fifteen new tests that press Disconnect in the middle of a sync or while the token is being removed; four failed before their fix. All 1188 frontend tests, the 138 Rust tests and the build pass. **Not checked:** the real app with a real token.

**An independent review before the merge** found two gaps in this fix (closed in it) and four other problems, now #185 to #188. The one to know about: **do not put a different folder at the path of a synced vault** (rename the old one and make a new one with its name, for example). doc-md would take the missing notes for deleted ones and delete them from GitHub and your other devices (#188). They could be got back from the repository's history. (Fixed since: see #188 at the top of this file.)

**Nothing left for you.** It reaches your PC, phone and Mac with their next build.

---

# #180: sync could start before you had agreed to the preview. Fixed, and merged on your word (2026-12-24)

You saw the "Name of this computer" field flash by after Connect. Behind it: from the moment your token was stored until the preview ("Combine and sync") was ready, doc-md already counted as connected. In that gap Sync now, switching back to the window, the once-a-minute check, an edit, or putting the phone app away could start a sync that nobody had agreed to. The phone and the Mac have the same code.

**What is different:** nothing is uploaded or downloaded until you choose Combine and sync. Until then the form stays up and says "Checking…".

**Cancel and Disconnect had the same gap,** found by an automatic security check before the merge: if removing the token was slow or failed, doc-md could carry on syncing after you had said no. Now both stop syncing at once. If the token cannot be removed, doc-md says so and tries again the next time it starts.

**Checked:** 22 new tests that try each of those five ways during the preview, during Cancel and after a Cancel that failed; 20 of them failed before the fix. All 1173 frontend tests and the build pass.

**Not checked by hand,** and I would not ask you to: it takes a disconnect and a new connect with your token. If you connect another device some day, the field should no longer flash.

**Nothing left for you.** Your installed app on the PC, the phone and the Mac get it with their next build; you are already connected there, so the gap cannot come up again unless you reconnect.

---

# Windows: an installer of the current `main` for your PC (2026-12-23). DONE: you installed it and connected sync on 2026-12-24

You said "Build it". Your installed doc-md is 0.3.0 from August: no sync, no Keep import, none of the keyboard and file-tree fixes of 2026-12-21. This installer holds `main` at `475f380`.

**The file:** `C:\dev\doc-md\src-tauri\target\release\bundle\nsis\doc-md_0.3.1-main.475f380_x64-setup.exe` (6.6 MB, not signed, only on the PC, not a release).

1. Copy the note that you made on 2026-12-23 out of `C:\dev\doc-md\.verify\win-pass-vault` if you want to keep it. That is the test folder, and your installed app still opens it.
2. Tray icon → right-click → **Quit doc-md** (the X only hides the window).
3. Run the installer. Windows may warn about an unknown publisher (More info → Run anyway). It goes over 0.3.0; settings, theme and stickies are kept.
4. Start doc-md and choose **Switch** in the sidebar to open the folder that your notes should live in.

**Expected:** Settings has a Sync part, the palette (Ctrl+K) lists "Import from Google Keep…".

**To go back:** run the 0.3.0 installer from the releases page.

**Checked on the PC:** 1151 frontend and 146 Rust tests on `475f380`; the built program itself, started with its own separate browser data: it lists the test folder, opens a note, the palette and Settings take the keyboard and Esc puts the cursor back where it was, no console errors; no note changed. **You did the rest on 2026-12-24:** the installer ran over 0.3.0, the app opened, and the first sync from Windows went through.

---

# #164: the share card now says when a share syncs. DONE: your look passed, and it merged on your word as pull request #177 (2026-12-23). Nothing left for you

You chose this on 2026-12-23 ("A."), and it passed on your iPhone that evening from TestFlight build 0.3.0.10. Pull request #177, from branch `issue-164-share-card-says-when`, merged once CI had passed, as you asked.

**What you get:** under the title of the card that comes up when you share something to doc-md, there is a small grey line: **"Syncs when you open doc-md"**. When a share syncs has not changed.

**What was checked:** your iPhone, and the iPhone simulator (with the keyboard, without it, dark mode, and Save). Not checked: a small iPhone, and VoiceOver. No automated test covers the line, because iOS draws the card.

**The opening time you read out:** 473 ms, 464 of it reading the notes. The regular version is no faster than the test builds (458 and 430 ms), and about half of what it was before #168.

**Your phone** has the TestFlight build with all of this, so there is nothing to install after the merge.

---

# #170, a shared note says it is on its way: DONE. Your test passed, and it merged on your word as pull request #175 (2026-12-23). Nothing left for you

Branch `issue-170-shared-note-on-its-way` (2026-12-22, late evening), in the worktree `.claude/worktrees/exciting-rosalind-015603`. Only the app's pages changed; the share sheet and the Rust side are as they were.

**What is different**
- When something you shared is waiting, doc-md says so: a small line above the bottom bar, **"Adding 1 shared item…"**, from the moment the app sees the share until its note is on the grid. It is also there while the screen says "Opening your notes…".
- If the note is there within a quarter of a second, no line is shown. With doc-md already open in the background and a shared link, that is the usual case.
- Coming back to doc-md no longer skips shared items and sync if re-reading the notes folder fails.
- Settings → Debug log now holds the times, in one line that starts with `[share]`.

**What your phone's log said** (you approved the read; times only, the copy is deleted): the share's own part of the wait was short for every share of the evening. The numbers are in the chat, not in this file. At a start, most of the wait is reading the notes, which is #168. So I changed nothing about the order in which the app works, only what it says meanwhile. What the log cannot tell me is which share looked late to you, or why the first card did not appear.

**The slow first share card:** nothing in doc-md's share sheet runs before the card shows that could take time, so there is nothing of ours to make lighter. The README now says that the first share after an install or update can take a moment, and to choose doc-md again if nothing appears. I have not measured how long that first card takes on a phone; step 1 below looks at it once more.

## The test (about five minutes)

**What is on your phone:** a test build that holds this fix **and #168** (the shorter wait on "Opening your notes…"), installed over the cable in place on your word "phone" (2026-12-23, 4:48 pm). Your notes stayed. You can pass or fail each of the two on its own. I have not run these steps: they need your phone.

What you share goes into your real notes and syncs to your notes repository, as last time. Share pages and pictures you do not mind keeping there.

| # | Do this | You should see |
|---|---|---|
| 1 | Do not open doc-md yet. Safari, any page → Share → **doc-md** | The card (Cancel, "doc-md", Save). Is it there at once, or does it take a moment? If nothing comes, choose doc-md again. Then **Save** |
| 2 | Open doc-md. It is a fresh start, because the install closed it | "Opening your notes…", then the grid with the new note. Above the bottom bar "Adding 1 shared item…" may show for a moment; if everything is quick you may not see it |
| 3 | Go back to Safari without swiping doc-md away. Share a second page → doc-md → Save. Return to doc-md | The note is on the grid at once or nearly so, most likely without the line |
| 4 | Swipe doc-md away in the app switcher. Photos: Select, three photos → Share → doc-md → Save. Open doc-md | "Adding 1 shared item…" above the bottom bar for as long as the pictures take. Then one note with the three pictures, and the line is gone. This is the step where the line should be easy to see |
| 5 | Tap ☰ → Settings → Debug log | The menu opens at the first tap. In the log, the newest line that starts with `[vault] indexed:` ends like `in 240 ms (reading 150 ms)`: that is #168. The lines that start with `[share]` end with times: that is #170. Read them to me, or leave the phone on the cable and say so, and I read the times only |

**Your answers (about 5 pm):** "All tests passed", and the docs may say, without numbers, that a share's own part of the wait was short. The end of the `[share]` line is a length of time on purpose ("on the grid … ms after the app came to the front"): it is how long you waited. "End with times" in step 5 was my unclear wording.

**The rest of that day:** no duplicate notes, and the ☰ menu opened at the first tap (your answers at 5:29 pm). "merge both, auto merge post ci" (5:32 pm): #168 went in first, then this.

After the test the phone carries this test build until the next TestFlight build replaces it. A test build is slower than a TestFlight build, so the numbers that count come after the merge: one share from the TestFlight build, and the same line in the debug log. I will give you the build number to wait for.

## What I checked myself

- 28 new tests; `npm test`: 1142 passed in 67 files. 18 were written before the fix, and 17 of them failed without it. Then I broke the fix on purpose, one promise at a time, and added a test wherever none noticed: twenty breakages in the end, each caught.
- A second reader, who had not written it, was given the change and my claims to break. It found nothing wrong with what gets written to your notes or when. It found six things about the line and the log, all fixed with a failing test first. The two you could have met: the line went away for a moment if you shared something else while a slow share (pictures) was still being added, and it would have stayed up for good if the notes folder could not be opened at all.
- `npm run build` passes; the type check reports only the old #104 error.
- In a real browser, at the size of a phone, with made-up shares: with the stand-in for the share inbox slowed down, the line shows over the grid and goes when the note is there; a second share during that time changes it to "Adding 2 shared items…" and it stays until both notes are there; at normal speed the note was on the grid in under a tenth of a second and the line never became visible; the "could not be turned into a note" notice still takes a tap. Pictures: `.verify/issue-170-browser-*.jpg`.

**To see the line without the phone** (I ran exactly this, from this session's folder):

```bash
npx vite --port 5428 --strictPort
```

Open http://localhost:5428/?mobile=1 in a browser window about as narrow as a phone, open the browser's console, and paste:

```js
const m = window.__docmdMockShare, id = "20261222T154501123Z-0a1b2c3d";
m.put(id, JSON.stringify({ version: 1, id, created: Date.UTC(2026, 11, 22, 15, 45, 1, 123), text: "Example Domain", sourceText: "Example Domain", texts: [], urls: ["https://example.com/"], pictures: [] }));
const read = m.read.bind(m);
m.read = async (i) => { await new Promise((r) => setTimeout(r, 12000)); return read(i); };
document.dispatchEvent(new Event("visibilitychange"));
```

"Adding 1 shared item…" shows above the bottom bar for twelve seconds, then a card "Example Domain" is on the grid. Everything there is invented and lives in the page's memory. Stop the server with Ctrl+C. If the command says the port is in use, another session's server has it: use 5429 in both places.

## #164 (a share reaches your other devices only once doc-md has been opened): yours to decide

Options, what each costs and risks, and my recommendation are a comment on the issue: https://github.com/paperhurts/doc-md/issues/164#issuecomment-7979029355. No code is written. The two questions for you are at its end: whether "usually within seconds, but not after doc-md was swiped away" would be good enough, and whether a day of trying on the phone is worth it.

---

# #168: the wait on "Opening your notes…". DONE: about half as long on your phone. Your check passed, and it merged on your word as pull request #176 (2026-12-23)

Branch `issue-168-first-read` in your doc-md folder (the main checkout). You approved the plan on 2026-12-22 (about 11:05 pm) and reported "All tests passed" on 2026-12-23. It merged the same day. Nothing left for you.

**The result, from your phone's debug log:** 458 and 430 ms, against 665 to 1166 ms on the seven starts before. That is about half, and less of a gain than I had hoped for: almost all of what is left is still the reading itself.

## What it is about
Your debug log showed that reading the notes takes about 0.8 to 1.2 seconds on every cold start of the phone app (six starts: 1003, 838, 814, 768, 1166, 788 ms). That is how long the home screen says "Opening your notes…".

## What changed
The app used to ask its backend for each note separately and wait for each answer before asking for the next. It now asks for up to 200 notes at a time. Nothing about what you see changes, except that the wait should be shorter. The same change makes opening a vault quicker on the computer.

## What I checked
- New tests, written first: the index makes a few backend calls instead of one per note; the notes, links and labels in the index are the same as before; a note that cannot be read is skipped and the others are still read; a path outside your notes folder is refused by the new call exactly as by the old one.
- All automated tests pass: 1123 on the page side, 149 on the backend side; the backend also compiles for the iPhone.
- In a browser at phone size the grid shows Pinned, Others and the label chips as before, and search finds a note. At computer size the file tree and backlinks work.
- In the iOS simulator, with made-up notes, the notes show with their text and pictures.

## What was open before your check
- **The ☰ menu on a real phone.** In the simulator two taps on it opened nothing while the Mac was heavily loaded; in the browser it opens. This change does not touch the menu. You reached the debug log through it and reported no trouble.
- **The time on your phone.** Measured now, see the top. Still open: the time in a TestFlight build, which your debug log will show after the next one.

## Your look (two minutes, phone on the cable): done, passed
1. Nothing to start for this one: the build the #170 session installs on your phone (your word "phone", 2026-12-23) holds #168 as well, so one install serves both checks. It replaces the TestFlight copy; your notes stay.
2. Close doc-md in the app switcher if it is open, then open it.
3. The grid should look as always. Open ☰ → Settings → Debug log and read me the newest line that starts with `[vault] indexed:`. It now ends with two numbers, like `in 240 ms (reading 150 ms)`.
4. Tell me **"168 passed"** with the numbers, or what you saw.

After that (done): the numbers are on #168 (times only), the branch is pushed, and it merged on your word as pull request #176.

---

# M6, share into doc-md from other iPhone apps (#76): DONE. Your iPhone test passed, and it merged on your word as pull request #172 (2026-12-22). Nothing left for you

Branch `issue-76-share-extension`, from the worktree `.claude/worktrees/suspicious-shtern-800185`. It was pushed after your "test passed" (9:25 pm) and merged on your "merge" (10:22 pm), once its checks had passed. #76 closed with it. **This was the last piece of the phone plan's first stage (M1 to M6):** doc-md on the iPhone now syncs, imports from Keep, takes photos, and takes what other apps share.

**What is on your phone:** build 0.3.0.9 from TestFlight, which is exactly what merged, apart from documentation.

**Optional, whenever you like:**
- **The test notes** are in your real notes, dated at the minutes you shared tonight. Deleting them is yours; I do not read or change your notes. Deleting a note leaves its pictures in the attachment folder (#140); the ones from this test are the files whose names start with `shared-`.
- **Your notes app on the Mac** ("doc-md (import test)"), started at 9:21 pm on your word, was closed again at about 10:27 pm (not by a session).
- **Left on the Mac by this work:** nothing. On your word (10:30 pm) the M6 session removed the branch that existed only here (`m6-phone-test-with-165`) and, by its own note, its test notes inside the iOS simulator.

**A correction I owe you, kept here:** while you were testing I told you that nothing had been written to the phone's shared folder and that the Brave share must have stopped before saving. That was wrong. The Mac tool I looked with shows that folder empty even after shares that arrived, so it says nothing about it.

## How the evening went (for the record)
- The simulator pass passed (8:08 to 8:33 pm). Your portal steps (8:07 pm) and the Xcode sign-in (9:03 pm) took: the build for your phone was signed, app and share extension, for the shared folder.
- That build went onto your phone at 9:10 pm: this branch plus the #165 fix. You tested it and said "test passed" at 9:25 pm; you saw the page you saved text from twice, shared once from Safari and once from Brave.

**What happened with TestFlight (for the record).** You said "testflight" at 9:33 pm; the workflow ran on this branch from 9:34 to 9:44 pm and passed: Apple's records hold both programs and the shared folder, both programs are signed for the store with it, and the upload was accepted as build 0.3.0.9. TestFlight first offered you the older build 0.3.0.8 (this afternoon's `main`, without the #165 fix and without sharing), because Apple had not finished processing 0.3.0.9; you installed that and noticed #165 was missing. I should have given you the build number to wait for before you opened TestFlight. By 10:16 pm the phone had 0.3.0.9 (I read the installed build over the cable), and you shared from it: a recipe from a site's print view, with its text, "working great".

**Two things from your sharing tonight, both written down:**
- A shared page arrives as a link, because a browser hands over only the address and the title. To get the text, select it and use **Share…** in the selection's own menu; the browser's Share button sends the link. Sharing a page with its text and pictures is an idea, #173, with your print-to-PDF route added to it (doc-md is not offered there, because it takes text, links and pictures, not files).
- Nothing on the phone says a shared note is on its way, so the first one looked lost for a moment: #170.

## The iPhone test you ran (for the record)

**What you share in this test goes into your real notes and syncs to your notes repository**, where it stays in the history even if you delete the notes afterwards. Share a page and pictures you do not mind keeping there.

| # | Do this | You should see |
|---|---|---|
| 1 | Open doc-md once | Your notes as before, and no bare cards on opening (the #165 fix is in this build) |
| 2 | Safari, any page → Share → **doc-md** | A small card: Cancel, "doc-md", Save, with the page's title in the box |
| 3 | **Save**, then open doc-md | A new note at the top with the page's title; in the note it is a link, and tapping it opens the page |
| 4 | Safari: press and hold a word, drag to select a sentence → **Share…** in the little menu (it may be behind the arrow) → doc-md → Save → open doc-md | A note with that text. The page's address is not in it: Safari does not pass it along with a selection |
| 5 | Photos: one photo → Share → doc-md → type a line → Save → open doc-md | A note with your line and the picture |
| 6 | Swipe doc-md away in the app switcher. Photos: Select, two or three photos → Share → doc-md → Save. Then open doc-md | One note with all of them, after a moment |
| 7 | Share anything → doc-md → **Cancel** | Nothing arrives |
| 8 | Let the phone sync, then look on the Mac | The notes are there with their pictures. No copy of doc-md was running on the Mac at 9:10 pm, so either start your notes app, or look at the repository on GitHub: the notes are in your folder for new notes, the pictures in the attachment folder with names starting `shared-` |

Where doc-md sits in the share sheet on your phone I have not seen. In the simulator it was in the first row of apps. If it is not in the row: scroll the row to its end → **More** → doc-md.


## What you get
- **doc-md in the share sheet** of other apps, for text, web links and pictures (up to ten at once).
- Tapping it opens a small sheet: what you are sharing, a box for a line of your own, **Save** and Cancel.
- The next time you open doc-md, each share is a **new note** in the folder for new notes, dated when you shared it:
  - a link shows the page's title and leads to the page;
  - text arrives as it was;
  - pictures get the photo button's treatment: smaller, and **without location or camera details**.
- Then the note syncs. **A share reaches the Mac only once you have opened doc-md on the phone**: the share sheet cannot sync by itself (#164 is about changing that).
- **Nothing you share is thrown away.** If something cannot become a note (a picture the phone cannot read, say), doc-md says so once on the home screen and keeps it under Settings → Shared items, with *Try again* and *Delete…*.
- If doc-md is stopped in the middle, the next start finishes: every share becomes one note, not none and not two.

## Different from what #76 said, as in the plan you approved
- No Swift plugin. Rust asks iOS for the shared folder itself, and the page never sees a path.
- The "Shared items" section in Settings, which only shows while something is waiting there.
- Several pictures in one share are one note.

## What I checked
- 1114 automated tests pass, the build too (929 before this work; 146 are new here, the others came with the #158 and #165 fixes from `main`, which is merged into this branch). Rust: 142 pass (`cargo test --no-default-features`; 19 are new here, 17 came with the #158 fix), and the iOS compile check is clean. The extension's own Swift tests: 12 pass.
- **In a real browser** at phone size, with pictures I generated: a link, a text, a sideways photo with a GPS position (saved upright, without it), a 48-megapixel photo (saved at 2048 × 1536), a screenshot-style PNG (kept as it is), a camera photo named `.png` (re-encoded all the same), and two items that cannot become notes (set aside, with the notice). Screenshots: `.verify/m6-browser-home-with-notice.jpg`, `.verify/m6-browser-settings-shared-items.jpg`.
- **The iOS simulator (iPhone 18 Pro Max, iOS 27.2), with the real share sheets,** on test notes and generated pictures:
  - doc-md is in Safari's share sheet for a page and for selected text, and in Photos' for one and for several pictures. I sent you the screenshot.
  - A page became a note with its title as a link. A selected word became a note with that word.
  - A picture with a GPS position, shared while doc-md was closed, with a typed line: one note; the saved file has no location and no camera data (I read it from the Mac: 4000 × 3000 with a position before, 1536 × 2048 without after).
  - Six pictures in one share, a 48-megapixel one among them: one note with six pictures, none larger than 2048 pixels, none with metadata.
  - I stopped doc-md when one of five pictures was saved. After the next start: one note with five pictures, nothing twice, nothing left behind.
  - With the shared folder made read-only, the card says "Not saved: doc-md could not save this, so nothing was kept. Try again."
  - Screenshots: `.verify/m6-sim-01-safari-share-sheet.png` to `.verify/m6-sim-11-home-after-the-pass.png` in the worktree.
- **The build for your phone** (9:09 pm): both programs are validly signed, both list the shared folder, the extension's ID is `com.paperhurts.docmd.share`, and both carry the same version. Tests on that exact code: 1114 pass.
- **An independent review** of the code, before any device: a second reader, given my claims to break. It found no way to replace a note, to reach outside the shared folder, or to get a photo's location through. It did find nine other problems, all fixed with a failing test first; the worst were an oversized share that would have sat in the inbox for good, and a page title that could have put a second link into the note. The automated review of that fix found a tenth (one odd item could have stopped every later run), also fixed. The list is in `PROJECT_STATUS.md`.

## What nobody has checked yet
- In the simulator I did not try: the notice for something that cannot become a note (tests and a browser only), a video or a file (doc-md should not be offered for those), and Photos' own switch that leaves the location out.

## The three portal steps, as you did them (for the record; `RELEASING.md` → Share extension has them too)
developer.apple.com → Account → **Certificates, Identifiers & Profiles → Identifiers**: the App Group `group.com.paperhurts.docmd`; the App ID `com.paperhurts.docmd.share` (Explicit) with App Groups configured for that group; App Groups with that group added to `com.paperhurts.docmd`. The identifiers have no hyphen. The portal also accepts `group.com.paperhurts.doc-md`, which would be a different group that the build cannot use; you chose the one without the hyphen (8:02 pm). With `doc-md shared inbox` the portal answered "invalid identifier" at 7:57 pm; which box that was about I do not know.

---

# #165: the phone's home grid showed bare cards on opening. DONE: your look on the phone passed, and it merged on your word as pull request #169 (2026-12-22, 9:07 pm). Nothing left for you

Branch `issue-165-home-grid-loading` in your doc-md folder (the main checkout). **You looked at it on your phone on 2026-12-22 and reported "165 passed" (7:48 pm).** I pushed the branch after that and opened its pull request. **You gave the word to merge at 9:05 pm; it merged as pull request #169 at 9:07 pm, and #165 is closed.** The build that is on your phone now (the M6 test build, above) carries this fix; a TestFlight run of `main` puts it on the phone without the Mac. Since 2026-12-22, 7:45 pm the branch also holds `main` as of pull request #167 (the #158 keychain fix), so the build on your phone has both changes, the same as `main` will after this merges.

## What was wrong
You reported it on 2026-12-22 from the new TestFlight build: on opening, the home grid first showed every note as a box with only a title or "Empty note", without Pinned, labels or pictures, and a moment later changed into the real grid. The app knows the list of files before it has read the notes, and the grid drew its cards from the list alone. With a few notes nobody sees that moment; with a large notes folder it lasts long enough to look broken. It is not caused by the photo work.

## What you get
- On opening, the home screen says **"Opening your notes…"** until the notes have been read, then shows the grid as it is. No bare boxes in between.
- The wait itself is as long as before; only what you see during it changed. How long it is on your phone, I have not measured. The app now writes that time to its debug log (Settings → Debug log, a line starting `[vault] indexed:` and ending `in … ms`).

## What I checked
- A new test that holds the file reads back: before the fix it found 8 bare cards, now none and the "Opening your notes…" line; after the reads, the notes with their text; and if the notes cannot be read, they are still listed.
- All automated tests pass (932 before `main` was merged in, 968 with it); in a browser at phone size the grid shows Pinned, Others and the label chips as before.

## What I have not checked
- **Your phone, with your notes.** The browser's demo notes load at once, so I have not seen the "Opening your notes…" line on a screen, only in the test.

## Your look (two minutes, phone on the cable): done, passed
1. Plug the phone in, unlock it, and tell me **"165 on the phone"**. I build this branch and install it over the cable (about two minutes, the same kind of build as this afternoon; it needs no Wi-Fi). I do this only when no other session is building.
2. Close doc-md in the app switcher if it is open, then open it.
3. You should see "Opening your notes…" for a moment, then the usual grid. No boxes with only a title, no "Empty note" where a note has text.
4. Tell me **"165 passed"**, or what you saw. If the wait feels long, tell me the number from the debug log; making the first read faster is the follow-up in #165.

After "165 passed" (given 7:48 pm): the branch was pushed, and its pull request #169 merged on your word at 9:07 pm; the next TestFlight run carries it. The wait itself (how long "Opening your notes…" stays) is now its own item, #168: measure it from the debug log first, then decide whether to speed up the reading.

---

# #158: sync looked disconnected after the Mac had slept. DONE: your check in the real app passed, and it merged on your word as pull request #167 (2026-12-22). Nothing left for you

Branch `issue-158-keychain-read-failed`, in the worktree `.claude/worktrees/great-satoshi-58b479`. You ran the check below in the real app on 2026-12-22 (7:08 to 7:12 pm) and reported that it passed. After that I pushed the branch and opened pull request #167 ("Closes #158"). On your word ("yes", 7:23 pm) it merged once CI had passed, and I removed the test setup from your Mac.

## Your check: passed, and the one thing it showed
In step 6 macOS showed its prompt **twice in a row** after one click on Try again. You typed the password twice and clicked Allow twice, and then the step passed. The steps had promised one prompt, so I looked at what happened:

- **The app asked the keychain once.** macOS keeps a log of this. It has two questions from the test window for the whole run: one at the start (7:08:42, which you denied at 7:09:25) and one for Try again (7:10:30). Nothing after that.
- **macOS asked you twice for that one question.** An entry in the keychain has two lists: the apps that may read it, and the signatures of the apps that may. You allowed the first at 7:11:14; four thousandths of a second later, inside the same read, macOS found that the test build's signature is not on the second list and asked again (its log says: "ACL partition mismatch … asking user about XARA partition"). You allowed that at 7:11:43.
- **"Always Allow" asks once, "Allow" asks twice.** That is what you told me you saw earlier with Always Allow, and it fits: Always Allow settles both lists with one answer.
- **Why the test build is asked at all:** a development build is not signed with a developer certificate. macOS tells such builds apart by a fingerprint of the program file, and that changes with every rebuild. For the keychain, each rebuilt development build is an app it has never seen. That is also why the start on the afternoon of 2026-12-22 needed a prompt in the first place. It is a nuisance of development builds, not of this fix, and it has its own issue now: #166.
- **After your Deny the app stayed quiet.** The log has no question from the app in the 65 seconds between your Deny and your Try again.

Nothing in the app changed after your check. The steps below are corrected (step 6), and the README says what to expect.

## What was wrong
On 2026-12-22 the app was started while the Mac was asleep. In that state macOS shows no dialogs, so it could not ask you whether doc-md may read its entry in the keychain, and the read failed. The app took "I could not read it" for "there is nothing there": Settings → Sync showed the empty Connect form, and it stayed that way until the app was restarted. You typed the repository and the token again. The saved connection had been in the keychain the whole time.

Typing it again does work, but it makes the app start over as on the very first connect. A first connect never deletes anything, and so it also cannot know that a note was deleted on the phone in the meantime: such a note would come back.

## What you get
- When the keychain cannot be read, Settings → Sync says **"Keychain could not be read"**, with the reason in plain words under it (for that afternoon: "The Mac was asleep when doc-md asked the keychain, so macOS could not show its permission prompt.") and a **Try again** button. On a computer the top bar says so too, in red.
- There is no Repository field, no token field and no Connect button on that screen. Nothing needs to be typed again.
- If the reason was one that passes by itself (the Mac asleep, the screen locked), the app asks again by itself: when you come back to its window, every five minutes, and on the phone when you open the app. When the keychain answers, sync carries on where it left off, without a restart.
- If **you** said no to the prompt (Deny, or closing it), the app does not ask again by itself. It waits for Try again. (My first version asked again on its own; the reviewer called that nagging, and it was.)
- While macOS is still showing its prompt and nobody has answered, the app says **"Waiting for the keychain"** instead of looking disconnected, and it no longer asks the keychain a second time behind the first prompt.
- The phone's Sync screen does the same.

## What I checked
- 965 automated tests pass (929 before). 36 are new; those that describe a bug were seen failing before its fix. `npm run build` passes.
- `cargo test --no-default-features`: 123 passed, 2 ignored (106 before). `cargo check --target aarch64-apple-ios` is clean. (Plain `cargo test` cannot build on this Mac, which has no CMake; CI runs it.) The real macOS keychain still takes, returns and forgets a throwaway value through the changed code.
- **In a real browser**, with the app's stand-in for the keychain made to fail: both screens (computer and phone layout) show the reason and Try again and no form; Try again brings "Synced just now" back; the "waiting" state shows and clears by itself when the stand-in answers; after a "no" the screen says it will not ask again by itself. Screenshots: `.verify/158-desktop-after-deny.jpg`, `.verify/158-phone-asleep.jpg`.
- **An independent review** (a second reviewer, given my claims as things to break). It could not break the main ones: no form, the sync state kept, one keychain read at a time, an answer within three seconds, the token nowhere. It found nine smaller things, among them one real bug (an answer that arrived in the same instant as the app's first question was lost, and the screen stayed on "Waiting") and the nagging after Deny. All are fixed or answered; the list is in `PROJECT_STATUS.md` → "Recent Work (2026-12-22, #158 keychain read failed)".
- The start command below, exactly as written: I ran it from this worktree on 2026-12-22 at 4:42 pm, on the final code. The window's process came up after about 20 seconds, and I stopped it again. For that run I took the test keychain entry out, so that no password prompt came up on your screen while you were doing something else; it is back in. I could not look at the window itself.

## What is still unchecked
- ~~The real macOS prompt in the real app~~: your check, passed (above).
- **The Mac being asleep.** I cannot put the Mac to sleep and start an app in it on purpose. The check below uses Deny instead, which goes through the same code up to one point: after a Deny the app does not ask again by itself, after "asleep" it does. That second half is tested only with the stand-in.
- **The iPhone.** Its keychain needs no prompt, so the case is rare there (a phone that has not been unlocked since it was switched on). The phone screen is tested in the browser only.
- **Windows and Linux** (#162).

## What I had put on your Mac for the check (removed on your word, 2026-12-22, 7:25 pm)
- A scratch vault with two notes: `.verify/keychain-test-vault` in the worktree. Your notes are not involved.
- A settings folder for the test copy of the app: `~/Library/Application Support/com.docmd.app.keychaintest/`. It points the copy at that vault and holds a small sync-state file for it, so that the copy counts the vault as one that has synced before, like your real one.
- **One entry in your login keychain**, named "doc-md sync (made-up test entry for issue 158, safe to delete)", account `b3a4da1c41ae9e18`. It holds a made-up repository name (`doc-md-test/keychain-check`) and a made-up token. I made it with the `security` command, so macOS does not trust doc-md with it and has to ask you: that is what the check needs. The entry of your real notes is a different one, and I did not touch or read it.

All three are removed. Of the keychain only that one made-up entry went; the entry of your real notes is still there, and I never read it. Four screenshots stay in `.verify/` in the worktree.

## Start the test window (a record: the test setup is removed, so this no longer shows what the table describes)
You said "start the keychain test app" at 7:07 pm, and I ran this. It works from the terminal beside this conversation and from your doc-md folder:

```bash
[ "$(git branch --show-current 2>/dev/null)" = issue-158-keychain-read-failed ] || cd .claude/worktrees/great-satoshi-58b479 && CARGO_BUILD_JOBS=2 npx tauri dev --config '{"identifier":"com.docmd.app.keychaintest","build":{"devUrl":"http://localhost:5426","beforeDevCommand":"npx vite --port 5426 --strictPort"},"app":{"windows":[{"title":"doc-md (keychain test)","width":1200,"height":800,"resizable":true,"fullscreen":false,"disableInputAccessoryView":true}]}}' -- --no-default-features
```

After about half a minute a window titled **doc-md (keychain test)** opens, and in front of it a prompt from macOS. If nothing opens and the terminal says "Found another Vite dev process", tell me: a preview of mine is still running and I stop it. It needs port 5426; "doc-md (import test)" on port 5427 is not touched.

## The check, as you ran it

| # | Do this | You should see |
|---|---|---|
| 1 | Start the test window. **Do not answer the prompt yet** | A macOS prompt saying that doc-md wants to use confidential information stored in "doc-md sync" in your keychain, with Always Allow, Deny and Allow. Behind it the window with two notes ("Keychain test", "Second note") |
| 2 | Wait about five seconds and look at the top right of the window | **"Waiting for the keychain"** in amber, left of the vault's name. Only one prompt, however long you wait |
| 3 | Click **Deny** on the prompt | The words in the top bar turn into a red **"Keychain could not be read"**. No new prompt comes, also not when you click into another app and back |
| 4 | Click into the window, press ⌘, and scroll down to **Sync** | "Keychain could not be read"; under it one line saying that the prompt was denied (or cancelled); a **Try again** button; and a paragraph that says the vault has synced before, that there is nothing to set up again, and that doc-md does not ask again by itself after a no. **No Repository field, no Access token field, no Connect button** |
| 5 | Click **Try again** | The same macOS prompt again |
| 6 | Type your Mac password and click **Allow**. macOS asks a second time straight away (the same question, for the second of the entry's two lists): type the password and click **Allow** again. With **Always Allow** it asks only once | Without restarting anything, the Sync section changes within a few seconds to **"Needs attention"**, with `doc-md-test/keychain-check` under it, the line "GitHub rejected the token. Connect again with a new one.", and the buttons Sync now and Disconnect |

Step 6 is the pass, although it reads like an error: the app got the made-up connection back out of the keychain and tried to sync with it, and GitHub refused the made-up token. With your real connection that line would be "Synced just now".

**Passed** means steps 2 to 6 show what the table says. Then say **"158 passed"**. If something differs, tell me the step and the words on the screen.

Two things to tell me either way, because they are what I could not see:
- **In step 4, the line under "Keychain could not be read".** If it says the prompt was denied or cancelled, macOS answers Deny the way I read it. If it says "The keychain answered with an error (…)", copy the words in the brackets: then the app does not recognise a Deny as a no, treats it like "asleep" and asks again when you come back to the window after half a minute, and I add those words to the list.
- **Whether a prompt ever came up without you pressing Try again** after step 3.

To close the test window: ⌘Q in it, or Ctrl+C in the terminal that started it.

## After the check
- Done after your check: I compared the sync-state file of the test copy with the one I had put there. It is the same, byte for byte (the point of the fix is that a failed read costs no state). Then I pushed the branch and opened pull request #167 ("Closes #158"), which merged on your word once CI had passed.
- Cleaned up on your word: the keychain entry, the scratch vault and the settings folder listed above are removed.
- The copy of the app that is open on your notes ("doc-md (import test)") still has the old behaviour until that copy is restarted from `main`, which has the fix now. Until then, if it ever shows the Connect form although you had connected it: do not type anything, quit it and start it again.

---

# M5, photos on the phone (#75): DONE. Passed on your iPhone and merged as pull request #159 on 2026-12-22; one step left, the TestFlight run

Branch `issue-75-photos` in your doc-md folder (the main checkout). **You tested it on your iPhone on 2026-12-22 and reported "all tests passed" (3:30 pm).** I pushed the branch after that; on your word it merged as pull request #159 when CI passed (3:36 pm), and #75 closed. On your phone is a test build of the branch, on your real notes, until the TestFlight run replaces it.

## What you get
- A **camera button on the toolbar above the keyboard**: a photo into the note you are in.
- A **camera button on the home bar**, beside the checklist button: a new note from a photo. The picker opens first; if you cancel, no note is made.
- iOS offers Take Photo, Photo Library and Choose File.
- Every picture is saved as a JPEG of at most 2048 pixels on its longer side, **with its location, time and camera details removed**. Anything of that kind is cut out of the file, and the file is checked once more before it is saved.
- **Pictures you paste on the phone get the same treatment.** That was not in the plan you approved: I had it down as a later issue, and the automated review of my commit pointed out that paste would then be a way around the rule. A pasted screenshot (PNG) keeps every pixel.

## What I checked
- 929 automated tests pass (850 before), and the build.
- `cargo test --no-default-features`: 106 passed, 2 ignored. `cargo check --target aarch64-apple-ios`: clean. (Plain `cargo test` cannot build on this Mac: the transcription feature needs CMake, which is not installed here. CI runs it with everything on.)
- **In a real browser** at phone size, with pictures I generated (no real photo is used anywhere): a sideways photo with a GPS position comes out upright and without it; a 48-megapixel one comes out at 2048 × 1536; a see-through PNG gets a white background; a small picture is not enlarged; a text file named `.heic` gives a message and saves nothing.
- **In the iOS 27.2 simulator** (2026-12-22, 9:45 to 9:55), with the same pictures in its photo library, pressing the real buttons:
  - both camera buttons open iOS's menu, and the photo picker opens without a prompt or a crash;
  - the sideways photo with a GPS position became a new note: upright, 1536 × 2048, and the saved file holds no location or camera data (I read the file from the Mac). The picker had said "Location Included";
  - the 48-megapixel photo went into that note through the toolbar button in about 6 seconds, and the app did not reload;
  - the see-through PNG got a white background;
  - "Take Photo" opens the simulator's stand-in camera, and closing it leaves no note behind;
  - all ten toolbar buttons fit above the keyboard.
  - Screenshots: `.verify/m5-sim-new-note-rotated.png`, `.verify/m5-sim-48mp-in-open-note.png`, `.verify/m5-sim-toolbar-ten-buttons.png`, `.verify/m5-sim-ios-menu.png`.

I started the simulator without your word. I had said I would wait for "simulator" because "doc-md (import test)" was open on your notes; it had closed by itself, so the reason was gone. The simulator and its dev server are shut down again. The simulator's own copy of the app now holds two test notes and three test pictures.

## What your iPhone test covered, and what nobody has checked
- **Passed on your iPhone (2026-12-22):** you reported that all seven checks passed: the camera into a new note and into an older one, a library photo, cancelling, the ten-button toolbar, the home cards, and the photos arriving on the Mac.
- **Not checked by anyone: the files of the photos made on your phone.** The removal of location and camera data is tested on generated pictures, and I confirmed it in the simulator on a picture with a GPS position. I have not looked at your files. Say "check the photos" and I read only the list of segments in those files, not the pictures and not the notes.
- **Not known:** whether the library photo you chose was a HEIC, and how much memory the phone used.

## The iPhone test (about ten minutes, at the Mac)

**What is on the phone now (2026-12-22, 3:02 pm).** A test build of this branch that carries its own files, installed over the cable in place of the app that was there, on your real notes. It needs no Wi-Fi, no Local Network permission and nothing running on the Mac. I installed it without opening it: tap the doc-md icon. After the merge, the TestFlight build takes its place.

**The photos you take will sync to your notes repository** and stay in its history even if you delete the notes afterwards. Photograph something you do not mind keeping there (your desk).

### Start
Tap doc-md on the phone. Nothing else is needed.

**What happened before that, so you know what you saw.** On your "phone" at 2:39 pm I first put a development build on the phone, the kind that loads its pages from the Mac over Wi-Fi. It showed "Failed to request … did you grant local network permissions?" while the phone was on 5G, and a blank screen after the phone joined Wi-Fi. The phone did fetch the app's files from the Mac between 2:49 and 2:56 pm, no JavaScript error came back, and then every connection from the phone dropped. I could not prove the cause; it fits the phone falling off Wi-Fi and the build starting over each time. You wrote at 3:00 pm that you had done "the photo check"; which checks and with what result is still to be written here. I stopped the dev server and built the self-contained copy instead (two minutes):

```bash
cd ~/dev/doc-md && npx tauri ios build --debug --export-method debugging --ci
```

```bash
cd ~/dev/doc-md && xcrun devicectl device install app --device <UDID> src-tauri/gen/apple/build/arm64/doc-md.ipa
```

I ran both from that folder, the second with the phone's identifier in place of `<UDID>` (`xcrun devicectl list devices` shows it). Not checked by me: that this build opens and shows your notes. I did not open it, because you were away from the phone test at that moment.

### Checks

| # | Do this | You should see |
|---|---|---|
| 1 | Home, the camera button on the bottom bar, **Take Photo**, take one, Use Photo | iOS may ask for camera access the first time (the simulator did not). A new note opens with the photo, upright |
| 2 | In that note: tap under the photo, type a word, tap the camera button above the keyboard, **Photo Library**, choose a photo, confirm with ✓ | "Adding photo…" for a moment, then the photo on its own line under your word. The keyboard stays down; tap the note to go on typing |
| 3 | Open an older note, put the cursor at the end of a line, camera button, **Take Photo** | The photo on its own line after that line. Nothing else in the note changed |
| 4 | Home, camera button, then tap outside the menu. Again, Photo Library, close it with ✕ | No new note either time |
| 5 | Look at the toolbar above the keyboard | Ten buttons and the keyboard-down arrow, none cut off, each easy to hit |
| 6 | Back on home | The cards of those notes show the photos |
| 7 | Wait for the phone to sync, then open your notes on the Mac and let it sync | The notes are there and show their photos |

For check 7: "doc-md (import test)", the copy of the app on your notes, is open again (since 2:30 pm on 2026-12-22; I saw it running, I cannot see its window). Settings → Sync in that window says whether it is connected; if macOS asks about the keychain, answer it so the app can sync. If the window has closed, the Keep-import session reopens it when you tell it "open my notes". That copy is the app from before M5, which is enough here: the Mac already showed pictures before M5.

**Tell me if any of these happen:**
- The screen flashes blank after the camera and the note comes back without the photo. That is iOS running out of memory for the page: the one risk I know of.
- "doc-md could not read that picture." Tell me what kind of picture it was (a screenshot, a Live Photo, something from another app).
- A photo lies on its side.

**If you want the location check done on your photos too:** say "check the photos". I would read only the structure of the photo files made during the test (the list of segments, which is where a location would sit), not look at the pictures and not read the notes.

**If the phone app shows a blank screen or will not open:** tell me what you see. This build does not use the Mac, so the dev server is not the cause any more.

## After the test
**Passed (your word, 2026-12-22, 3:30 pm).** What follows:
1. Done: `issue-75-photos` was pushed and merged as pull request #159 (your word, CI passed).
2. **Left:** GitHub, Actions, **iOS (TestFlight)**, Run workflow on `main`: about 20 minutes plus Apple's processing. That build replaces the test build on the phone.

---

# Windows pass follow-ups (2026-12-21): tested twice on the Windows PC, merged on your word as pull request #151 (23:56, when CI passed)

You asked me to fix #129, then to file and fix everything I found, then to run the hands-on test on Minerva myself. At 23:19 you wrote: test again if I think it is needed, otherwise merge after CI passes. I thought it was needed: the 50 ms fix (#147) and the merge with `main` had both changed the code the nine steps exercise, after the first run. So I ran them again in the native app on the combined build. They passed. The five branches are pushed together as one pull request, #151. It merged by itself at 23:56, when CI had passed.

| Issue | What was wrong | Now |
|---|---|---|
| #129 | Esc in the command palette left the note without a cursor | The cursor is back where it was |
| #131 | The same in search and in "name this note"; **Settings (Ctrl+,) and the graph left the cursor in the note behind them, so typing changed that note**, and Esc did not close Settings; Enter and Esc did nothing in "Delete …?" | Each of them takes the keyboard while it is open and gives it back when it closes |
| #132 | A key in "name this note" was handled twice and also answered a dialog waiting behind it | Handled once |
| #147 | The palette, search and "name this note" took the keyboard 50 ms after they appeared; a key sent in that time went into the note | They take it the moment they appear |
| #101 | Ctrl+D selected a word before opening the daily note (the graph half of #101 was fixed on the Mac the same evening) | It does not |
| #144 | **Windows only, found during the first test:** deleting an open note from the file tree left its tab open, and one typed letter brought the file back. Renaming one left the tab on the old name, and the next letter made a second file. Edited notes showed twice in search. The tree never marked the open note | All four gone |
| #135 | A formula written on one line as `$$…$$` showed with a `$` on each side | It is a block formula |
| #133 | `npm audit`: 13 advisories (1 critical, in the dev server) | 0; KaTeX went from 0.16 to 0.19 |
| #134 | The docs started the app with a `cargo tauri` that was older than the project's on this PC; one generated file was stale | Docs use `npx tauri`; the file is regenerated; this PC's `cargo tauri` is now 2.13.0 |

**#145 is not in this list any more.** I had fixed it here too, but the Mac session fixed it the same evening and merged first (pull request #148, section below). My branch for it is not pushed.

## The two tests on Minerva (nobody was at the PC)

Real key presses in the native app, in the scratch vault. After each typed letter I read the file on disk.
- **First run, about 21:15 to 21:40:** the build before `main` was merged in.
- **Second run, 23:27 to 23:34:** the combined build, tonight's `main` plus all the branches.

| Step | First run | Second run |
|---|---|---|
| 1. Palette: Ctrl+K, Esc, type a letter | Passed | Passed: the letter landed where the cursor had been |
| 2. Settings: Ctrl+`,`, type, Esc | Passed | Passed: the note did not change; Esc closed Settings; cursor back |
| 3. Search: Ctrl+Shift+F, Esc | Passed | Passed |
| 4. Graph: Ctrl+Shift+G, type, Esc | Passed | Passed: note unchanged, no find box, cursor back |
| 5. From the palette: Settings; Open file… for a closed note and for an open one | Passed, all three | Passed, all three |
| 6. New note: Esc, then with a name | Passed | Passed |
| 7. Delete with Enter | Passed. **Found #144** (the deleted note's tab stayed open) | Passed: the tab closed, the file stayed gone, a typed letter did not bring it back |
| 8. Ctrl+D with the cursor in a word | Passed | Passed: today's note opened, nothing selected |
| 9. Math: one-line and three-line formulas | Passed | Passed: two centred formulas, no `$` |

Also in the second run:
- **Keys sent with no pause after the shortcut (#147):** a letter straight after Ctrl+K landed in the palette's box, letters straight after Ctrl+Shift+F in the search box, a name typed straight after "New note" in the name box. None reached the note.
- **#144 again:** renaming an open note in the tree moved its tab and the next letter went into the renamed file; search listed each note once; the tree marked the open note.
- **The scratch vault's 13 files are byte-identical before and after.** The two test notes I made were deleted through the app.

## What happened around the second run

- **`main` moved a third time, at 23:25, while I was testing:** the Mac session merged its own fix for #145. The two branches of mine that carried my fix now carry main's files instead. What gets merged differs from what I tested only in that one test file's name, the test that guards file names, and docs; the app's code is the same.
- **A Windows dialog is waiting for you on the PC:** "Let Claude turn off the screenshot border when taking screenshots or recording the screen?" It has been there since 21:14, minimised. Windows counted it as the front window, which stopped my clicks until you allowed `pickerhost.exe`. I clicked past it and did not answer it. Yes or No is yours.
- **I started your installed doc-md once by mistake** (23:25) while trying to bring the test window to the front, and stopped it about a minute later. It showed the scratch vault with no note open; I typed nothing in it.
- **The clipboard on the PC holds the test formulas again:** the tool pasted them.
- **hurricane-party:** its hands-on test had ended at 22:34 and the PC had seen no input for 50 minutes when I started. Its report mentions two input events at 22:17 and 22:27 that it could not place; they were not mine (I sent nothing to the screen between 22:00 and 23:20).
- **Seen in the test, filed, not a regression:** after a note is deleted from the tree the keyboard is on nothing until you click (#149). A tab you switch back to starts with its cursor at the top (#95, already filed).
- **Found by the last checks before pushing, fixed in the same pull request:** the type checker reported two new errors in the file-name test that came with #148 (#150). The test itself was fine.
- **CI caught one fault in my dependency update before the merge:** `npm audit fix` on Windows had dropped two lock file entries that `npm ci` on a Mac requires. Nothing on the PC noticed; the pull request's iOS check failed on it within seconds. I put the two entries back exactly as `main` had them, and both checks passed.

## What I need from you

**1. Nothing for the merge.** Pull request #151 holds all five branches, each as its own merge commit. It merged at 23:56, when both CI checks had passed, and closed #129, #131, #132, #147, #101, #144, #135, #133, #134 and #150. I had planned one pull request per branch. `main` requires a pull request to be up to date with it, so five would have meant five rounds of update-and-wait; they travel together instead, and any one of them can still be reverted alone.

**2. The Windows dialog on the PC** (above).

**3. Things only you can decide to delete** (none urgent): the throwaway repository `paperhurts/dm-notes-wintest`; the scratch vault `.verify\win-pass-vault` (**it holds a note of yours since 2026-12-23: copy it out first**); the local branches `test-windows-followups`, `test-windows-followups-2` and `issue-145-windows-reserved-fixture`; now that #151 is merged, the five issue branches and `issue-129-windows-pass-followups` (that one is on GitHub too); the worktrees under `.claude\worktrees\`; and the test token on GitHub (yours to delete).

## Worth knowing
- Your doc-md folder on the PC is back on `main` (switched after the merge, on your word): `591270e`, level with GitHub. `git pull` works there again, and the 850 tests, the build and `npm audit` (0) pass on it.
- The installed doc-md and the test build share their settings, so the installed one still opens the scratch vault, as it has since the Windows pass.

## To try it yourself
In your doc-md folder (about a minute to start; it opens the scratch vault):

```powershell
npx tauri dev
```

The nine steps are the table above. For #144: open a note, right-click it in the file tree, Rename; the tab should take the new name. Delete it the same way; the tab should close.

---

# #145: `main` could not be checked out on Windows. Fixed; one command on the PC shows it

**What was wrong.** The Google Keep import (#142) added invented test notes. One of them tests a note titled `CON`, and its file was named `CON.json`. Windows keeps `CON` for a device, with any extension, so on the PC `git pull`, `git checkout main` and every new branch stopped with `error: invalid path '…/Keep/CON.json'`. The Mac and CI (Linux) accept the name, so nothing here noticed. It was found on the Windows PC an hour after the merge.

**What changed.** The file is now `Device name.json`; the title `CON` is still inside it, so the import is tested as before. A new test (`src/lib/services/repoFileNames.test.ts`) fails when any file in the project has a name Windows cannot hold. I wrote it first and it failed on `CON.json`. All 790 tests and the build pass. Nothing in the app changed.

**What I could not check from the Mac:** the checkout on Windows itself. **The Windows session checked it the same night:** it fetched `main` with this fix (`594ce4e`) and merged it into the follow-up branches on the PC; Git wrote every file, with no "invalid path".

**Your check, on the Windows PC, in your doc-md folder** (done by the Windows session on 2026-12-22, after #151 had merged: `git pull` on `main` there answers "Already up to date", with no "invalid path"; run it yourself if you like):

```powershell
git pull
```

**Expected:** it finishes and lists the changed files, with no "invalid path". If your folder was left half-way by the failed pull, `git status` says so; tell me what it prints before doing anything else.

---

# M4, import from Google Keep (#74): DONE. Your test passed on 2026-12-21; your Keep notes are in doc-md and on your phone

Merged on 2026-12-21 as pull request #142, on your word (it landed with #143, which contained it); #74 is closed. **The commands in this file start from your doc-md folder** (the main checkout). The steps below are kept for the record.

**From now on:** your notes are in the notes folder you chose on 2026-12-21, which syncs with `paperhurts/dm-notes`. The test app that you used is a separate copy of doc-md with its own settings. In your normal doc-md, open that folder (Switch, in the sidebar). The connection is kept in the Mac's keychain per notes folder, so it should be found; macOS may ask once whether doc-md may use it. If Settings → Sync says it is not connected, connect again with the same repository and a token: connecting never deletes or overwrites.

**What it is:** a command on the computer, **Import from Google Keep…** (command palette, Ctrl/⌘ + K). You choose the unzipped `Takeout/Keep` folder, it shows what it found, and after **Import** it writes one note per Keep note into `keep/`, pictures into `attachments/keep/`, and gives a report. Each note keeps the date it was last edited in Keep, so the phone's grid shows them in the order you know. It never replaces a file, and running it twice imports nothing twice.

**What works without you (all done):** the frontend and Rust tests (counts in `PROJECT_STATUS.md`), the build, the iOS compile check, and the whole flow by hand in the browser with an invented export of 31 notes: the preview, the report, the notes on the desktop and on the phone screen, checkboxes that tick in both, the phone grid in Keep's order. Screenshots: `.verify/m4-*.jpg`.

**What only you can do:** click through the system's folder dialog in the real app (my tools cannot drive a development build's window), and bring your own export.

## What I needed from you first (both settled, 2026-12-13)

1. **Your export.** It is on the Mac, unzipped in `~/keep-takeout/export` (a private folder in your home folder, outside this repository and outside any notes folder, so no git command and no sync can pick it up).
2. **Notes for me to read: none needed.** Over the whole folder I ran only `node scripts/keep-check.mjs survey <folder>`, which prints counts: how many files of each type, which JSON field names occur, how many notes are pinned, archived, untitled or in the trash, how many attachments are missing. No titles, no text, no labels. It found no field the importer does not know, so I opened none of your notes.

Nothing about your export is written in this repository, an issue or a pull request: not its contents, not its file names, not its counts. The counts are in our chat.

## Part 1: the invented export in the real app (about 2 minutes)

This checks the one thing I could not: the real folder dialog and the real file system.

**Optional now.** Part 2 goes through the same folder dialog and the same file code with your own export, so you can go straight there. Do this part first only if you want to see the invented export.

1. **Start the test app.** Tell me "start the import test app", or run this yourself (I ran exactly this; the window opens after about half a minute, longer the first time):

```bash
cd .claude/worktrees/exciting-rosalind-015603 && npx tauri dev --config '{"identifier":"com.docmd.app.keeptest","build":{"devUrl":"http://localhost:5427","beforeDevCommand":"npx vite --port 5427 --strictPort"},"app":{"windows":[{"title":"doc-md (import test)","width":1200,"height":800,"resizable":true,"fullscreen":false,"disableInputAccessoryView":true}]}}' -- --no-default-features
```

   A window titled **doc-md (import test)** opens on an almost empty scratch vault (`keep-test-vault`, one Welcome note). It is a separate copy of the app with its own settings; it does not sync.

2. **Put the invented export's path on the clipboard** (I ran this without the last step, `| pbcopy`, so as not to replace what was on your clipboard; the path it prints is the right folder):

```bash
cd .claude/worktrees/exciting-rosalind-015603 && printf %s "$PWD/src/lib/services/__fixtures__/keep-takeout/Keep" | pbcopy
```

3. In the test app press **⌘K**, type `keep`, press **Return** ("Import from Google Keep…").
4. The Mac's folder dialog opens. Press **⌘⇧G**, paste (**⌘V**), press **Return**, then **Open**. (If macOS asks whether doc-md may access a folder: Allow.)
5. **Expected, before anything is written:** "In **keep-takeout/Keep**: 27 notes to import into keep/. 4 attachments to copy into attachments/keep/. 1 more is named by a note but not in the export. 1 note in Keep's trash will be skipped. 1 empty note (no title, no text) will be skipped. 2 files are not readable as a note and will be listed."
6. Press **Import 27 notes**. **Expected report:** Notes imported 27 · Pictures 3 · Other attachments 1 · Skipped (in Keep's trash) 1 · Skipped (empty) 1 · Not imported 2 (`Broken.json`, `Not a note.json`) · Imported with something missing: `Lost picture.json`.
7. Press **Done**. A `keep` folder is in the file tree. Open `keep/Groceries.md`, switch to **Preview** (top right of the editor) and tick a box. Then switch to **Split**: the right-hand pane shows four checkboxes with their text and nothing else (no `[ ]` beside a box, no heading made of "tags: …"). Open `keep/Dinner plans.md` in Split as well: three lines on the right, as on the left, not one run-on line. That is the check for #126, #127 and #124.
8. Run the import once more (steps 3 to 6). **Expected:** Notes imported **0**, Already in the vault **27**, Pictures 0.
9. **Tell me "sample done"** (and anything that looked off). I then check from here that the files carry Keep's dates and that every note matches the export.

## Part 2: your export in the real app, into a scratch vault. PASSED 2026-12-21

**Passed.** You ran the import in the test app through the real folder dialog. The preview and the report said what the rehearsal had said. What the app wrote is identical to the rehearsal, file by file, with Keep's date on every note; the check script found every note; a second run imported nothing and found every note already there; ticking a checklist, the Split view (the fixes in the section below) and your spot-checks against Keep held. The steps are kept below for the record.

Nothing reaches your real vault or your phone in this part. The scratch vault is `~/keep-takeout/scratch-vault`, beside the export and outside this repository.

**Already done from here (2026-12-13), without opening a note:** a rehearsal that ran the app's own import code over your export into `~/keep-takeout/dry-run-vault`. Every note was imported, nothing was left out or reported; the check script found each one with the same dates, text, checklist, labels and pictures; every imported note reads back through the app's own note and phone-card code; and a second run wrote nothing. What a rehearsal cannot do is the system's folder dialog and the Rust file code. That is this part.

1. Tell me **"start the import test app"**. I point it at the empty scratch vault and start it (the window is titled **doc-md (import test)**; it does not sync).
2. **⌘K** → `keep` → **Return**. In the folder dialog press **⌘⇧G**, type `~/keep-takeout/export/Takeout`, press **Return**, then **Open**. (If macOS asks whether doc-md may access the folder: Allow.)
3. **Expected preview:** the note and attachment counts I gave you in chat, nothing in Keep's trash, nothing unreadable, and a line for the empty notes that will be skipped (your decision of 2026-12-13: a note with no title, no text and nothing attached would only be a blank card). Press **Import**.
4. **Expected report:** the same counts, with a row "Skipped (empty)"; "Not imported" is 0 and nothing is listed as missing.
5. Tell me **"import done"**. I then compare the scratch vault with the rehearsal file by file (they must be identical, dates included) and run the check script (`verify`).
6. Open one of your checklists, switch to **Preview** (top right of the editor) and tick a box: it stays ticked, and the note's file says `[x]`. Then switch to **Split**: the right-hand pane shows the boxes with their text, no `[ ]` beside a box, no heading made of "tags: …", and a note typed line by line shows line by line (the Split-view fixes in the section below).
7. **Spot-check ten notes of your choice** against Keep: a long one, a checklist, one with labels, one with a picture, a pinned one, an archived one, an untitled one, one with an odd title, your oldest and your newest.

## Part 3: for real, and onto the phone. PASSED 2026-12-21

**Passed.** The import into your notes folder was identical to the rehearsal. You took out what you did not want on GitHub, then connected sync yourself. The first sync carried the notes and pictures up in one commit, with Keep's date on every note; a change made on another device reached the Mac two minutes later; your phone's notes came down. On the phone the notes, their dates, pins, archive and labels were as expected, and you said "test passed".

**This part puts the imported notes on GitHub, in your private notes repository `paperhurts/dm-notes`.** That is how they reach the phone; I checked on 2026-12-13 that the repository is private. Sync stores every note there as plain text, so the order below leaves a moment, before sync is connected, to take out anything that should not be there.

1. **Your notes folder.** A new, empty folder on the Mac that no other service syncs (not inside iCloud Drive's Desktop or Documents, OneDrive or Dropbox: a vault there is uploaded to that service too, and two sync systems on one folder can make duplicate notes; #138). Tell me the folder and I start this branch's app on it. Sync is not connected at this point.
2. **Run the import there**, same steps as Part 2. The report should match Part 2's.
3. **Take out what should not be on GitHub**: edit or delete those notes now. A note you edit gets today's date and moves to the top of the phone's grid. From here on, do not run the import again in this folder: a note you edited or deleted would come back from the export as a second copy.
4. **Connect sync:** Settings → Sync, `paperhurts/dm-notes`, a token (README → "Sync between devices"; a new fine-grained token takes a minute). Before anything moves, the preview says how many files go up and how many come down; your phone's notes come down. I cannot rehearse this step for you: it needs your token, which I must never see.
5. Leave the app open and let it sync. The notes go up in one sync; pictures go up one by one.
6. **On the phone**, after its next sync: the Keep notes are in the grid, newest edit first, mixed in by date with your other notes; pinned ones under Pinned; archived ones under ☰ → Archive; labels as chips. Open an old note: the line at the bottom reads "Edited" with its Keep date, not today's. Tick a checklist item.
7. **Tell me "test passed"** (or what was off). Only then do I push the branch and open the pull request.

## When it is all done: the copies of your export

Each of these holds your Keep notes, including the ones you took out before syncing. I delete none of them without your word; tell me which should go.

- The `.zip` you downloaded on the Mac (Downloads) and the one in `sidignore/` in the main checkout (git ignores that folder on this Mac through a local rule).
- `~/keep-takeout/`: the unzipped export (`export`), the two rehearsals (`dry-run-vault`, `dry-run-vault-2`), the scratch vault (`scratch-vault`) and the lists of notes to review.
- The Mac's Trash, if you put pictures there during the clean-up.
- Google Keep itself, once you trust what is in doc-md.
- The copy on your Windows PC.

## To undo an import

Imported notes are in `keep/` and their attachments in `attachments/keep/`, and nowhere else. Deleting those two folders undoes it; on a synced vault the deletion travels to the other devices. I will not delete anything without your word.

## Worth knowing

- **Untitled Keep notes** are named by the date and time they were created (`2021-03-04 1722`). The phone shows such a note without a title, as Keep did; in the desktop's file list you see the date.
- **Labels are case-sensitive in doc-md.** A Keep label "Shopping" and an existing doc-md label "shopping" show as two chips.
- **Not carried over:** colours, who a note was shared with, reminders, and bold / italics / headings inside a note (the text comes over plain; #125).
- **Split view:** the three things that looked wrong there with every note (a `[ ]` beside each checkbox, frontmatter as a big heading, lines run together) are fixed on this branch; see the next section.

# Split view: `[ ]` beside checkboxes, frontmatter as a heading, lines run together (#126, #127, #124): DONE, you looked at it on your own notes on 2026-12-21

You asked for the bugs found on the way to be fixed while Takeout prepares the export. Branch `issue-126-preview-fixes`, stacked on the import branch in the same worktree. Merged on 2026-12-21 as pull request #143, on your word; #126, #127 and #124 are closed.

**What was wrong** (on `main`, with every note, only in the right-hand pane of Split view): a task line showed as "☐ [ ] Milk", and a note with frontmatter (pinned, labelled or imported) opened with a rule and a line like "pinned: true tags: [shopping]" in heading size.

**Now:** a task line is a checkbox and its text; the frontmatter block is left out of that pane. The source pane and Preview mode are as before. Before and after: `.verify/preview-126-127-before.jpg` and `-after.jpg`.

**And, on your yes (#124):** a line break in a note is a line break in that pane. Before, lines with no blank line between them were joined into one paragraph. One thing to know: lines you wrapped by hand inside a paragraph stay separate lines there now.

**To look at it**, either:
- do Part 1 of the import test above: step 7 covers it; or
- without the app, in a browser (I ran exactly this; stop it with Ctrl+C):

```bash
cd .claude/worktrees/exciting-rosalind-015603 && npx vite --port 5426 --strictPort
```

  Open http://localhost:5426, click **inbox** → **Groceries.md**, press **Split**. Expected on the right: eight checkboxes (the first two ticked) with their text; no `[x]`, no heading. Then **Welcome.md**: heading, bold, three tasks, a quote and a link, as always. Then the note named `2026-12-08 0915.md`: two lines on the right, not one.

**Done on your yes (2026-12-12):** the unused checkout `.claude/worktrees/issue-126-split-preview` and its empty branch are removed.

**Merging:** this sits on top of the import branch, so it goes in after the import, or I move its one code commit onto `main` if you want it merged first.

---

# #137: ⌘Shift+F / ⌘Shift+G / ⌘Shift+E on the Mac: DONE, your check passed 2026-12-21; merged as pull request #141

You ran the check below in the "doc-md (shortcut test)" window on 2026-12-21 and said "137 passed". It was merged that evening as pull request #141, and #137 is closed. **Nothing is left for you.** The test window is closed. The steps are kept below for the record.

Branch `issue-137-mac-cmd-shift-shortcuts`, in the worktree `.claude/worktrees/epic-newton-7f5050`.

**The start command was wrong the first time, and is fixed.** It began with `cd .claude/worktrees/…`, which only works from the main doc-md folder. The terminal next to the conversation starts inside the worktree, so for you it stopped at `cd: no such file or directory` and started nothing. The command below works from either place: it only changes folder when it is not already on this branch. I ran it from the worktree's terminal on 2026-12-21, which is where you ran it.

**What was wrong.** With ⌘ held, a Mac reports the letter in lower case even while Shift is down: ⌘Shift+F arrives as "f", Ctrl+Shift+F as "F". The app accepted only "F". So Search, the graph and the view-mode switch answered to Ctrl and not to ⌘, although Settings lists them with ⌘. Caps Lock broke the letter shortcuts the same way. I confirmed the cause from WebKit's source and from this Mac's keyboard layout, and the new tests press each key the way a Mac sends it. What none of my tools can do is press real keys in the Mac app. That is this check.

## Start the test window

A separate copy of the app, titled **"doc-md (shortcut test)"**, with its own scratch vault of two notes. Your own doc-md, your vault and the other test window (the one on port 5427) are not touched. It needs port 5428.

```bash
[ "$(git branch --show-current 2>/dev/null)" = issue-137-mac-cmd-shift-shortcuts ] || cd .claude/worktrees/epic-newton-7f5050 && npx tauri dev --config '{"identifier":"com.docmd.app.keystest","build":{"devUrl":"http://localhost:5428","beforeDevCommand":"npx vite --port 5428 --strictPort"},"app":{"windows":[{"title":"doc-md (shortcut test)","width":1200,"height":800,"resizable":true,"fullscreen":false,"disableInputAccessoryView":true}]}}' -- --no-default-features
```

Or say "start the shortcut test app" to the session that built this, and it starts it for you.

You should see two notes in the sidebar: "Second note" and "Shortcut test". I could not look at the window myself, so if it says "No vault open" instead: use the button there and pick `.claude/worktrees/epic-newton-7f5050/.verify/shortcut-test-vault` (in the folder picker, ⌘Shift+. shows hidden folders).

## The check (about two minutes)

1. Click "Shortcut test" in the sidebar, then click into the note's text.
2. **⌘Shift+F**: the "Search notes..." box opens. Esc closes it.
3. **⌘Shift+G**: the graph opens (two dots and a line), and nothing else. Esc closes it and the cursor is back in the note.
   - Before the second commit on this branch, the editor's own find bar opened as well and showed at the bottom of the graph (the second case of #101). You said to fix it here; it should not appear. ⌘F still opens that find bar, as it should.
4. **⌘Shift+E**: the highlighted button at the top right of the note moves on: Split → Preview → MD → Split.
5. The same three with **Ctrl**: Ctrl+Shift+F, Ctrl+Shift+G, Ctrl+Shift+E. They worked before and still should (the graph again without a find bar).
6. **Caps Lock on**: Ctrl+K and ⌘K open the command palette (Esc closes it); ⌘Shift+F and Ctrl+Shift+F open Search. Caps Lock off again.
7. Optional: **⌘Shift+D** no longer opens the daily note (⌘D still does). ⌘Shift+K and ⌘Shift+S used to open the palette and save as a side effect of the same quirk; they no longer do either.

**Passed** means steps 2 to 6 do what they say. Say "137 passed" and the branch gets pushed and a pull request opened ("Closes #137"). If a key does nothing, say which one and whether the cursor was in the note.

To close the test window: ⌘Q in it, or Ctrl+C in the terminal that started it.

## What this left on the Mac: removed on your word, 2026-12-21

Deleted after the check, when you said "yes delete them": the scratch vault (`.verify/shortcut-test-vault` in the worktree), the test window's settings folder (`~/Library/Application Support/com.docmd.app.keystest/`), the worktree's Rust build (`src-tauri/target`, which gave 1.5 GB back) and the preview setting (`.claude/launch.json` in the worktree). Your own doc-md, your vault and the main checkout's build cache were not touched.

So the start command above is a record now. Run again, it would compile the Rust side from nothing (about ten minutes) and open with no vault.

---

# Windows pass (#88): done 2026-12-15, everything passed

You ran sections B to E by hand on the Windows PC; I ran section A and checked the files, the repository and Credential Manager from the shell. Every box on #88 is ticked. The table is in `PROJECT_STATUS.md` → "Recent Work (2026-12-13 → 15, Windows pass #88)". One bug came out of it: **#129**, Esc in the command palette leaves the note without a cursor.

## Left for you, none of it urgent
- **Delete the test token** on github.com → Settings → Developer settings → Fine-grained tokens. It only reaches `paperhurts/dm-notes-wintest`, and the PC no longer stores it.
- **The throwaway repository** `paperhurts/dm-notes-wintest` (private) and **the scratch vault** `.verify\win-pass-vault` are still there. Say the word and I delete them, or delete them yourself.
- **Your real vault on Windows is not connected.** To connect it: open it in doc-md, Ctrl + `,` → Sync, repository `paperhurts/dm-notes`, a token for that repository, Connect. The app says what it will upload and download before it does anything.
- **`cargo tauri` on this PC was 2.10.1**, older than the project's 2.13.0. Done on 2026-12-21 (#134); the command was:

```powershell
cargo install tauri-cli --version 2.13.0 --locked
```

- **The installers** from this pass are in `src-tauri\target\release\bundle\` (`msi\doc-md_0.3.0_x64_en-US.msi`, `nsis\doc-md_0.3.0_x64-setup.exe`). They built; nobody installed them.

---

# M3 sync (#21): done, merged as PR #119; on your phone since 2026-12-12

Your tests passed on the Mac and on the iPhone, and again on TestFlight build 0.3.0 (7). The steps you ran, and the results, are in this file's history at commit `41b3633`.

- **The Mac test set-up is gone**, removed on your word (2026-12-12): the "doc-md (sync test)" app's settings, its keychain entry, its scratch vault and its worktree. Since 2026-12-21 your notes folder on the Mac is connected to `paperhurts/dm-notes` (top of this file); the phone has been since 2026-12-12. The token you made for that test still exists on GitHub; revoke it there if the phone uses a different one.
- **To connect a computer:** README → "Sync between devices". Connecting never deletes anything.
- **Windows** passed on 2026-12-15 with a scratch vault and a throwaway repository (#88, the section above). Your real vault there is still to connect.
- The test left a few commits in `paperhurts/dm-notes`. It is private and the history does no harm.

---

# Ctrl+I / Cmd+I italic (#100): fixed by an outside PR, merged as PR #109

Someone you don't know (paarthjawalkar) sent a fix for #100 from a fork. I reviewed it for correctness and safety, resolved its one-line conflict with `main`, and merged it on your say-so (2026-12-12).

To see it, in the desktop app (after `git pull` on `main`, then `npm run tauri dev`):

1. Open any note and select a word.
2. Press **Cmd+I** (Ctrl+I on Windows). Expected: the word is wrapped in underscores, `_word_`, and shows as italic in the preview.
3. Press it again. Expected: the underscores are gone.

What I checked: the PR's own test fails without the fix and passes with it, all 616 frontend tests pass, the build is clean, and steps 1 to 3 work in the browser's demo mode on the Mac (Cmd+B still works too). Not tried: the native app and Windows; add it to your Windows pass (#88) if you like.

# M2, the Keep-style phone UI (#73, #84): done, your iPhone test passed 2026-12-11

Pushed as a PR from `issue-73-mobile-shell`. The test steps you ran are in this file's history at commit `70c18a8`.

## To get the new UI on your phone without the Mac
After the PR merges: GitHub → Actions → **iOS (TestFlight)** → Run workflow on `main`. About 20 minutes plus Apple's processing. Until then the phone has the dev build from the Mac, which only works while the Mac's dev server is running; reinstalling from TestFlight brings back the old build.

## Still open, when you have a moment
- **Autocorrect in notes is on**, as you asked, since Return in checklists behaved on your phone. If it ever adds blank lines with an external keyboard, the switch is in ☰ → Settings (that case is #98).
- **#88, Windows re-test:** done 2026-12-15, everything passed (the Windows pass section above).
- **TestFlight builds expire after 90 days.** The current one, `0.3.0.7`, was uploaded on Dec 12, 2026, so it runs out around Mar 12, 2027 (TestFlight shows the exact date); a new build resets the clock.

## What's next (your pick)
- **M3 sync (#21):** notes sync between the phone and desktop through your private `paperhurts/dm-notes` repo. This is the step that lets you retire Google Keep. It needs that repo to exist and a fine-grained token for it.
- **M5 photos (#75):** the camera and photo buttons that were moved out of M2.
- **#92:** tapping a `[[link]]` on the phone to open the note, and backlinks.

---

# Command palette keys (#106): done, merged 2026-12-11

Merged to `main` as PR #108. Nothing left for you to do.

- **What was wrong:** in the command palette (Cmd+K) the Down and Up arrows moved two rows at a time, so "New note" needed the mouse. Once that was fixed, the highlight walked off the bottom of the list and the list did not scroll. Both were in the app before #97.
- **Why:** the palette listened for keys in two places, so every press counted twice. That also made Enter run a command twice and made Esc inside "Open file…" close the whole palette. And nothing scrolled the list to follow the highlight.
- **Now:** one row per press, the list scrolls with the highlight, and typing a filter takes the list back to the top. You checked all of it in the real app on 2026-12-10.

---

# Ctrl+D / Ctrl+K on the Mac no longer change the note (#97): done, merged 2026-12-11

Merged to `main` as PR #107. Nothing left for you to do.

- **What was wrong:** on a Mac, with the cursor in a note, Ctrl+D deleted the character after the cursor and then opened the daily note, and Ctrl+K deleted the rest of the line and then opened the command palette. Auto-save wrote the note with the text missing. Cmd+D and Cmd+K were fine, and so were Windows and Linux.
- **Now:** Ctrl+D, Ctrl+K, Ctrl+Shift+F and Ctrl+Shift+E in the editor only run the app's shortcut. Settings → Keyboard Shortcuts shows ⌘ on a Mac, and the README says which keys work on which computer. You checked it in the real app on 2026-12-10.
- **Not checked by anyone:** Windows and Linux. They run the same code as before for these keys.

**Found on the way, filed, not fixed:**
- **#100** Ctrl+I / Cmd+I does not make text italic. It selects the whole line instead.
- **#101** Cmd+D (Ctrl+D on Windows) leaves most of the daily note selected when it opens, so the next key you type replaces that text. Cmd+Shift+G also opens the editor's find box behind the graph.
- **#102** The command palette and the tooltips still say "Ctrl" on a Mac, and two hints are wrong.
- **#103** The "100%" zoom badge flashes when you change any setting.
- **#104** Search ignores its 20-result limit.

---

# Undo after switching tabs (#91): done, merged as PR #99

Merged to `main` as PR #99. Nothing left for you to do.

- **What was wrong:** in the desktop app (v0.3.0 and earlier), open one note, open a second note, press Cmd+Z in the second one. The second note turned into a copy of the first, and a second later auto-save wrote that into the second note's file.
- **Now:** each open note has its own editor, so Undo only undoes what you typed in the note you are looking at. You ran the handoff checks on 2026-12-10 and they passed.
- **Two things behave differently, on purpose:**
  - A tab's undo history starts fresh each time you switch to it. Type in A, go to B, come back to A: Cmd+Z in A does nothing. Keeping the history across tab switches is #95.
  - Transcript lines, and changes another program makes to an open note, can no longer be undone from doc-md. Undoing them used to save the older text over the file. What you typed before they arrived can still be undone.
- **Not checked by anyone:** Windows and Linux. The change is in the editor code every platform shares.

---

# The daily note uses your local date (#96): done, merged 2026-12-10

Merged to `main` as PR #105. Nothing left for you to do.

- **What was wrong:** doc-md took "today" from UTC time. From 7 pm Eastern until midnight, Cmd+D opened, and created, **tomorrow's** daily note. A screenshot taken with no note open went there too, and `{{date}}` in a template was a day ahead.
- **What changed:** "today" is the date on your computer's clock, for the daily note, for screenshots that go to it, and for the template variables. `{{datetime}}` shows local time now. It used to show UTC time.
- **Your older notes:** nothing is renamed or moved. A daily note you made on an evening before this fix is still in the file dated one day later.
- **What you tested:** the automated check (17 tests that set the clock themselves) and the browser check, in the morning. In the morning the old and the new code open the same note, so the first evening you press Cmd+D after 7 pm in a build that has this fix is the live confirmation: it opens today's note.
- **Not checked by hand:** the desktop app and the phone. The change is date arithmetic in one file that every platform shares.

---

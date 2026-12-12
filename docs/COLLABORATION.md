# Team Sharing Design (Future)

How notes, kanban boards, and stickies are designed today so that team sharing
can be added without a rewrite.

**Where this stands (2026-12-12):** the file-sync layer exists. A vault syncs
between one person's devices through a private GitHub repository (#21;
set-up in the README → "Sync between devices", design in `docs/MOBILE.md` →
"Sync engine"). Sharing a vault between *people* would use the same
mechanism, each with their own token for the shared repository; what is
still missing for that is listed at the end.

## Principle: files are the only source of truth

Every feature added in the July 2026 wave stores its data as plain files in the
vault or as per-device UI state — never in a private database:

| Feature | Where its data lives | Shareable? |
|---|---|---|
| Notes / preview-edit | Markdown files in the vault | Yes — sync the files |
| Pasted images | `attachments/*.png` binary files in the vault | Yes — sync the files |
| Kanban boards | Markdown files (`kanban: true` frontmatter) | Yes — sync the files |
| Sticky notes | Which notes are stickied + window geometry (localStorage) | No — deliberately per-device UI state |
| View mode / settings | localStorage | No — per-device preference |

Because everything shareable is a file, the sharing mechanism reduces to file
sync. That is what #21 built: the app talks to a GitHub repository through the
REST API (no git binary, so it works on a phone), and every feature above
syncs with zero changes to the features themselves.

## Kanban and merge behavior

Boards are markdown by design:

- `## headings` are columns, `- [ ]` / `- [x]` items are cards — one line per
  card, so concurrent edits to different cards merge cleanly line-by-line in Git.
- All non-card content (frontmatter, prose between sections) is preserved
  verbatim by the parser (`src/lib/services/kanban.ts` round-trips losslessly),
  so hand edits and board edits can be mixed freely.
- Sync merges notes line by line, and settles a block of neighbouring lines
  line by line when nobody added or removed one, so two people ticking or
  moving different cards merge. Two different edits to the same card keep both
  versions of the board as two files (`Board (conflict from <device> …).md`),
  resolvable in any editor. There are never conflict markers inside a note.
- Card identity is positional (no embedded IDs). If team usage later needs
  stable identity (comments, assignments), add an optional `^id` suffix per
  card line — the parser's raw-line preservation means old clients won't break.

## Attachments

Pasted images use timestamp-with-milliseconds filenames
(`pasted-YYYYMMDD-HHmmss-mmm.png`), making collisions between two users
effectively impossible without coordination.

## What team sharing still needs

1. ~~Sync transport~~ — **built (#21)**: GitHub REST API, automatic, with a
   token per device kept in the OS keychain.
2. Conflict UI — today both versions are kept as two notes, with a notice and a
   list in Settings → Sync. A side-by-side "this one / the other / both" screen
   is #113.
3. Identity — sync commits say which *device* pushed ("Sync from iPhone"), and
   GitHub records whose token it was. Attributing a card move to a person
   inside the app would read that history; nothing does yet.
4. Sign-in — a pasted fine-grained token is fine for one person's devices; a
   team would want GitHub's device flow (#114).
5. Realtime presence — out of scope; file sync is eventual consistency.

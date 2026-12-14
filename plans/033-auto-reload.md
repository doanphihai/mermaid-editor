# Plan 033 — Auto-reload the open file when it changes on disk

## Goal

When the user edits the open `.mermaid` file outside the app (another editor,
git checkout, generator script), the app picks the change up without a manual
reopen: a clean buffer reloads silently, a dirty buffer asks.

## Design

- **Polling, not a watcher.** While `Editor` is mounted, a 1 s interval
  (`RELOAD_POLL_MS`) re-reads the file via the existing `readDiagram` invoke.
  One string invoke per second is negligible and needs no new Rust dependency
  (the `notify` crate would add a watcher thread + event plumbing for no
  measurable gain at this scale).
- **Comparison is LF-normalised.** The CodeMirror buffer is LF; the disk file
  may be CRLF. The poll compares `raw.replace(/\r\n?/g, "\n")` against the
  last disk snapshot, so the app's own autosaves (which write the same bytes
  back) never trigger a reload.
- **Snapshot seeded on mount.** The mount load stores `{raw, lf}` in
  `lastDiskRef`, closing the race between the mount read and the first tick.
- **Clean buffer → silent reload.** `eolRef` re-detected from the new raw
  bytes, `setSource(lf)`, status reset. No banner, no dirty dot.
- **Dirty buffer → banner.** A `.disk-banner` under the toolbar offers
  **Reload** (discard edits, load disk content, clear dirty) and **Keep
  editing** (dismiss until the next disk change). The poll keeps its snapshot
  updated either way, so a further change re-arms the banner.
- **Save wins.** A successful save while the banner is up clears it and
  reseeds the snapshot with the written bytes (the user's content is now the
  disk truth).
- Read errors (file temporarily locked/deleted) are ignored; the next tick
  retries.

## Verify

- New Editor tests: silent reload when clean; banner + preserved edits when
  dirty; Reload discards; Keep editing dismisses; unchanged disk is a no-op;
  own save does not banner.
- Full suite (136 + new), `tsc --noEmit`, `vite build` green. Commit locally;
  no push (per user instruction).
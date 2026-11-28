# Room UX Audit Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement task-by-task. Steps use checkbox (`- [ ]`) syntax. Caveman-ultra comms (AGENTS.md).

**Goal:** Fix the /ux audit findings on the Room page (player + remote): make live state legible (connection, loading, action feedback), make transport reachable on a pointerless stage, make destructive actions reversible, and surface the join code in the empty stage.

**Architecture:** `src/pages/Room.tsx` is the single orchestrator. It renders two views off `role`: the **player** (stage screen) and the **remote** (phone). Shared state comes from `useRoom` (Supabase Realtime presence + broadcast). Pure logic goes in small `src/lib/*.ts` modules tested with Vitest; presentational changes are verified by build + human checkpoint. This is **frontend-only**: NO edge-function changes, NO Supabase MCP deploys, NO OPS HANDOFF. It ships by commit -> push -> Vercel. Anything needing two devices is a human CHECKPOINT.

**Tech Stack:** Vite + React 18 + TS, Tailwind + shadcn/ui, Supabase Realtime, Vitest, Bun. Run the real typecheck with `bunx tsc -p tsconfig.app.json --noEmit` (root tsconfig is a no-op). Pre-existing `ThemeContext.tsx` / generated-type errors are acceptable; introduce no NEW errors.

**Audit findings covered (severity):**
- P1 (Sev 3) Transport unreachable on no-mouse stage: only play/pause is always visible.
- P2 (Sev 3) Realtime disconnect nearly invisible; status is color-only and hidden on mobile.
- P3 (Sev 3) Removing a song is irreversible (no undo), can yank the now-playing song.
- P4 (Sev 3) Empty stage hides the join code; CTA is the wrong one for a TV.
- P5 (Sev 2) No video/lyrics loading state.
- P6 (Sev 2) Resync gives no feedback.
- P7 (Sev 2) Add-song entry is hover-hidden at md.
- P8 (Sev 2) No keyboard shortcuts (space/arrows).
- P9 (Sev 2) Sing mode has no visible "back to video".
- P10 (Sev 2) Remote: "Play audio here" unexplained; no "sent to stage" feedback.

---

## File Structure

- `src/lib/connectionStatus.ts` (create) — pure: map `isConnected` -> `{ label, tone }`.
- `src/lib/connectionStatus.test.ts` (create).
- `src/lib/playerHotkeys.ts` (create) — pure: map a keyboard event -> a transport action name.
- `src/lib/playerHotkeys.test.ts` (create).
- `src/pages/Room.tsx` (modify) — peek transport, status banner, undo toast, empty-state code, loading states, resync toast, md add-song button, hotkeys, sing back button, remote CTA subtext.
- `src/components/PlayerControls.tsx` (read only; do not change unless a task says so).

No new realtime events. No edge changes.

---

## Phase 1: Legible connection status (P2)

A tiny pure helper plus a visible banner + always-on label. Color is never the only signal.

### Task 1.1: Pure `connectionStatus` + test

**Files:** Create `src/lib/connectionStatus.ts`, `src/lib/connectionStatus.test.ts`.

- [ ] **Step 1: Failing test** `src/lib/connectionStatus.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { connectionStatus } from './connectionStatus';

describe('connectionStatus', () => {
  it('reports a live state when connected', () => {
    expect(connectionStatus(true)).toEqual({ label: 'Live', tone: 'ok' });
  });
  it('reports a reconnecting state when disconnected', () => {
    expect(connectionStatus(false)).toEqual({ label: 'Reconnecting', tone: 'bad' });
  });
});
```

- [ ] **Step 2: Run, expect fail.** `bunx vitest run src/lib/connectionStatus.test.ts`
- [ ] **Step 3: Implement** `src/lib/connectionStatus.ts`:

```ts
export type ConnectionTone = 'ok' | 'bad';

// Pair status with a WORD, never color alone (WCAG 1.4.1). Used by the player
// header chip and the reconnecting banner.
export function connectionStatus(isConnected: boolean): { label: string; tone: ConnectionTone } {
  return isConnected ? { label: 'Live', tone: 'ok' } : { label: 'Reconnecting', tone: 'bad' };
}
```

- [ ] **Step 4: Run, expect pass.** `bunx vitest run src/lib/connectionStatus.test.ts`
- [ ] **Step 5: Commit.**

```bash
git add src/lib/connectionStatus.ts src/lib/connectionStatus.test.ts
git commit -m "feat(ux): pure connectionStatus helper (label + tone)"
```

### Task 1.2: Always-on status chip + reconnecting banner

**Files:** Modify `src/pages/Room.tsx`.

- [ ] **Step 1: Import** the helper. Add to the imports near line 24:

```ts
import { connectionStatus } from '@/lib/connectionStatus';
```

- [ ] **Step 2: Derive status** once, after `const currentSong = ...` (around line 83):

```ts
const status = connectionStatus(isConnected);
```

- [ ] **Step 3: Player header — make the chip always visible with text.** In the player header, replace the `hidden sm:flex` status block (around lines 555-558) with an always-visible chip that pairs dot + word:

```tsx
<span className="flex items-center gap-1.5 text-xs text-muted-foreground">
  <span
    className={cn('h-1.5 w-1.5 rounded-full', status.tone === 'ok' ? 'bg-[hsl(var(--success))]' : 'bg-destructive')}
    aria-hidden="true"
  />
  <span className="hidden sm:inline">{status.label}</span>
  <span className="sm:hidden">{users.length}</span>
</span>
```

- [ ] **Step 4: Reconnecting banner.** Immediately after `<StageBackground />` in the **player** return (around line 549, before `<FloatingReactions />`), add:

```tsx
{!isConnected && (
  <div
    role="status"
    className="fixed inset-x-0 top-16 z-50 flex items-center justify-center gap-2 bg-destructive/90 py-1.5 text-xs font-medium text-destructive-foreground"
  >
    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" aria-hidden="true" />
    Reconnecting to the room…
  </div>
)}
```

- [ ] **Step 5: Remote header banner.** In the **remote** return, after `<StageBackground />` (around line 406), add the same banner block (copy the Step 4 block verbatim).

- [ ] **Step 6: Build + typecheck.**

Run: `bun run build && bunx tsc -p tsconfig.app.json --noEmit 2>&1 | grep "Room.tsx" || echo clean`
Expected: `clean`, build passes.

- [ ] **Step 7: Commit.**

```bash
git add src/pages/Room.tsx
git commit -m "fix(ux): always-on connection chip + reconnecting banner (player + remote)"
```

### 🛑 CHECKPOINT 1 (human, two devices/tabs)
Open a room on two tabs. Kill network on one (DevTools offline) and confirm a "Reconnecting…" banner appears within ~2s and clears on reconnect. Confirm the status word shows at desktop and the count shows on mobile.

---

## Phase 2: Reachable transport on a pointerless stage (P1)

The always-visible peek currently exposes only play/pause. Add prev + next so a TV with no mouse can run the show.

**Files:** Modify `src/pages/Room.tsx`.

- [ ] **Step 1: Import icons.** Add `SkipBack`, `SkipForward` to the lucide import (line 20):

```ts
import { Captions, ChevronUp, Ellipsis, ListMusic, LogOut, Maximize2, Mic2, Minimize2, Monitor, PanelRight, Pause, Play, Plus, Settings, SkipBack, SkipForward, Smartphone, Subtitles } from 'lucide-react';
```

- [ ] **Step 2: Add prev/next to the peek.** In the peek inner row (around lines 681-691), replace the single play/pause Button with prev + play/pause + next:

```tsx
<Button
  variant="ghost"
  size="icon"
  className="h-9 w-9 shrink-0 rounded-full"
  onClick={handlePrevious}
  disabled={playbackState.currentSongIndex <= 0}
  aria-label="Previous song"
>
  <SkipBack className="h-4 w-4" />
</Button>
<Button
  variant="ghost"
  size="icon"
  className="h-9 w-9 shrink-0 rounded-full"
  onClick={handlePlayPause}
  disabled={!currentSong}
  aria-label={effectiveIsPlaying ? 'Pause' : 'Play'}
>
  {effectiveIsPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
</Button>
<Button
  variant="ghost"
  size="icon"
  className="h-9 w-9 shrink-0 rounded-full"
  onClick={handleNext}
  disabled={playbackState.currentSongIndex >= queue.length - 1}
  aria-label="Next song"
>
  <SkipForward className="h-4 w-4" />
</Button>
```

- [ ] **Step 3: Build.** `bun run build` passes.
- [ ] **Step 4: Commit.**

```bash
git add src/pages/Room.tsx
git commit -m "fix(ux): prev/next in the always-visible control peek (pointerless stage)"
```

### 🛑 CHECKPOINT 2 (human)
On a desktop player with the mouse parked away from the bottom, confirm prev/play/next are visible and work without hovering or a phone.

---

## Phase 3: Undo on remove (P3)

Removing a song (especially the now-playing one) must be reversible. Snapshot before mutating; offer Undo in the toast.

**Files:** Modify `src/pages/Room.tsx`.

- [ ] **Step 1: Rewrite `removeSong`** (lines 84-89) to snapshot and offer undo. The toast action restores both queue and playback:

```tsx
const removeSong = useCallback((songId: string) => {
  const next = removeSongFromQueue(queue, playbackState.currentSongIndex, songId);
  if (!next) return;
  const removed = queue.find((s) => s.id === songId);
  const prevQueue = queue;
  const prevPlayback = playbackState;
  updateQueue(next.queue);
  updatePlayback(next.playback);
  toast({
    title: 'Removed from queue',
    description: removed?.title ?? 'Song removed',
    action: (
      <ToastAction
        altText="Undo remove"
        onClick={() => {
          updateQueue(prevQueue);
          updatePlayback(prevPlayback);
        }}
      >
        Undo
      </ToastAction>
    ),
  });
}, [queue, playbackState, updatePlayback, updateQueue]);
```

- [ ] **Step 2: Import `ToastAction`.** Add near the other ui imports (around line 32):

```ts
import { ToastAction } from '@/components/ui/toast';
```

- [ ] **Step 3: Verify `removeSongFromQueue` import** already exists (line 24). It does. No change.

- [ ] **Step 4: Build + typecheck.**

Run: `bun run build && bunx tsc -p tsconfig.app.json --noEmit 2>&1 | grep "Room.tsx" || echo clean`
Expected: `clean`.

- [ ] **Step 5: Commit.**

```bash
git add src/pages/Room.tsx
git commit -m "fix(ux): undo toast on song removal (reversible, protects now-playing)"
```

### 🛑 CHECKPOINT 3 (human)
Remove a queued song and the now-playing song; confirm Undo restores the queue and the playback position both locally and on a second device.

---

## Phase 4: Empty stage surfaces the join code (P4)

First moment of a party is getting people in. Show the code big; demote the remote CTA.

**Files:** Modify `src/pages/Room.tsx`.

- [ ] **Step 1: Replace the empty-stage block** (lines 628-641) with a join-first layout:

```tsx
{!currentSong && (
  <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-5 bg-black px-6 text-center">
    <div>
      <p className="text-sm uppercase tracking-wide text-muted-foreground">Room code</p>
      <p className="mt-1 font-mono text-5xl font-bold tracking-[0.3em] text-foreground">{code}</p>
      <p className="mt-3 text-sm text-muted-foreground">
        Friends join at this site and enter the code, then add songs from their phone.
      </p>
    </div>
    <p className="text-xs text-muted-foreground">
      {isWideDesktop ? 'Or search for a song in the panel to start.' : 'Or tap the panel button to add a song.'}
    </p>
    <Button variant="ghost" size="sm" className="rounded-full text-muted-foreground" onClick={() => setRole('remote')}>
      <Smartphone className="h-4 w-4" />
      Use this phone as a remote
    </Button>
  </div>
)}
```

- [ ] **Step 2: Build.** `bun run build` passes.
- [ ] **Step 3: Commit.**

```bash
git add src/pages/Room.tsx
git commit -m "fix(ux): empty stage leads with the join code, remote CTA demoted"
```

---

## Phase 5: Loading states (P5)

Silence reads as broken. Show the stage is working while the video buffers and while lyrics resolve.

**Files:** Modify `src/pages/Room.tsx`.

- [ ] **Step 1: Import a spinner icon.** Add `Loader2` to the lucide import (line 20).

- [ ] **Step 2: Buffering overlay.** Inside the stage, right after the `youtube-player-wrapper` div (around line 599), add an overlay shown when a song exists but the player is not ready:

```tsx
{currentSong && !isReady && (
  <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black">
    <Loader2 className="h-8 w-8 animate-spin text-muted-foreground motion-reduce:animate-none" />
  </div>
)}
```

- [ ] **Step 3: Lyrics-loading hint.** In the stage-lyrics overlay condition (around line 614), add a "Finding lyrics…" line when a song is playing, lyrics are loading, and there is no line yet. Insert before that block:

```tsx
{stageMode === 'video' && showStageLyrics && currentSong && lyricsLoading && !fullscreenLyric && (
  <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center bg-black/50 px-4 pb-6 pt-5">
    <span className="text-sm text-white/70">Finding lyrics…</span>
  </div>
)}
```

- [ ] **Step 4: Build.** `bun run build` passes.
- [ ] **Step 5: Commit.**

```bash
git add src/pages/Room.tsx
git commit -m "fix(ux): stage buffering spinner + 'Finding lyrics' hint"
```

---

## Phase 6: Resync feedback (P6)

The sync button must confirm it did something.

**Files:** Modify `src/pages/Room.tsx`.

- [ ] **Step 1: Wrap `requestSync` with a toast.** Add a handler after `handleVolumeChange` (around line 319):

```tsx
const handleResync = useCallback(() => {
  requestSync();
  toast({ title: 'Syncing to the room…', description: 'Catching up to the current position.' });
}, [requestSync]);
```

- [ ] **Step 2: Use it.** Replace `onSync={requestSync}` with `onSync={handleResync}` in BOTH `PlayerControls` usages (the remote one around line 473 and the player ribbon one around line 745).

- [ ] **Step 3: Build + typecheck.** `bun run build && bunx tsc -p tsconfig.app.json --noEmit 2>&1 | grep "Room.tsx" || echo clean` -> `clean`.
- [ ] **Step 4: Commit.**

```bash
git add src/pages/Room.tsx
git commit -m "fix(ux): toast feedback when Resync is pressed"
```

---

## Phase 7: Persistent add-song affordance at md (P7)

Between the mobile sheet and the lg sidebar, md tablets can only reach search via the hover-hidden ribbon. Add a visible button.

**Files:** Modify `src/pages/Room.tsx`.

- [ ] **Step 1: Add a floating "Add song" button** visible only in the md..lg gap (tablet, sidebar hidden, ribbon hover-only). Place it just before the control-peek `<div>` (around line 661):

```tsx
<Button
  variant="secondary"
  className="fixed right-4 top-20 z-30 hidden rounded-full shadow-lg md:inline-flex lg:hidden"
  onClick={() => setUtilitySheetOpen(true)}
>
  <Plus className="h-4 w-4" />
  Add song
</Button>
```

- [ ] **Step 2: Build.** `bun run build` passes.
- [ ] **Step 3: Commit.**

```bash
git add src/pages/Room.tsx
git commit -m "fix(ux): persistent Add song button on md tablets"
```

---

## Phase 8: Keyboard shortcuts (P8)

Space = play/pause, ArrowLeft/Right = seek 5s, Shift+Arrow = prev/next. Pure mapping + a window listener.

### Task 8.1: Pure `playerHotkeys` + test

**Files:** Create `src/lib/playerHotkeys.ts`, `src/lib/playerHotkeys.test.ts`.

- [ ] **Step 1: Failing test** `src/lib/playerHotkeys.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { hotkeyAction } from './playerHotkeys';

const ev = (key: string, shiftKey = false, tag = 'BODY') =>
  ({ key, shiftKey, target: { tagName: tag, isContentEditable: false } } as unknown as KeyboardEvent);

describe('hotkeyAction', () => {
  it('maps space to playpause', () => {
    expect(hotkeyAction(ev(' '))).toBe('playpause');
  });
  it('maps arrows to seek and shift+arrows to track change', () => {
    expect(hotkeyAction(ev('ArrowLeft'))).toBe('seekback');
    expect(hotkeyAction(ev('ArrowRight'))).toBe('seekfwd');
    expect(hotkeyAction(ev('ArrowRight', true))).toBe('next');
    expect(hotkeyAction(ev('ArrowLeft', true))).toBe('prev');
  });
  it('ignores keys typed into inputs or unmapped keys', () => {
    expect(hotkeyAction(ev(' ', false, 'INPUT'))).toBeNull();
    expect(hotkeyAction(ev('a'))).toBeNull();
  });
});
```

- [ ] **Step 2: Run, expect fail.** `bunx vitest run src/lib/playerHotkeys.test.ts`
- [ ] **Step 3: Implement** `src/lib/playerHotkeys.ts`:

```ts
export type HotkeyAction = 'playpause' | 'seekback' | 'seekfwd' | 'prev' | 'next';

// Translate a keyboard event into a transport action, ignoring keystrokes that
// belong to text entry so typing in search never hijacks playback.
export function hotkeyAction(e: KeyboardEvent): HotkeyAction | null {
  const target = e.target as (HTMLElement & { isContentEditable?: boolean }) | null;
  const tag = target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return null;
  if (e.key === ' ' || e.key === 'Spacebar') return 'playpause';
  if (e.key === 'ArrowLeft') return e.shiftKey ? 'prev' : 'seekback';
  if (e.key === 'ArrowRight') return e.shiftKey ? 'next' : 'seekfwd';
  return null;
}
```

- [ ] **Step 4: Run, expect pass.** `bunx vitest run src/lib/playerHotkeys.test.ts`
- [ ] **Step 5: Commit.**

```bash
git add src/lib/playerHotkeys.ts src/lib/playerHotkeys.test.ts
git commit -m "feat(ux): pure playerHotkeys mapping"
```

### Task 8.2: Wire hotkeys in the player view

**Files:** Modify `src/pages/Room.tsx`.

- [ ] **Step 1: Import.** Add near line 24: `import { hotkeyAction } from '@/lib/playerHotkeys';`

- [ ] **Step 2: Add a listener effect** (only when not remote). Place after the drift-correction effect (around line 181):

```tsx
useEffect(() => {
  if (role === 'remote') return;
  const onKey = (e: KeyboardEvent) => {
    const action = hotkeyAction(e);
    if (!action) return;
    e.preventDefault();
    if (action === 'playpause') handlePlayPause();
    else if (action === 'seekback') handleSeek(Math.max(0, effectiveTime - 5));
    else if (action === 'seekfwd') handleSeek(effectiveTime + 5);
    else if (action === 'prev') handlePrevious();
    else if (action === 'next') handleNext();
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}, [role, handlePlayPause, handleSeek, effectiveTime, handlePrevious, handleNext]);
```

Note: `handlePlayPause`, `handleSeek`, `handlePrevious`, `handleNext` are defined below this point in the file as plain functions; move this effect to AFTER their definitions (place it just before `if (!user || !code) return null;`, around line 337) so they are in scope.

- [ ] **Step 3: Build + typecheck.** `bun run build && bunx tsc -p tsconfig.app.json --noEmit 2>&1 | grep "Room.tsx" || echo clean` -> `clean`.
- [ ] **Step 4: Commit.**

```bash
git add src/pages/Room.tsx
git commit -m "fix(ux): keyboard shortcuts (space play/pause, arrows seek, shift+arrows skip)"
```

---

## Phase 9: Sing mode "back to video" (P9)

Sing mode hides the video with no visible exit. Add a corner button.

**Files:** Modify `src/pages/Room.tsx`.

- [ ] **Step 1: Add a back button** inside the sing-mode overlay (around lines 622-626). Replace that block with:

```tsx
{stageMode === 'sing' && currentSong && (
  <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/75">
    <Button
      variant="ghost"
      size="sm"
      className="absolute right-3 top-3 z-30 rounded-full bg-white/10 text-white hover:bg-white/20"
      onClick={() => setStageMode('video')}
    >
      <Minimize2 className="h-4 w-4" />
      Back to video
    </Button>
    <SingLyrics lyrics={lyricsSynced ? lyrics : []} currentLineIndex={currentLineIndex} currentTime={effectiveTime} />
  </div>
)}
```

- [ ] **Step 2: Build.** `bun run build` passes.
- [ ] **Step 3: Commit.**

```bash
git add src/pages/Room.tsx
git commit -m "fix(ux): visible 'Back to video' inside sing mode"
```

---

## Phase 10: Remote clarity (P10)

Explain the heavy "Play audio here" switch; confirm transport actions reach the stage.

**Files:** Modify `src/pages/Room.tsx`.

- [ ] **Step 1: Subtext on "Play audio here".** In the remote kebab menu (around lines 422-425), make the item two-line:

```tsx
<DropdownMenuItem onSelect={() => setRole('player')} className="flex-col items-start rounded-lg">
  <span className="flex items-center"><Monitor className="mr-2 h-4 w-4" />Play audio here</span>
  <span className="ml-6 text-xs text-muted-foreground">Switch this phone to play the video and sound.</span>
</DropdownMenuItem>
```

- [ ] **Step 2: "Sent to stage" feedback.** The remote already drives the stage via `handlePlayPause`/`handleNext`/etc. Add a lightweight confirmation: in the remote view, change the static hint (line 447) to reflect live state:

```tsx
<p className="mt-1 text-[11px] text-muted-foreground">
  {effectiveIsPlaying ? 'Playing on the stage screen' : 'Paused on the stage screen'}
</p>
```

- [ ] **Step 3: Build + typecheck.** `bun run build && bunx tsc -p tsconfig.app.json --noEmit 2>&1 | grep "Room.tsx" || echo clean` -> `clean`.
- [ ] **Step 4: Commit.**

```bash
git add src/pages/Room.tsx
git commit -m "fix(ux): explain 'Play audio here' + live stage state on remote"
```

### 🛑 CHECKPOINT 10 (human, two devices)
On a phone remote + a stage: confirm play/pause/next on the phone moves the stage and the phone's "Playing/Paused on the stage screen" line tracks it. Confirm the kebab subtext reads clearly.

---

## Final verification

- [ ] `bunx vitest run` — all green (new: connectionStatus, playerHotkeys).
- [ ] `bun run build` — passes.
- [ ] `bunx tsc -p tsconfig.app.json --noEmit 2>&1 | grep -E "Room.tsx|connectionStatus|playerHotkeys" || echo clean` — `clean`.
- [ ] `bun run lint` on touched files — no new errors.
- [ ] Push `main` -> Vercel auto-deploys (frontend only; no edge deploy needed).

## Notes for the implementer
- Frontend-only. Do NOT touch `supabase/functions/**`, do NOT call Supabase MCP, there is no OPS HANDOFF in this plan.
- Visual polish (exact peek spacing, banner styling, button sizing) can hand to `/impeccable` after; this plan is about flow and feedback, not pixels.
- Keep pure logic in the tested `.ts` modules; Room.tsx stays presentational.
- Caveman-ultra in status updates. Stop at each 🛑 human CHECKPOINT.

## Self-review
- P1 transport reachable -> Phase 2. ✓
- P2 connection legible -> Phase 1. ✓
- P3 undo remove -> Phase 3. ✓
- P4 empty-stage code -> Phase 4. ✓
- P5 loading states -> Phase 5. ✓
- P6 resync feedback -> Phase 6. ✓
- P7 md add-song -> Phase 7. ✓
- P8 hotkeys -> Phase 8. ✓
- P9 sing back -> Phase 9. ✓
- P10 remote clarity -> Phase 10. ✓
- All frontend; no edge deploys; two-device behaviors are human CHECKPOINTs. ✓

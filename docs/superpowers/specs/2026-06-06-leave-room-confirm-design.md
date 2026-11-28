# Leave-Room Confirmation — Design

**Date:** 2026-06-06
**Status:** Approved design, pre-implementation
**Batch:** 2 of 4 (remote/UX backlog). Covers #4 (confirm before leaving a room, esp. accidental mobile back-swipe).

## Context

On mobile, an edge back-swipe = browser "back" = instant exit from the room route (`/room/:code` → `/`), with no warning. Users lose their place mid-party by accident. `handleLeave` (Room.tsx:410) clears `sessionStorage.karaoke_user` and `navigate('/')`; it is wired to the "Leave room" menu item in both the player and remote layouts.

### Router constraint (confirmed)

The app uses `<BrowserRouter>` (App.tsx), **not** a data router (`createBrowserRouter`/`RouterProvider`). React Router's `useBlocker`/`unstable_usePrompt` only work with a data router. Migrating routers is out of scope. Therefore we guard navigation with the **raw History API** plus `beforeunload`.

## Approach

A small hook, `useNavigationGuard`, mounted by `Room`. While active it:

1. **Seeds a trap entry** — `history.pushState` a sentinel state on mount so there is an extra entry to "go back" into.
2. **Catches `popstate`** (browser/OS back, edge-swipe) — re-pushes the sentinel (so the user stays on the room route) and invokes a callback that opens a confirm dialog. Nothing navigates yet.
3. **Catches `beforeunload`** (desktop tab close / reload) — sets `returnValue` so the browser shows its native "Leave site?" prompt. (Mobile browsers largely ignore `beforeunload`; the history trap is the real mobile guard.)

`Room` renders a shadcn **AlertDialog** ("Leave room? Your queue stays for the others.") with Cancel / Leave. **Leave** calls the existing `handleLeave`; **Cancel** just closes the dialog (the sentinel re-push already kept us in the room).

The in-app "Leave room" menu items call `handleLeave` directly — an **intentional** leave that bypasses the guard (no dialog needed; the user already chose to leave from inside the app).

Applies to **all roles** (player and remote) — both are "in the room."

## Components

### `src/components/ui/alert-dialog.tsx` (new)
Standard shadcn/Radix AlertDialog wrapper over the already-installed `@radix-ui/react-alert-dialog`. Export `AlertDialog`, `AlertDialogTrigger`, `AlertDialogContent`, `AlertDialogHeader`, `AlertDialogFooter`, `AlertDialogTitle`, `AlertDialogDescription`, `AlertDialogAction`, `AlertDialogCancel`. Match the styling conventions of `dialog.tsx` (same overlay/content/animation classes).

### `src/hooks/useNavigationGuard.ts` (new)
```ts
export function useNavigationGuard(active: boolean, onAttemptLeave: () => void): void
```
- On mount (when `active`): `history.pushState({ __roomGuard: true }, '')`.
- `popstate` listener: `history.pushState({ __roomGuard: true }, '')` again, then `onAttemptLeave()`.
- `beforeunload` listener: `e.preventDefault(); e.returnValue = ''`.
- Cleanup removes both listeners.
- `onAttemptLeave` kept in a ref so the listeners stay stable; effect re-runs only on `active`.

### `src/pages/Room.tsx`
- `const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false)`.
- `useNavigationGuard(!!user && !!code, () => setLeaveConfirmOpen(true))`.
- Render the AlertDialog near the existing dialogs/sheets. Cancel → `setLeaveConfirmOpen(false)`. Leave → `handleLeave()`.
- Leave both existing menu "Leave room" items calling `handleLeave` directly (unchanged — intentional leave).

## Edge cases & decisions

- **Cancel keeps you put:** the sentinel was re-pushed in the `popstate` handler, so cancelling needs no navigation — you're already on the room route.
- **Intentional leave bypasses dialog:** menu "Leave room" → `handleLeave` directly. (Optional nicety: route those through the same confirm — NOT in scope; menu leave is already deliberate.)
- **Sentinel pile-up:** repeated back-attempts push extra sentinels. Harmless; cleared when the room unmounts / user actually leaves.
- **Desktop close/reload:** `beforeunload` shows the browser's generic prompt (text not customizable by modern browsers). Acceptable.
- **iOS Safari:** `beforeunload` unreliable there, but the history trap covers back-swipe, which is the actual complaint.
- **Reduced motion:** AlertDialog uses existing Tailwind animation classes that already honor `prefers-reduced-motion`.

## Testing / verification

No test runner for UI. A unit test for `useNavigationGuard` is feasible with jsdom + mocked `history`/listeners if a vitest setup exists (the repo reports 77 tests, so vitest is present) — add one asserting: mount pushes a sentinel, a dispatched `popstate` calls `onAttemptLeave` and re-pushes, and unmount removes listeners.

Manual:
- Mobile (or devtools touch): enter a room → trigger back/edge-swipe → confirm dialog appears, you stay in the room. Cancel → still in room. Back again → Leave → returns to landing, `sessionStorage.karaoke_user` cleared.
- Desktop: reload/close tab → native "Leave site?" prompt.
- Menu "Leave room" → leaves immediately, no extra dialog.

## Out of scope

Batches 1 (command layer — shipped), 3 (playlists), and the remote-UX pack (#5/#6/#7). #1/#8 parked. #11 dropped.

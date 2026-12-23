# KodHard design

A karaoke room on a warm near-black stage. Read this before adding UI.

## What makes it KodHard

1. **The sticker hand** (`Mascot`, `HandCount`): the owner's thumb-and-fist sketch with a singing face, yellow,
   ink outline, white edge. It counts the singer in: thumb is 1, open hand is 5.
2. **Press and spring**: a control goes down hard under the finger and springs back up.
3. **Outlined lyrics** (`.kl`, `.kl-next`): thick outlines, readable on any video, like a karaoke video.
4. **Warm near-black with rose**. No gradients, glows or glass. One font: Anuphan (Thai and Latin).

## Tokens

Components and pages use these names; `src/lib/designTokens.test.ts` fails on raw values.

| Token | Use for |
|---|---|
| `bg-background` | the page |
| `bg-surface` | anything on the page: panels, inputs, sheets, popovers |
| `bg-surface-raised` | a row under the pointer, a chosen tab |
| `border-line` / `border-line-strong` | hairlines / an edge that must show over a picture |
| `bg-wash` / `bg-wash-strong` | a control that is on or under the pointer / pressed harder |
| `bg-action`, `hover:bg-action-hover` | the fill behind white text on the main action |
| `text-primary` | rose accent: icons, links, the sung word |
| `text-muted-foreground` | secondary text |
| `text-success`, `text-warning`, `destructive` | state, never decoration |
| `bg-stage`, `bg-stage-scrim`, `text-stage-text`/`dim`/`faint` | anything drawn over or around the video |
| `sticker-ink`/`edge`/`fill` | the mascot and the count. Nothing else |

## Shape and type

- `rounded-control` (12px): buttons, inputs, rows. `rounded-card` (16px): sheets, popovers, panels, notices.
  `rounded-media` (10px): pictures, the stage, a choice inside a group. `rounded-full`: dots, avatars, pills of state.
- One shadow, `shadow-float`, only for things that float above the page.
- Page titles: `display-title font-semibold`. Body 16px. Small print `text-sm` or `text-xs`.
- Thai stacks marks above and below: keep `leading-normal` or looser, no tight tracking, never clip.
- Touch targets 44px. Keyboard focus shows `ring-ring`.

## Motion

Only these. Reduced motion is handled once, in `index.css`.

| What | Class or token | Timing |
|---|---|---|
| a control pressed | `kh-press` | down 90ms, back 420ms spring |
| something that wants notice (the count) | `kh-pop` | 420ms spring |
| the counting hand | `hand-line`, `hand-front` | 560ms, the finger folds down; keep the hand mounted between counts |
| something that arrives quietly (a notice) | `kh-rise` | 240ms |
| sheet, dialog, popover, menu | `kh-layer` (already in the primitives) | 240ms |
| the next lyric line | `animate-lyric-enter` | 260ms |

## Do

- Use the primitives in `components/ui` as they are; give them size and place, not a new look.
  `<Button variant="secondary" size="sm">{t.queue.next}</Button>`
- One mascot per screen: `<Mascot fingers={1} className="h-8 w-8" />`. Give it `title` only when it says something.
- On the stage, size with `cqw` inside `[container-type:inline-size]`, so it reads from a sofa.
  `<HandCount count={count} kind="line" />` (always mounted, so it can be announced)
- Every word comes from `lib/strings.ts`, English and Thai.

## Don't

- `className="rounded-xl border-white/10 bg-[hsl(var(--surface))]"` on an `Input`: it is already all three.
- A hover or entrance animation for decoration, or a looping mascot.
- The sticker yellow on a button or a heading.

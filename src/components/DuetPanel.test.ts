import { createElement, type ComponentProps, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { setLang } from '@/lib/i18n';
import { useDuet } from '@/hooks/useDuet';
import { DuetPanel } from './DuetPanel';

vi.mock('@/hooks/useDuet', () => ({ useDuet: vi.fn() }));

// Render the sheet inline in Node. Portal and keyboard focus need a browser.
vi.mock('@/components/ui/sheet', () => {
  const pass = ({ children }: { children: ReactNode }) => children;
  return { Sheet: pass, SheetTrigger: pass, SheetContent: pass, SheetHeader: pass, SheetTitle: pass, SheetDescription: pass };
});

type Props = ComponentProps<typeof DuetPanel>;
const render = (props: Partial<Props> = {}, state: Partial<ReturnType<typeof useDuet>> = {}) => {
  const start = vi.fn();
  const join = vi.fn();
  vi.mocked(useDuet).mockReturnValue({
    status: 'idle', error: null, muted: false, invite: '', volume: 1,
    rttMs: null, jitterMs: null, bufferMs: null, playbackBlocked: false,
    leave: vi.fn(), resume: vi.fn(), setVolume: vi.fn(), setMuted: vi.fn(), start, join, ...state,
  });
  const html = renderToStaticMarkup(createElement(DuetPanel, {
    roomCode: 'ABCD', listener: false, setListener: vi.fn(), delayMs: 0, setDelayMs: vi.fn(),
    skewMs: null, rttMs: null, isClock: false, onDuetActiveChange: vi.fn(), ...props,
  }));
  expect(start).not.toHaveBeenCalled();
  expect(join).not.toHaveBeenCalled();
  return html;
};

afterEach(() => setLang('en'));

it('requires explicit participation and explains microphone and IP exposure in both languages', () => {
  const html = render();
  expect(html).toContain('turns on your mic');
  expect(html).toContain('IP address');
  expect(html).toContain('Start duet');
  expect(html).not.toContain('Mute mic');
  setLang('th');
  expect(render()).toContain('ไมค์จะเปิด');
});

it('offers private delay only to following listeners, separate from playback skew', () => {
  expect(render()).not.toContain('Backing track delay');
  const html = render({ listener: true, delayMs: 80, skewMs: -12, rttMs: 75 });
  expect(html).toContain('Backing track delay');
  expect(html).toContain('80 ms');
  expect(html).toContain('12 ms early');
  expect(html).toContain('75 ms');
  expect(render({ listener: true, isClock: true })).toContain('Delay is paused');
  expect(render({ listener: true, isClock: true })).not.toContain('Backing track delay');
});

it('keeps mic controls in the header and sheet, and stops displaying the invite after pairing', () => {
  const invite = 'a'.repeat(32);
  expect(render({}, { status: 'starting' })).toContain('Cancel');
  const waiting = render({}, { status: 'waiting', invite });
  expect(waiting).toContain(invite);
  expect(waiting.match(/aria-label="Mute mic"/g)).toHaveLength(2);
  const connected = render({}, { status: 'connected', muted: true, invite, playbackBlocked: true, bufferMs: 16 });
  expect(connected).not.toContain(invite);
  expect(connected).toContain('Unmute mic');
  expect(connected).toContain('Leave duet');
  expect(connected).toContain('Enable partner audio');
  expect(connected).toContain('16 ms');
});

it('shows actionable retry guidance after microphone denial', () => {
  const html = render({}, { status: 'error', error: 'permission' });
  expect(html).toContain('Allow microphone access');
  expect(html).not.toContain('Mic on');
});

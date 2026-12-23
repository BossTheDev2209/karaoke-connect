import { describe, expect, it } from 'vitest';
import { parseSyncedLyrics } from './lrc';
import { backingRuns, backingWords, voiceKey } from './lyricVoices';

const lrc = (...lines: string[]) => parseSyncedLyrics(lines.map((l, i) => `[00:${String(i + 10)}.00]${l}`).join('\n'));
const read = (...lines: string[]) => lrc(...lines).map((l) => [l.voice, l.text]);

describe('singer names in the text', () => {
  it('gives each name a voice, which lasts until the next name', () => {
    expect(read('Anna: hello', 'again', 'Ben: hi', 'Anna: bye', 'Ben: bye', 'Both: la'))
      .toEqual([[1, 'hello'], [1, 'again'], [2, 'hi'], [1, 'bye'], [2, 'bye'], ['all', 'la']]);
  });
  it('knows the usual words, also alone on a line, in Chinese and Thai', () => {
    expect(read('男：', '你好', '女：再见', '合：啦')).toEqual([[1, '你好'], [2, '再见'], ['all', '啦']]);
    expect(read('ชาย: รัก', '(หญิง): คิดถึง', 'พร้อมกัน: เธอ')).toEqual([[1, 'รัก'], [2, 'คิดถึง'], ['all', 'เธอ']]);
  });
  it('leaves credits and ordinary colons alone', () => {
    const lines = ['作词：甲', '作曲：乙', 'He said: go', 'and he said: stay', 'plain'];
    expect(read(...lines)).toEqual(lines.map((l) => [undefined, l]));
    expect(read('Note: one', 'Note: two')).toEqual([[undefined, 'Note: one'], [undefined, 'Note: two']]);
  });
  it('leaves speech in a repeated chorus, times and repeated credits alone', () => {
    for (const lines of [
      ['He said: go', 'She said: stay', 'and on', 'He said: go', 'She said: stay'],
      ['He said: go', 'She said: stay', 'He said: run', 'She said: wait'],
      ['You: go', 'Me: stay', 'You: go', 'Me: stay'],
      ['9:00 I wake', '10:00 I go', '9:00 again', '10:00 again'],
      ['词：A', '曲：B', '吉他：C', '和声：D', '吉他：E', '和声：F', '歌词一'],
      ['OP：a', 'SP：b', 'OP：c', 'SP：d', 'la la'],
    ]) expect(read(...lines)).toEqual(lines.map((l) => [undefined, l]));
  });
  it('takes the name out of the timed words as well', () => {
    const [a, b] = parseSyncedLyrics('[00:01.00]<00:01.00>男：<00:01.20>你<00:01.40>好\n[00:02.00]<00:02.00>女：再<00:02.40>见');
    expect(a).toMatchObject({ voice: 1, text: '你好', words: [{ time: 1.2, text: '你' }, { time: 1.4, text: '好' }] });
    expect(b).toMatchObject({ voice: 2, text: '再见', words: [{ time: 2, text: '再' }, { time: 2.4, text: '见' }] });
  });
});

describe('backing vocals', () => {
  it('finds closed brackets only', () => {
    expect(backingRuns('for ya (for ya) now')).toEqual([
      { text: 'for ya ', backing: false }, { text: '(for ya)', backing: true }, { text: ' now', backing: false },
    ]);
    expect(backingRuns('（ねえ）')).toEqual([{ text: '（ねえ）', backing: true }]);
    expect(backingRuns('never (closed')).toEqual([{ text: 'never (closed', backing: false }]);
  });
  it('marks the words inside, whatever side the space is on', () => {
    expect(backingWords([{ text: 'you' }, { text: ' (oh ' }, { text: 'yeah) ' }, { text: 'me' }])).toEqual([false, true, true, false]);
  });
});

it('keeps the plain look for the first singer and reuses colours after the fifth', () => {
  expect([undefined, 1, 2, 5, 6, 7, 'all' as const].map(voiceKey)).toEqual([undefined, undefined, '2', '5', undefined, '2', 'all']);
});

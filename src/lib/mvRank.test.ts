import { describe, expect, it } from 'vitest';
import { mixMvs, mvQueries, mvScore } from '../../supabase/functions/youtube-search/mvRank';

const v = (videoId: string, title: string, durationSec = 200) => ({ videoId, title, channelTitle: '', durationSec });

it('keeps the original title in the three MV searches', () => {
  expect(mvQueries('Ex nihilo')).toEqual(['Ex nihilo', 'Ex nihilo official MV', 'Ex nihilo AMV']);
});

describe('mvScore', () => {
  it.each(['Honkai: Star Rail EP: Ex Nihilo', 'Artist EP：Song', 'YOASOBI「アイドル」Official Music Video', '[AMV] Oshi no Ko', 'แสงสุดท้าย - bodyslam [OFFICIAL MV]', 'IU M/V', 'Idol EP 1 scene', 'เอ็มวี แสงสุดท้าย'])('likes %s', (t) =>
    expect(mvScore(v('a', t))).toBe(1));
  it.each(['Idol (Official Audio)', 'Idol lyrics', 'Idol karaoke', 'Idol MV reaction', 'เนื้อเพลง แสงสุดท้าย'])('puts %s last', (t) =>
    expect(mvScore(v('a', t))).toBeLessThan(0));
  it('puts clips under a minute last', () => expect(mvScore(v('a', 'Idol MV', 30))).toBeLessThan(0));
});

describe('a channel tick', () => {
  const mv = 'Lady Gaga, Bruno Mars - Die With A Smile (Official Music Video)';
  it('puts the artist\'s video above a re-upload with the same title', () => {
    const lists = [[v('deparea', mv, 280), { ...v('gaga', mv, 252), badge: 'artist' as const }]];
    expect(mixMvs(lists, 2).map((x) => x.videoId)).toEqual(['gaga', 'deparea']);
  });
  it('does not lift what is not a video', () => {
    expect(mvScore({ ...v('a', 'Die With A Smile (Live)'), badge: 'artist' })).toBe(mvScore(v('a', 'Die With A Smile (Live)')));
  });
});

describe('mixMvs', () => {
  it('takes turns, keeps each video once and moves videos up', () => {
    const lists = [[v('1', 'Idol MV'), v('2', 'Idol lyrics')], [v('3', 'Idol AMV'), v('1', 'Idol MV')], [v('4', 'Idol')]];
    expect(mixMvs(lists, 10).map((x) => x.videoId)).toEqual(['1', '3', '4', '2']);
    expect(mixMvs(lists, 2)).toHaveLength(2);
    expect(mixMvs([], 5)).toEqual([]);
  });
});

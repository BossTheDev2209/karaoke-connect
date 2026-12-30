import { describe, expect, it } from 'vitest';
import { mvScore } from '../../supabase/functions/youtube-search/mvRank';
import { rankByViews } from '../../supabase/functions/youtube-search/viewRank';

const v = (title: string, views?: number, channelTitle = '') => ({ title, channelTitle, views });
const titles = (list: { title: string }[]) => list.map((x) => x.title);

describe('rankByViews', () => {
  it('puts the most watched first, and unknown counts last in their old order', () => {
    expect(titles(rankByViews([v('a song'), v('b song', 5), v('c song', 900), v('d song')], 'song'))).toEqual(['c song', 'b song', 'a song', 'd song']);
  });
  it('does not let a famous other song push down the one asked for', () => {
    const list = [v('ทุกครั้งที่หลับตา', 30_000_000, "AYLA's"), v('แค่อีกวัน (Amnesia) |Official MV|', 200_000, 'AYLA’s official')];
    expect(titles(rankByViews(list, "แค่อีกวัน ayla's"))[0]).toContain('แค่อีกวัน');
  });
  it('puts matching songs ahead of unrelated popular videos in the preferred format', () => {
    const list = [v('White Night MV', 31_800_000), v('Ex Nihilo', 2_330_000)];
    expect(titles(rankByViews(list, 'Ex nihilo', x => Number(x.title.includes('MV'))))[0]).toBe('Ex Nihilo');
  });
  it('surfaces the requested EP above fan edits and unrelated hits, with strict views available', () => {
    const ep = v('Honkai: Star Rail EP: Ex Nihilo', 4_510_221, 'Honkai: Star Rail');
    const edit = v('Ex Nihilo AMV', 337_868);
    const other = v('WHITE NIGHT Official Music Video', 31_800_000);
    const list = [edit, other, ep];
    expect(rankByViews(list, 'Ex nihilo', item => mvScore({ ...item, videoId: 'test' }))).toEqual([ep, edit, other]);
    expect(rankByViews(list, '')).toEqual([other, ep, edit]);
    expect(list).toEqual([edit, other, ep]);
  });
  it('keeps the kind that was asked for in front', () => {
    const list = [v('Yellow', 1_000_000), v('Yellow karaoke', 10), v('Yellow karaoke HD', 20)];
    expect(titles(rankByViews(list, 'yellow', (x) => Number(/karaoke/.test(x.title))))).toEqual(['Yellow karaoke HD', 'Yellow karaoke', 'Yellow']);
  });
});

// Most watched first, with the videos that name what was searched for before those that do not.

export interface ViewedItem { title: string; channelTitle: string; views?: number }

const flat = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ');

/** `kind` puts one sort of video before another (karaoke, real MVs); higher comes first. */
export function rankByViews<T extends ViewedItem>(items: T[], query: string, kind: (item: T) => number = () => 0): T[] {
  // Without spaces on one side: Thai titles and typed words are cut in different places.
  const words = flat(query).split(/[^\p{L}\p{M}\p{N}']+/u).filter(Boolean);
  const named = (item: T) => {
    const text = flat(`${item.title} ${item.channelTitle}`).replace(/ /g, '');
    return words.every((w) => text.includes(w)) ? 1 : 0;
  };
  return items
    .map((item) => ({ item, kind: kind(item), named: named(item), views: item.views ?? -1 }))
    .sort((a, b) => b.named - a.named || b.kind - a.kind || b.views - a.views)
    .map((x) => x.item);
}

export const viewsOf = (count: string | undefined): number | undefined => (count === undefined ? undefined : Number(count));

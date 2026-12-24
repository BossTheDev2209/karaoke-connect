import { describe, it, expect } from 'vitest';
import {
  parseArtistTitle,
  scoreCandidate,
  pickBest,
  similarity,
  cleanText,
  coreTitle,
  parseDurationSec,
  sanitizeYouTubeMeta,
  expectedLang,
  lyricsLang,
  langFits,
} from '../../supabase/functions/fetch-lyrics/lyricMatch';

describe('coreTitle', () => {
  it('keeps the part before a Thai/English dual-title separator', () => {
    expect(coreTitle('ช่วงที่ดีที่สุด / The Sweetest Moment')).toBe('ช่วงที่ดีที่สุด');
  });
  it('drops parenthetical tags and a trailing feat clause', () => {
    expect(coreTitle('ห่างไกลเหลือเกิน (So Far Away) feat. Pod Moderndog')).toBe('ห่างไกลเหลือเกิน');
  });
});

describe('parseArtistTitle core variants', () => {
  it('offers a clean core title for a "/ English" YouTube title with no dash', () => {
    const guesses = parseArtistTitle('ช่วงที่ดีที่สุด / The Sweetest Moment', 'BOYdPOD - Topic');
    expect(guesses.some((g) => g.artist === 'BOYdPOD' && g.title === 'ช่วงที่ดีที่สุด')).toBe(true);
  });
  it('strips a trailing (English) feat. clause so the bare song name is queried', () => {
    const guesses = parseArtistTitle(
      'Boyd Kosiyabong - ห่างไกลเหลือเกิน (So Far Away) feat. Pod Moderndog [Official MV]',
      'Bakery Music [ Official ]',
    );
    expect(guesses.some((g) => g.title === 'ห่างไกลเหลือเกิน')).toBe(true);
  });
});

describe('cleanText', () => {
  it('strips YouTube noise markers', () => {
    expect(cleanText('Yellow (Official MV) [HD]')).toBe('Yellow');
    expect(cleanText('Some Song - Official Music Video')).toContain('Some Song');
  });
});

describe('parseArtistTitle', () => {
  it('handles "Artist - Song" and "Song - Artist" by offering both', () => {
    const guesses = parseArtistTitle('TATTOO COLOUR - พระอาทิตย์ (Official MV)', 'TATTOO COLOUR');
    const pairs = guesses.map((g) => `${g.artist}|${g.title}`);
    expect(pairs.some((p) => p.startsWith('TATTOO COLOUR|'))).toBe(true); // channel/artist as artist
    expect(guesses.length).toBeGreaterThanOrEqual(2);
  });

  it('uses the channel as artist when there is no dash', () => {
    const guesses = parseArtistTitle('พระอาทิตย์', 'TATTOO COLOUR');
    expect(guesses.some((g) => g.artist === 'TATTOO COLOUR')).toBe(true);
  });
});

describe('scoreCandidate', () => {
  it('does NOT let an unrelated synced track beat a matching unsynced one', () => {
    const query = { artist: 'Tattoo Colour', title: 'Some Song' };
    const wrongButSynced = { artistName: 'Dept', trackName: 'I feel like that', syncedLyrics: '[00:01.0]x' };
    const rightUnsynced = { artistName: 'Tattoo Colour', trackName: 'Some Song', plainLyrics: 'x' };
    expect(scoreCandidate(rightUnsynced, query)).toBeGreaterThan(scoreCandidate(wrongButSynced, query));
  });
});

describe('pickBest', () => {
  it('returns null when nothing clears the similarity floor', () => {
    const query = { artist: 'Tattoo Colour', title: 'Some Song' };
    const garbage = [{ artistName: 'Dept', trackName: 'I feel like that', syncedLyrics: '[00:01.0]x' }];
    expect(pickBest(garbage, query)).toBeNull();
  });

  it('returns a genuine match', () => {
    const query = { artist: 'Coldplay', title: 'Yellow' };
    const ok = [{ id: 1, artistName: 'Coldplay', trackName: 'Yellow', syncedLyrics: '[00:01.0]x' }];
    expect(pickBest(ok, query)?.trackName).toBe('Yellow');
  });

  it('picks a real match from a noisy full-text candidate pool', () => {
    const query = { artist: 'BLACKPINK', title: 'Pink Venom BLACKPINK' };
    const candidates = [
      { artistName: 'Dept', trackName: 'I feel like that', syncedLyrics: '[00:01.0]x' },
      { artistName: 'BLACKPINK', trackName: 'Pink Venom', syncedLyrics: '[00:01.0]x' },
      { artistName: 'Coldplay', trackName: 'Yellow', syncedLyrics: '[00:01.0]x' },
    ];

    expect(pickBest(candidates, query)?.trackName).toBe('Pink Venom');
  });
});

// Real cases from the Spotify Thailand Top 200 benchmark. pickBest must score
// against the parsed clean guesses (not the noisy raw YouTube title) and must
// not accept a title-only match for a common ASCII title with zero artist
// agreement (the Yorch -> Jamiroquai false positive).
describe('pickBest with parsed guesses (benchmark)', () => {
  it('REJECTS a wrong same-title track when the title is common ASCII and artist does not agree', () => {
    // Yorch - Blow Your Mind is NOT on LRCLIB; only Jamiroquai shares the title.
    const guesses = parseArtistTitle('Yorch - Blow Your Mind (Official MV)', 'Yorch - Topic');
    const cands = [
      { id: 1, artistName: 'Jamiroquai', trackName: 'Blow Your Mind', syncedLyrics: '[00:01.0]x', plainLyrics: 'x' },
    ];
    expect(pickBest(cands, guesses)).toBeNull();
  });

  it('REJECTS a Latin track that is only the subtitle of a Thai title', () => {
    const wrong = [{ id: 9, artistName: '5 Seconds of Summer', trackName: 'Amnesia', syncedLyrics: '[00:01.0]x' }];
    expect(pickBest(wrong, parseArtistTitle("แค่อีกวัน (Amnesia) - AYLA's [Official MV]", "AYLA's official"))).toBeNull();
  });

  it('KEEPS a title-only match when the title is distinctive non-Latin (romanized-artist rescue)', () => {
    // FREEHAND (Latin channel) vs LRCLIB artist ฟรีแฮน (Thai) -> artist sim 0,
    // but the Thai title is distinctive enough to trust.
    const guesses = parseArtistTitle(
      'FREEHAND - เมื่อถูกค้นพบ (Finally She Found.) (Official MV)',
      'FREEHAND - Topic',
    );
    const cands = [
      { id: 2, artistName: 'ฟรีแฮน', trackName: 'เมื่อถูกค้นพบ (Finally She Found.)', syncedLyrics: '[00:01.0]x' },
    ];
    expect(pickBest(cands, guesses)?.artistName).toBe('ฟรีแฮน');
  });

  it('recovers a feat./variant-suffixed track (scored against the clean guess, not raw metadata)', () => {
    const guesses = parseArtistTitle('aespa - Switchblade (Official MV)', 'aespa - Topic');
    const cands = [
      { id: 3, artistName: 'aespa & Ty Dolla $ign', trackName: 'Switchblade (feat. Ty Dolla $ign)', syncedLyrics: '[00:01.0]x' },
    ];
    expect(pickBest(cands, guesses)?.trackName).toContain('Switchblade');
  });

  it('recovers a Thai feat.-suffixed track with matching artist', () => {
    const guesses = parseArtistTitle('ป๊อบ ปองกูล - สลักจิต (Official MV)', 'ป๊อบ ปองกูล - Topic');
    const cands = [
      { id: 4, artistName: 'ป๊อบ ปองกูล', trackName: 'สลักจิต (feat. Da Endorphine)', plainLyrics: 'x' },
    ];
    expect(pickBest(cands, guesses)?.artistName).toBe('ป๊อบ ปองกูล');
  });

  it('still rejects when even the best guess has a weak title match', () => {
    const guesses = parseArtistTitle('Some Artist - Totally Different Song', 'Some Artist');
    const cands = [
      { id: 5, artistName: 'Some Artist', trackName: 'Unrelated Track', syncedLyrics: '[00:01.0]x' },
    ];
    expect(pickBest(cands, guesses)).toBeNull();
  });
});

describe('similarity', () => {
  it('is 1 for identical and 0 for empty', () => {
    expect(similarity('Yellow', 'yellow')).toBe(1);
    expect(similarity('', 'x')).toBe(0);
  });
});

describe('sanitizeYouTubeMeta', () => {
  it('parses Artist - Title and strips Official Video', () => {
    expect(sanitizeYouTubeMeta('YOASOBI - アイドル (Official Video)', 'Ayase / YOASOBI', '3:33')).toEqual({
      artist: 'YOASOBI',
      title: 'アイドル',
      duration: 213,
    });
  });
  it('strips 【MV】 and 『』 brackets', () => {
    expect(sanitizeYouTubeMeta('【MV】米津玄師『Lemon』', 'Kenshi Yonezu', '4:36').title).toBe('Lemon');
  });
  it('parses Title / Artist when no dash', () => {
    expect(sanitizeYouTubeMeta('Lemon / 米津玄師', '', '4:36')).toMatchObject({ title: 'Lemon', artist: '米津玄師' });
  });
  it('drops feat. and uses the channel minus " - Topic" as artist', () => {
    expect(sanitizeYouTubeMeta('Song Name ft. Someone [Lyrics]', 'Real Artist - Topic', '2:00')).toEqual({
      artist: 'Real Artist',
      title: 'Song Name',
      duration: 120,
    });
  });
  it('strips (Audio) and (Official MV)', () => {
    expect(sanitizeYouTubeMeta('Artist - Song (Audio)', '', '').title).toBe('Song');
    expect(sanitizeYouTubeMeta('Artist - Song (Official MV)', '', '').title).toBe('Song');
  });
  it('swaps "Song - Artist" when the right side matches the channel', () => {
    expect(
      sanitizeYouTubeMeta('Lemon – Yonezu Kenshi (Romaji Karaoke with guide)', 'Kenshi Yonezu 米津玄師', '4:36'),
    ).toMatchObject({ title: 'Lemon', artist: 'Yonezu Kenshi' });
  });
  it('keeps "Artist - Title" when the channel is unrelated', () => {
    expect(sanitizeYouTubeMeta('Artist - Song (Official Video)', 'Some Karaoke Channel', '2:00')).toMatchObject({
      artist: 'Artist',
      title: 'Song',
    });
  });
  it('unwraps 「」 in cleanText', () => {
    expect(cleanText('「Lemon」')).toBe('Lemon');
  });
  it('drops 「Official Audio」 but keeps a title in 「」', () => {
    expect(sanitizeYouTubeMeta('ซ่อนกลิ่น - PALMY「Official Audio」', 'Genierock', '4:12')).toMatchObject({
      artist: 'ซ่อนกลิ่น',
      title: 'PALMY',
    });
    expect(sanitizeYouTubeMeta('PALMY「Official MV」', '').title).toBe('PALMY');
    expect(sanitizeYouTubeMeta('YOASOBI「アイドル」 Official Music Video', 'Ayase / YOASOBI').title).toBe('アイドル');
  });
});

describe('parseDurationSec', () => {
  it.each([
    ['3:33', 213],
    ['1:02:03', 3723],
    ['213', 213],
    [213, 213],
    ['', undefined],
    [undefined, undefined],
  ])('%s -> %s', (input, expected) => expect(parseDurationSec(input as string | number | undefined)).toBe(expected));
});

describe('karaoke video titles', () => {
  const real = '(offvocal)RADWIMPS / グランドエスケープ feat.三浦透子　リアルカラオケ(Instrumental) ※リクエスト曲';

  it('offers the real artist and song from an "Artist / Song" karaoke upload', () => {
    expect(parseArtistTitle(real, 'x')).toContainEqual({ artist: 'RADWIMPS', title: 'グランドエスケープ' });
  });
  it('accepts the LRCLIB entry for that upload', () => {
    const c = { trackName: 'グランドエスケープ', artistName: 'RADWIMPS', syncedLyrics: 'x' };
    expect(pickBest([c], parseArtistTitle(real, 'x'))).toBe(c);
  });
  it('handles a full-width slash', () => {
    expect(parseArtistTitle('米津玄師／Lemon（カラオケ）', 'x')).toContainEqual({ artist: '米津玄師', title: 'Lemon' });
  });
  it.each([
    ['Coldplay - Yellow (Karaoke Version)', 'Yellow'],
    ['Coldplay - Yellow [Instrumental]', 'Yellow'],
    ['Coldplay - Yellow Karaoke Version', 'Yellow'],
    ['Coldplay - Yellow (Off Vocal)', 'Yellow'],
    ['Coldplay - Yellow คาราโอเกะ', 'Yellow'],
  ])('strips karaoke markers from %s', (raw, title) => {
    expect(sanitizeYouTubeMeta(raw, 'Coldplay').title).toBe(title);
  });
  it('keeps a song that is itself called Karaoke', () => {
    expect(cleanText('Smallpools - Karaoke')).toBe('Smallpools - Karaoke');
  });
});

describe('language fit', () => {
  const english = `[00:02.87] Secret side, I wanna know it\n[00:04.89] So mysterious\n[00:06.12] Even that elusive side, part of her controlled area\n[00:09.14] Complete and perfect\n[00:10.48] All you say is a bunch of lies\n[00:11.85] Dear miss genius idol, unmatched\n[00:14.63] You're my saviour, you're my saving grace\n[00:17.00] And I can't take my eyes off you, it's all for me`;
  const romaji = `[00:03.34] Shiritai sono himitsu misuteriasu\n[00:05.00] Muteki no egao de arasu media\n[00:07.00] Nuketeru toko sae kanojo no eria\n[00:09.00] Kanpeki de usotsuki na kimi wa\n[00:11.00] Tensaiteki na aidoru sama\n[00:13.00] Kyou nani tabeta suki na hon wa\n[00:15.00] Asobi ni iku nara doko ni iku no`;
  const japanese = '[00:03.78] 知りたいその秘密ミステリアス';

  it('reads what the video title promises', () => {
    expect(expectedLang('Idol – YOASOBI (Romaji Karaoke with guide)')).toBe('native');
    expect(expectedLang('【カラオケ】アイドル / YOASOBI')).toBe('native');
    expect(expectedLang('Karaoke♬ English Lyrics - - YOASOBI Idol 「アイドル」')).toBe('english');
    expect(expectedLang('Yellow (Karaoke Version)')).toBeNull();
  });

  it('tells English lyrics from romaji and native script', () => {
    expect(lyricsLang(english)).toBe('english');
    expect(lyricsLang(romaji)).toBe('native');
    expect(lyricsLang(japanese)).toBe('native');
    expect(lyricsLang('short line')).toBeNull();
  });

  it('rejects only a known mismatch', () => {
    const title = 'Idol – YOASOBI (Romaji Karaoke with guide)';
    expect(langFits(title, english)).toBe(false);
    expect(langFits(title, romaji)).toBe(true);
    expect(langFits(title, japanese)).toBe(true);
    expect(langFits('Yellow (Karaoke Version)', english)).toBe(true);
    expect(langFits('Idol (English Version) Karaoke', japanese)).toBe(false);
  });
});

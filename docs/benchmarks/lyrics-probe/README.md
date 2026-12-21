# Lyrics provider probe (2026-11-28, updated 2026-12-22)

Songs: YOASOBI Idol / アイドル (213 s), Coldplay Yellow (269 s). Latency from one Windows box, curl `time_total`. Lyrics arrays trimmed to 5 lines in fixtures.

| Provider | Endpoint | Auth | Result | Latency |
|---|---|---|---|---|
| LRCLIB get | `GET https://lrclib.net/api/get?track_name=&artist_name=&duration=<sec>` | none. **Do not send `Lrclib-App-Id`**: an unregistered value returns `401 InvalidAppIdError`. Plain `User-Agent` is fine | 200 for Idol, アイドル, Yellow (269 s query matched a 267 s record: duration tolerance is about 2 s). 404 `{"message","name":"TrackNotFound","statusCode":404}` when missing | 0.27-0.32 s |
| LRCLIB search | `GET /api/search?track_name=&artist_name=` or `?q=` | none | 200, array of up to 20 | 0.32 s (fields), 0.72 s (`q`) |
| LyricsPlus (2026-12-22) | `GET https://lyricsplus.binimum.org/v2/lyrics/get?title=&artist=&duration=` | none | **Works, word level.** 16 Thai songs: 10 per-syllable, 5 phrase-level, 1 miss. 8 of 8 non-Thai songs word-timed. Answers in about 0.25 s, but returned 500 / 525 / timeouts for several minutes after a burst (flaky under bursts) | ~0.25 s, or 500 / 525 / timeout after bursts |
| lrcmux (2026-12-22) | `GET https://api.lrcmux.dev/get?title=&artist=&format=json&level=word` | none, no key. Returns the matched `track.title` / `track.artist`, so a wrong song can be rejected | Mostly phrase-level Thai from KuGou, 1 miss. 3 of 19 requests refused with 503 "rate limited". The saved fixture `lrcmux-word.json` is hand-built, because the live query for ซ่อนกลิ่น / Palmy returned 404 "no lyrics found" | not recorded |
| LyricsPlus (2026-11-28, superseded) | `GET https://lyricsplus.binimum.org/v2/lyrics/get?title=&artist=&duration=` | none | **404 for every query tried** (Idol, アイドル, Yellow, Lemon, Blinding Lights, Shape of You, Never Gonna Give You Up). `v1` path same. Alt hosts dead (1042 / 402 / DNS) | 0.25-0.6 s, or 8-11 s when sources time out (`RTO`) |
| Paxsenix Apple Music | `GET https://api.paxsenix.org/lyrics/applemusic?id=<appleTrackId>` after `GET https://api.paxsenix.org/apple-music/search?q=<title artist>` | **API key required**: `Authorization: Bearer <key>`; keyless call returns 401 `{"ok":false,"error":"key_required"}` | not probed live (no key). Endpoints from the open-source ArchiveTune client (`rukamori/lyrics`) | 0.1-0.25 s for the 401 |

Notes

- Docs: `api.paxsenix.org/docs` (SPA, not machine-readable). `lyrics.paxsenix.org` returned 502. `a.paxsenix.org` is an unrelated downloader.
- LRCLIB item fields: `id,name,trackName,artistName,albumName,duration(sec, float),instrumental,hasWordSync,plainLyrics,syncedLyrics,lyricsfile`. `syncedLyrics` lines look like `[00:00.58] text` (space after tag, blank lines possible). `lyricsfile` is a YAML blob (word sync); ignore.
- LRCLIB search for `Idol YOASOBI` returns duplicates at 213, 214 and 226 s plus wrong-cut entries, so duration scoring matters.
- LyricsPlus error shape: `{error:{message,status,details},processingTime:{sourcesStatus:{<src>:{status:"BAD"|"RTO",elapsedMs}}}}`. Success shape was verified live on 2026-12-22 (word and phrase levels). `lyricsplus-documented-shape.json` is still the 2026-11-28 synthetic shape (`type: Word|Line|None`, `lyrics[{time,duration,text,syllabus[]}]`, times in ms).
- Paxsenix success shape is **unverified live**: `paxsenix-applemusic-documented-shape.json` is synthetic, from the client's `AppleMusicLyricsResponse`: `content[{timestamp(ms), text[{text, timestamp, endtime, part}]}]`.
- Never commit a Paxsenix key. Read it from `Deno.env.get('PAXSENIX_API_KEY')` and skip the provider when unset.

Fixtures: `lrclib-*.json` are real (trimmed). `lyricsplus-404.json` and `paxsenix-401-key-required.json` are real error bodies. The two `*-documented-shape.json` are synthetic and say so in `_note`. `lrcmux-word.json` is synthetic too (hand-built, see the lrcmux row).

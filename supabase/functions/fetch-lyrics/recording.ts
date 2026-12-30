import { cleanText, parseDurationSec, titleChunks } from './lyricMatch.ts';
import type { VideoCandidate } from '../playlist-import/match.ts';

interface Upload { title: string; artist?: string; duration?: string | number }

const key = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const alternate = /\b(?:cover|remix|karaoke|instrumental|acoustic|live|nightcore|slowed|sped up|off vocal|extended|reprise)\b|คัฟเวอร์|คาราโอเกะ|ライブ|歌ってみた/i;

// Keep the soundtrack or series name as search context, separate from the title.
export function releaseTitle(title: string): string {
  const tagged = title.match(/(?:^|\s)(?:EP|MV|PV|OST|music video)\s*[:：]\s*(.+)/i);
  return tagged ? cleanText(tagged[1]).replace(/^["“「『]|["”」』]$/g, '').trim() || title : title;
}

export function recordingQuery(upload: Upload): string | null {
  if (!parseDurationSec(upload.duration) || /-\s*Topic$/i.test(upload.artist ?? '') || alternate.test(upload.title)) return null;
  const title = cleanText(releaseTitle(upload.title));
  if (!title) return null;
  const channel = upload.artist?.trim();
  return (channel && !key(title).includes(key(channel)) ? title + ' ' + channel : title).slice(0, 200);
}

export function matchRecording(upload: Upload, songs: VideoCandidate[]): VideoCandidate | null {
  const seconds = parseDurationSec(upload.duration);
  if (!seconds || !recordingQuery(upload)) return null;
  const title = releaseTitle(upload.title);
  const titles = new Set([cleanText(title), ...titleChunks(title)].map(key).filter(Boolean));
  const channel = key((upload.artist ?? '').replace(/(?:VEVO|Official)$/i, ''));
  const credits = titleChunks(upload.title).map(key);
  const matches = songs.filter(song => {
    const name = key(song.title);
    const artist = key(song.channelTitle);
    if (!artist || !titles.has(name) || alternate.test(song.title)) return false;
    if (!song.durationSec || Math.abs(seconds - song.durationSec) > 5) return false;
    if (artist === channel || (artist !== name && credits.includes(artist))) return true;
    // A soundtrack may be uploaded by the franchise instead of the musician.
    const album = key(song.album ?? '');
    return channel.length >= 4 && channel !== name && (album === channel || album.startsWith(channel + ' '));
  });
  if (new Set(matches.map(song => JSON.stringify([key(song.channelTitle), key(song.title)]))).size !== 1) return null;
  return matches.sort((a, b) => Math.abs(seconds - a.durationSec) - Math.abs(seconds - b.durationSec))[0];
}

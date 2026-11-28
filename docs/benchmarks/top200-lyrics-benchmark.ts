import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const repo = process.argv[2];
if (!repo) throw new Error("Usage: bun benchmark.ts <repo>");

const matcher = await import(pathToFileURL(join(repo, "supabase/functions/fetch-lyrics/lyricMatch.ts")).href);
const { cleanText, pickBest } = matcher;

const envText = await Bun.file(join(repo, ".env")).text();
const env = Object.fromEntries(
  envText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && line.includes("="))
    .map((line) => {
      const split = line.indexOf("=");
      return [line.slice(0, split), line.slice(split + 1).replace(/^(["'])(.*)\1$/, "$2")];
    }),
);
const supabaseUrl = env.VITE_SUPABASE_URL;
const supabaseKey = env.VITE_SUPABASE_PUBLISHABLE_KEY ?? env.VITE_SUPABASE_ANON_KEY;
if (!supabaseUrl || !supabaseKey) throw new Error("Missing Supabase public env");

const chartUrl = "https://kworb.net/spotify/country/th_daily.html";
const lrclibUrl = "https://lrclib.net/api/search";
const edgeUrl = `${supabaseUrl}/functions/v1/fetch-lyrics`;
const outputJson = join(process.env.TEMP ?? ".", "karaoke-lrclib-top200-results.json");
const outputCsv = join(process.env.TEMP ?? ".", "karaoke-lrclib-top200-results.csv");
const previousRun = await Bun.file(outputJson).exists() ? await Bun.file(outputJson).json() : null;
const previousByRank = new Map<number, any>((previousRun?.results ?? []).map((row: any) => [row.rank, row]));

function decodeHtml(text: string): string {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .trim();
}

async function fetchJson(url: string, init?: RequestInit, attempts = 3): Promise<any> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, init);
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${(await response.text()).slice(0, 300)}`);
      return await response.json();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await Bun.sleep(attempt * 350);
    }
  }
  throw lastError;
}

const html = await (await fetch(chartUrl)).text();
const chartDate = html.match(/Spotify Daily Chart - Thailand - (\d{4}\/\d{2}\/\d{2})/)?.[1] ?? "unknown";
const songs: Array<{ rank: number; artist: string; title: string }> = [];
for (const artistTitle of html.matchAll(
  /<td class="text mp"><div><a href="\.\.\/artist\/[^"]+\.html">([\s\S]*?)<\/a> - <a href="\.\.\/track\/[^"]+\.html">([\s\S]*?)<\/a>/g,
)) {
  songs.push({
    rank: songs.length + 1,
    artist: decodeHtml(artistTitle[1]),
    title: decodeHtml(artistTitle[2]),
  });
}
if (songs.length !== 200) throw new Error(`Expected 200 chart songs, parsed ${songs.length}`);

function hasLyrics(candidate: any): boolean {
  return Boolean(candidate?.syncedLyrics || candidate?.plainLyrics);
}

function summarizeCandidate(candidate: any): null | {
  id: number | string | null;
  artistName: string | null;
  trackName: string | null;
  synced: boolean;
  plain: boolean;
} {
  if (!candidate) return null;
  return {
    id: candidate.id ?? null,
    artistName: candidate.artistName ?? null,
    trackName: candidate.trackName ?? null,
    synced: Boolean(candidate.syncedLyrics),
    plain: Boolean(candidate.plainLyrics),
  };
}

async function inspectSong(song: { rank: number; artist: string; title: string }) {
  const started = performance.now();
  const primary = { artist: cleanText(song.artist), title: cleanText(song.title) };
  const directSearch = new URL(lrclibUrl);
  directSearch.searchParams.set("track_name", song.title);
  directSearch.searchParams.set("artist_name", song.artist);
  const appInput = {
    artist: `${song.artist} - Topic`,
    title: `${song.artist} - ${song.title} (Official MV)`,
  };

  let directError: string | null = null;
  let appError: string | null = null;
  let directResults: any[] = [];
  let directResultCount = 0;
  let directBest: any = null;
  let directFound = false;
  let appResult: any = null;

  const previous = previousByRank.get(song.rank);
  if (previous?.artist === song.artist && previous?.title === song.title && !previous.directError) {
    directResultCount = previous.directResultCount;
    directBest = previous.directBest;
    directFound = previous.directFound;
  } else {
    try {
      directResults = await fetchJson(directSearch.toString());
      directResultCount = directResults.length;
      directBest = pickBest(directResults, primary);
      directFound = hasLyrics(directBest);
    } catch (error) {
      directError = String(error);
    }
  }

  try {
    appResult = await fetchJson(edgeUrl, {
      method: "POST",
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(appInput),
    });
  } catch (error) {
    appError = String(error);
  }

  const appFound = hasLyrics(appResult);
  const appValid = appFound && Boolean(pickBest([appResult], primary));

  return {
    ...song,
    primary,
    appInput,
    directQuery: directSearch.toString(),
    directFound,
    directResultCount,
    directBest: summarizeCandidate(directBest),
    appFound,
    appValid,
    appBest: summarizeCandidate(appResult),
    directError,
    appError,
    elapsedMs: Math.round(performance.now() - started),
  };
}

async function mapConcurrent<T, R>(items: T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  async function run() {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      out[index] = await worker(items[index]);
      if ((index + 1) % 10 === 0 || index + 1 === items.length) {
        console.log(`progress=${index + 1}/${items.length}`);
      }
      await Bun.sleep(100);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => run()));
  return out;
}

console.log(`chart=${chartUrl}`);
console.log(`chartDate=${chartDate}`);
console.log(`songs=${songs.length}`);
const started = performance.now();
const results = await mapConcurrent(songs, 4, inspectSong);

const count = (predicate: (row: any) => boolean) => results.filter(predicate).length;
const directFound = count((row) => row.directFound);
const appFound = count((row) => row.appFound);
const appValid = count((row) => row.appValid);
const sharedValid = count((row) => row.directFound && row.appValid);
const misses = results.filter((row) => row.directFound && !row.appValid);
const rescues = results.filter((row) => !row.directFound && row.appValid);
const invalidAccepts = results.filter((row) => row.appFound && !row.appValid);
const directErrors = results.filter((row) => row.directError);
const appErrors = results.filter((row) => row.appError);
const summary = {
  chartUrl,
  chartDate,
  dataset: "Spotify Thailand Daily Top 200 general chart",
  methodology: {
    direct: "LRCLIB /api/search?track_name=<chart title>&artist_name=<chart artist>, then same pickBest confidence floor",
    app: "deployed fetch-lyrics v5 with synthetic YouTube metadata: artist='<chart artist> - Topic', title='<chart artist> - <chart title> (Official MV)'",
    valid: "deployed app result has lyrics and independently clears same matcher against normalized chart artist/title",
  },
  total: results.length,
  directFound,
  appFound,
  appValid,
  sharedValid,
  directMissedButAppValid: rescues.length,
  directFoundButAppInvalidOrMissing: misses.length,
  appInvalidAccepts: invalidAccepts.length,
  directErrors: directErrors.length,
  appErrors: appErrors.length,
  directCoveragePct: Number((directFound / results.length * 100).toFixed(1)),
  appValidCoveragePct: Number((appValid / results.length * 100).toFixed(1)),
  appRecallVsDirectPct: directFound ? Number((sharedValid / directFound * 100).toFixed(1)) : null,
  elapsedSec: Number(((performance.now() - started) / 1000).toFixed(1)),
  examples: {
    misses: misses.slice(0, 20),
    rescues: rescues.slice(0, 20),
    invalidAccepts: invalidAccepts.slice(0, 20),
    appErrors: appErrors.slice(0, 10),
  },
};

const csvColumns = [
  "rank", "artist", "title", "directFound", "appFound", "appValid",
  "directBestArtist", "directBestTitle", "appBestArtist", "appBestTitle",
  "directError", "appError", "elapsedMs",
];
const csvEscape = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
const csvRows = results.map((row) => [
  row.rank, row.artist, row.title, row.directFound, row.appFound, row.appValid,
  row.directBest?.artistName, row.directBest?.trackName, row.appBest?.artistName, row.appBest?.trackName,
  row.directError, row.appError, row.elapsedMs,
]);
await writeFile(outputJson, JSON.stringify({ summary, results }, null, 2));
await writeFile(outputCsv, [csvColumns, ...csvRows].map((row) => row.map(csvEscape).join(",")).join("\n"));

console.log(JSON.stringify(summary, null, 2));
console.log(`json=${outputJson}`);
console.log(`csv=${outputCsv}`);

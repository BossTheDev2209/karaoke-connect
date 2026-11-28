// Thai top-artist recall check: for each artist, pull a real song that EXISTS on
// LRCLIB (ground truth), then ask the deployed fetch-lyrics edge fn to find it
// from synthetic YouTube metadata. Measures our matcher vs the raw LRCLIB API.
// LRCLIB + edge only -> no YouTube quota used.
//   Usage: bun karaoke-thai50-benchmark.ts <repo>

const repo = process.argv[2];
if (!repo) throw new Error("Usage: bun karaoke-thai50-benchmark.ts <repo>");

const envText = await Bun.file(`${repo}/.env`).text();
const env = Object.fromEntries(
  envText.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1).replace(/^(["'])(.*)\1$/, "$2")]; }),
);
const supabaseUrl = env.VITE_SUPABASE_URL;
const supabaseKey = env.VITE_SUPABASE_PUBLISHABLE_KEY ?? env.VITE_SUPABASE_ANON_KEY;
if (!supabaseUrl || !supabaseKey) throw new Error("Missing Supabase public env");
const edgeUrl = `${supabaseUrl}/functions/v1/fetch-lyrics`;
const lrclib = "https://lrclib.net/api/search";

// 50 well-known Thai artists (romanized as their YouTube channels appear).
const ARTISTS = [
  "Bodyslam", "Cocktail", "Three Man Down", "Tilly Birds", "Bowkylion",
  "Potato", "Getsunova", "Scrubb", "Slot Machine", "Big Ass",
  "Labanoon", "Klear", "Paradox", "Polycat", "Lomosonic",
  "Season Five", "25 Hours", "Singto Numchok", "Stamp", "Palmy",
  "Ink Waruntorn", "Violette Wautier", "Phum Viphurit", "Jeff Satur", "Billkin",
  "PP Krit", "Nont Tanont", "The TOYS", "Whal & Dolph", "Safeplanet",
  "Mean", "Tattoo Colour", "The Mousses", "Lipta", "Gym and Swim",
  "Da Endorphine", "Peck Palitchoke", "Bird Thongchai", "Serious Bacon", "Numcha",
  "Valentina Ploy", "Wonderframe", "Pop Pongkool", "Zweed n' Roll", "Only Monday",
  "Atom Chanagun", "Musketeers", "Yes Indeed", " Punkko", "Tian",
];

function norm(s: string) { return (s || "").toLowerCase().trim(); }
function overlap(a: string, b: string) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) return 0.85;
  const wx = x.split(/\s+/), wy = y.split(/\s+/);
  return wx.filter((w) => wy.some((v) => v.includes(w) || w.includes(v))).length / Math.max(wx.length, wy.length);
}
const hasLyrics = (c: any) => Boolean(c?.syncedLyrics || c?.plainLyrics);

async function getJson(url: string, init?: RequestInit, tries = 3): Promise<any> {
  let err: unknown;
  for (let i = 1; i <= tries; i++) {
    try {
      const r = await fetch(url, init);
      if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
      return await r.json();
    } catch (e) { err = e; if (i < tries) await Bun.sleep(i * 400); }
  }
  throw err;
}

async function checkArtist(artist: string) {
  // 1. ground truth: a real lyric-bearing track for this artist on LRCLIB
  let truth: any = null;
  try {
    const results: any[] = await getJson(`${lrclib}?q=${encodeURIComponent(artist)}`);
    truth = results.find((r) => hasLyrics(r) && overlap(r.artistName, artist) >= 0.5)
      ?? results.find((r) => hasLyrics(r));
  } catch { /* ignore */ }
  if (!truth) return { artist, groundTruth: null, appFound: false, correct: false, note: "no LRCLIB ground truth" };

  // 2. synthetic YouTube metadata -> our deployed edge fn
  const appInput = { artist: `${artist} - Topic`, title: `${truth.artistName} - ${truth.trackName} (Official MV)` };
  let app: any = null, note = "";
  try {
    app = await getJson(edgeUrl, {
      method: "POST",
      headers: { apikey: supabaseKey, Authorization: `Bearer ${supabaseKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(appInput),
    });
  } catch (e) { note = `edge error ${String(e).slice(0, 80)}`; }

  const appFound = hasLyrics(app);
  const correct = appFound && overlap(app.trackName, truth.trackName) >= 0.6;
  return {
    artist,
    groundTruth: { artistName: truth.artistName, trackName: truth.trackName, synced: Boolean(truth.syncedLyrics) },
    appFound, correct,
    appBest: app ? { artistName: app.artistName, trackName: app.trackName, synced: Boolean(app.syncedLyrics) } : null,
    note,
  };
}

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (true) { const k = i++; if (k >= items.length) return; out[k] = await fn(items[k]); await Bun.sleep(120); }
  }));
  return out;
}

console.log(`Thai top-${ARTISTS.length} recall check vs LRCLIB\n`);
const rows = await pool(ARTISTS, 4, checkArtist);

const withTruth = rows.filter((r) => r.groundTruth);
const found = withTruth.filter((r) => r.appFound);
const correct = withTruth.filter((r) => r.correct);
const noTruth = rows.filter((r) => !r.groundTruth);
const wrong = withTruth.filter((r) => r.appFound && !r.correct);
const missed = withTruth.filter((r) => !r.appFound);

for (const r of rows) {
  const tag = !r.groundTruth ? "SKIP " : r.correct ? "OK   " : r.appFound ? "WRONG" : "MISS ";
  const gt = r.groundTruth ? `${r.groundTruth.artistName} - ${r.groundTruth.trackName}` : r.note;
  const got = r.appBest ? `=> ${r.appBest.artistName} - ${r.appBest.trackName}` : "";
  console.log(`[${tag}] ${r.artist.padEnd(20)} | ${gt} ${r.correct ? "" : got}`);
}

const summary = {
  artists: ARTISTS.length,
  withGroundTruth: withTruth.length,
  appFound: found.length,
  appCorrect: correct.length,
  wrong: wrong.length,
  missed: missed.length,
  noGroundTruth: noTruth.length,
  recallVsLrclibPct: withTruth.length ? Number((correct.length / withTruth.length * 100).toFixed(1)) : null,
};
console.log("\n" + JSON.stringify(summary, null, 2));
const outPath = `${process.env.TEMP ?? "."}/karaoke-thai50-results.json`;
await Bun.write(outPath, JSON.stringify({ summary, rows }, null, 2));
console.log(`json=${outPath}`);

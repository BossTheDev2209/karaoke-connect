// Downloads pinned mpv + yt-dlp into src-tauri/bin as Tauri sidecars.
// Every file is SHA-256 verified before it is written; reruns are no-ops.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TRIPLE = 'x86_64-pc-windows-msvc';
const binDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri', 'bin');

const YTDLP = {
  url: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.11.23/yt-dlp.exe',
  sha256: '622ed48023cac1daa52a3bf3a6ac38f03514de214b5f0fa069389fd0f6d17e5c', // matches release SHA2-256SUMS
};
const MPV = {
  url: 'https://github.com/shinchiro/mpv-winbuild-cmake/releases/download/20261111/mpv-x86_64-20261111-git-bcde6b93cc.7z',
  sha256: 'f259b5fd4b5c395617c948a4fadcdf55bba1c5282fb7c13e88626b3f71072baf', // archive hash
  // hash of the extracted mpv.exe, so reruns can skip the 34 MB download
  exeSha256: '3ea89fe7a4284b25dff3c72e1bde83e27324c90cfc4a074fe679293d19ee7c85',
};

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const matches = (file, hash) => existsSync(file) && sha(readFileSync(file)) === hash;

async function download(url, hash) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (sha(buf) !== hash) throw new Error(`${url}: SHA-256 mismatch, refusing to write`);
  return buf;
}

mkdirSync(binDir, { recursive: true });
const ytOut = join(binDir, `yt-dlp-${TRIPLE}.exe`);
const mpvOut = join(binDir, `mpv-${TRIPLE}.exe`);

if (matches(ytOut, YTDLP.sha256)) console.log('yt-dlp: up to date');
else {
  writeFileSync(ytOut, await download(YTDLP.url, YTDLP.sha256));
  console.log('yt-dlp: downloaded and verified');
}

if (matches(mpvOut, MPV.exeSha256)) console.log('mpv: up to date');
else {
  const tmp = mkdtempSync(join(tmpdir(), 'kc-mpv-'));
  try {
    const archive = join(tmp, 'mpv.7z');
    writeFileSync(archive, await download(MPV.url, MPV.sha256));
    // Windows' bsdtar reads 7z; only mpv.exe is needed (statically linked).
    // Full path: on CI, PATH finds Git's GNU tar first, which cannot read 7z and treats "C:" as a host.
    execFileSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', archive, '-C', tmp, 'mpv.exe'], { stdio: 'inherit' });
    const exe = readFileSync(join(tmp, 'mpv.exe'));
    if (sha(exe) !== MPV.exeSha256) throw new Error(`extracted mpv.exe hash mismatch (got ${sha(exe)}), refusing to write`);
    writeFileSync(mpvOut, exe);
    console.log('mpv: downloaded, verified and extracted');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

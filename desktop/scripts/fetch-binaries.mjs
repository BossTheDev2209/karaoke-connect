// Downloads pinned mpv + yt-dlp (Tauri sidecars) and the ONNX Runtime DLLs (resources) into src-tauri/bin.
// Every file is SHA-256 verified before it is written; reruns are no-ops.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

// NuGet packages are zips. onnxruntime.dll must match the `api-24` feature of the `ort` crate.
const DLLS = [
  {
    name: 'onnxruntime.dll',
    url: 'https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime.directml/1.24.4/microsoft.ml.onnxruntime.directml.1.24.4.nupkg',
    sha256: '57e9f11b73437bef7a309496135d4c1f96b1a8e9ddba60013fa27bfc1d788681',
    entry: 'runtimes/win-x64/native/onnxruntime.dll',
    fileSha256: 'e7eedec6a6f26dc39dc948276a75ef6d2bee3fff944d874ceed0bbd3b97bff40',
  },
  {
    name: 'DirectML.dll',
    url: 'https://api.nuget.org/v3-flatcontainer/microsoft.ai.directml/1.15.4/microsoft.ai.directml.1.15.4.nupkg',
    sha256: '4e7cb7ddce8cf837a7a75dc029209b520ca0101470fcdf275c1f49736a3615b9',
    entry: 'bin/x64-win/DirectML.dll',
    fileSha256: '9c9e6d822561c6c41b90e6994b3e8857cf1d66dbfb1e0c4c799c7c89b4e92da1',
  },
];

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

/** Extracts one file from a verified archive; refuses to write it if its own hash is off. */
async function extract({ name, url, sha256, entry, fileSha256, out }) {
  if (matches(out, fileSha256)) return console.log(`${name}: up to date`);
  const tmp = mkdtempSync(join(tmpdir(), 'kc-bin-'));
  try {
    const archive = join(tmp, 'archive');
    writeFileSync(archive, await download(url, sha256));
    // Windows' bsdtar reads 7z and zip.
    // Full path: on CI, PATH finds Git's GNU tar first, which cannot read 7z and treats "C:" as a host.
    execFileSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', archive, '-C', tmp, entry], { stdio: 'inherit' });
    const file = readFileSync(join(tmp, entry));
    if (sha(file) !== fileSha256) throw new Error(`extracted ${name} hash mismatch (got ${sha(file)}), refusing to write`);
    writeFileSync(out, file);
    console.log(`${name}: downloaded, verified and extracted`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// only mpv.exe is needed (statically linked)
await extract({ name: 'mpv', url: MPV.url, sha256: MPV.sha256, entry: 'mpv.exe', fileSha256: MPV.exeSha256, out: mpvOut });
for (const dll of DLLS) await extract({ ...dll, out: join(binDir, dll.name) });

// onnxruntime.dll crashes on an msvcp140.dll older than 14.40, and many PCs have one or none. App-local copies win.
const CRT = ['msvcp140.dll', 'msvcp140_1.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'];
const vswhere = join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
const crtDirs = execFileSync(vswhere, ['-products', '*', '-find', 'VC\\Redist\\MSVC\\*\\x64\\Microsoft.VC*.CRT'], { encoding: 'utf8' })
  .split(/\r?\n/).filter(Boolean)
  .map((dir) => ({ dir, v: /MSVC\\(\d+)\.(\d+)/.exec(dir) }))
  .filter(({ v }) => v && Number(v[1]) === 14 && Number(v[2]) >= 40)
  .sort((a, b) => Number(b.v[2]) - Number(a.v[2]));
if (!crtDirs.length) throw new Error('no Visual C++ redistributable 14.40 or newer found: install the VS Build Tools C++ workload');
for (const f of CRT) copyFileSync(join(crtDirs[0].dir, f), join(binDir, f));
console.log(`VC++ runtime: copied from ${crtDirs[0].dir}`);

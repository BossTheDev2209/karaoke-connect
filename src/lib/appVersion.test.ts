import { describe, expect, it } from 'vitest';
import { entryOf, newerVersion } from './appVersion';

const page = (hash: string) => `<script type="module" crossorigin src="/assets/index-${hash}.js"></script>`;

describe('newerVersion', () => {
  const running = entryOf(page('Baot3-_B'));
  it('names a different release', async () => {
    expect(await newerVersion(running, async () => page('Cx9'))).toBe('/assets/index-Cx9.js');
  });
  it('is quiet for the same release, an unexpected page, a failed request and development', async () => {
    expect(await newerVersion(running, async () => page('Baot3-_B'))).toBeNull();
    expect(await newerVersion(running, async () => '<h1>Login</h1>')).toBeNull();
    expect(await newerVersion(running, async () => { throw new Error('offline'); })).toBeNull();
    expect(await newerVersion(entryOf('<script src="/src/main.tsx">'), async () => page('Cx9'))).toBeNull();
  });
});

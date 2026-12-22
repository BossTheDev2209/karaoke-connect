const ENTRY = /\/assets\/index-[\w-]+\.js/;

/** The entry script a built page loads. Its name changes with every release; there is none in development. */
export const entryOf = (html: string): string | null => html.match(ENTRY)?.[0] ?? null;

/** The release now on the server when it is not the running one, else null. */
export async function newerVersion(running: string | null, load: () => Promise<string>): Promise<string | null> {
  if (!running) return null;
  try {
    const live = entryOf(await load());
    return live && live !== running ? live : null;
  } catch {
    return null; // offline: asked again later
  }
}

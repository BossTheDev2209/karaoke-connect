/** One pending edit or active request per search field. */
export function createLiveSearch() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | undefined;
  const cancel = () => {
    clearTimeout(timer);
    request?.abort();
    request = undefined;
  };
  return {
    cancel,
    schedule(search: () => void) {
      cancel();
      timer = setTimeout(search, 600);
    },
    start() {
      cancel();
      request = new AbortController();
      return request.signal;
    },
  };
}

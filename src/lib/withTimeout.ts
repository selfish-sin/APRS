/**
 * 给一次网络请求设上限：网断得不干脆（合上电脑、换 Wi-Fi）时，请求可能一直没有回音，后面的同步就全停了。
 * 不用 AbortSignal.timeout / any：旧手机的浏览器和旧 macOS 的外壳没有它们。
 */
export async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>, outer?: AbortSignal): Promise<T> {
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  if (outer?.aborted) stop();
  outer?.addEventListener("abort", stop);
  const timer = setTimeout(stop, ms);
  try {
    return await run(ctrl.signal);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", stop);
  }
}

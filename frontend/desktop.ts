export const call = (op: string, p = {}) =>
  (window as any).__TAURI__.core.invoke("call", { op, p });
export const native = Boolean((window as any).__TAURI_INTERNALS__);
export const refreshJobs = () => window.dispatchEvent(new Event("inbox-refresh"));

const opening = new Set<string>();
export async function openJob(url: string) {
  if (opening.has(url)) return;
  opening.add(url);
  try {
    await call("open", { url });
    // The native command resolves as soon as macOS starts opening the URL.
    window.setTimeout(() => opening.delete(url), 600);
  } catch (error) {
    opening.delete(url);
    throw error;
  }
}

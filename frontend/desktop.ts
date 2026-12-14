export const call = (op: string, p = {}) =>
  (window as any).__TAURI__.core.invoke("call", { op, p });
export const native = Boolean((window as any).__TAURI_INTERNALS__);
export const refreshJobs = () => window.dispatchEvent(new Event("inbox-refresh"));

import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
const frame = document.querySelector("iframe");
const notice = document.querySelector("p");
const bridge = new AppBridge(null, { name: "Applyst Preview", version: "1.0.0" }, { serverTools: {} });
let request = 0;
async function call(params, initial = false) {
  const seq = ++request;
  const response = await fetch("/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!response.ok) throw Error(await response.text());
  const result = await response.json();
  const data = result._meta?.snapshot;
  if (data && seq === request) {
    const query = new URLSearchParams({ view: data.page });
    if (data.page === "candidates" && data.session) query.set("session", data.session);
    if (data.page === "log" && data.id) query.set("run", data.id);
    const url = "/?" + query;
    if (location.pathname + location.search !== url)
      history[initial ? "replaceState" : "pushState"](null, "", url);
    document.title =
      "Applyst · " +
      { jobs: "全部岗位", candidates: "候选", log: "执行任务" }[data.page] +
      (data.id ? " · " + (data.page === "log" ? data.id : data.session).slice(0, 6) : "");
  }
  return result;
}
bridge.oncalltool = (params) => call(params);
window.addEventListener("popstate", () => location.reload());
async function start() {
  const query = new URLSearchParams(location.search);
  const run = query.get("session") || query.get("run");
  const page = query.get("view") || (run ? "candidates" : "jobs");
  const name =
    { log: "show_delivery", candidates: "show_candidates", jobs: "show_jobs" }[page] || "show_jobs";
  let initial = await call({ name, arguments: run && name !== "show_jobs" ? { run } : {} }, true);
  if (!query.has("view") && initial._meta?.snapshot?.task)
    initial = await call({ name: "show_delivery", arguments: { run } }, true);
  if (initial.isError) throw Error(initial.content[0].text);
  bridge.oninitialized = async () => {
    await bridge.sendToolInput({ arguments: {} });
    await bridge.sendToolResult(initial);
    notice.hidden = true;
    frame.hidden = false;
  };
  await bridge.connect(new PostMessageTransport(frame.contentWindow, frame.contentWindow));
  frame.src = { jobs: "/jobs", log: "/log", candidates: "/widget" }[initial._meta.snapshot.page];
}
start().catch((e) => (notice.textContent = String(e)));

const msg = document.querySelector("p");
async function update() {
  const s = await chrome.storage.local.get(["status", "running", "token", "detailLog"]);
  const log = document.querySelector("#log");
  log.replaceChildren(...(s.detailLog || []).map(entry => {
    const row = document.createElement("div");
    const time = document.createElement("small");
    time.textContent = [new Date(entry.start).toLocaleString("zh-CN"),
      entry.batch ? "批量" : "普通", entry.elapsed + " ms"].join(" · ");
    row.append(time, [entry.http && "HTTP " + entry.http, entry.redirected && "已跳转",
      entry.result, entry.missing.length && "页面缺少 " + entry.missing.join("、"),
      entry.failure].filter(Boolean).join(" · "));
    return row;
  }));
  if (!log.childElementCount) log.textContent = "暂无补采记录";
  msg.textContent =
    (s.running ? "执行中 · " : "") +
    (s.status || (s.token ? "已配对" : "尚未连接"));
}
document.querySelector("button").onclick = async () => {
  await chrome.runtime.sendMessage({
    op: "pair",
    token: document.querySelector("input").value.trim(),
  });
  update();
};
chrome.storage.onChanged.addListener(update);
update();

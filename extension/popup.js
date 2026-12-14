const msg = document.querySelector("p");
async function update() {
  const s = await chrome.storage.local.get(["status", "running", "token"]);
  msg.textContent =
    (s.running ? "执行中 · " : "") +
    (s.status || (s.token ? "已配对" : "尚未连接"));
}
document.querySelectorAll("button").forEach(
  (b, i) =>
    (b.onclick = async () => {
      if (i === 1 && !document.querySelector("[type=checkbox]").checked) {
        msg.textContent = "请先核对账号和打招呼设置";
        return;
      }
      await chrome.runtime.sendMessage({
        op: ["pair", "start", "stop"][i],
        token: document.querySelector("input").value.trim(),
      });
      update();
    }),
);
chrome.storage.onChanged.addListener(update);
update();

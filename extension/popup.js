const msg = document.querySelector("p");
async function update() {
  const s = await chrome.storage.local.get(["status", "running", "token"]);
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

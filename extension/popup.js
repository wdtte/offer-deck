const $ = selector => document.querySelector(selector);
const msg = $("#status");
const promptField = $("#prompt");
const generate = $("#generate");
const notice = $("#notice");
const result = $("#result");
let token, preset;

async function request(op, data = {}) {
  const response = await fetch("http://127.0.0.1:17639/" + op, {
    method: "POST",
    headers: { "X-Token": token, "X-Applyst-Version": chrome.runtime.getManifest().version },
    body: JSON.stringify(data),
    redirect: "error",
    signal: AbortSignal.timeout(op === "greeting" ? 100000 : 7000),
  }).catch(error => {
    throw Error(error.name === "TimeoutError" ? "请求超时，请稍后重试" : "无法连接，请先打开 Applyst");
  });
  if (response.status === 403) throw Error("请检查配对码并确认 App 已更新");
  const payload = await response.json();
  if (!response.ok) throw Error(payload?.error || "请求失败，请重试");
  return payload;
}

function refreshControls() {
  generate.disabled = promptField.disabled || !promptField.value.trim();
  $("#reset").disabled = promptField.disabled || promptField.value === preset;
}

async function loadPrompt(current) {
  token = current;
  $("#reset").textContent = "恢复预设";
  generate.textContent = "生成打招呼文案";
  $("#pairing").open = !token;
  $("#draft").hidden = true;
  result.value = promptField.value = "";
  promptField.disabled = true;
  promptField.placeholder = token ? "正在读取 App 预设…" : "请先连接 Applyst";
  notice.textContent = "";
  refreshControls();
  if (!token) return;
  try {
    const data = await request("greeting_prompt");
    if (current !== token) return;
    if (!data?.prompt) throw Error("请更新 Applyst 后重试");
    promptField.value = preset = data.prompt;
    promptField.placeholder = "输入打招呼提示词";
    promptField.disabled = false;
    refreshControls();
  } catch (error) {
    if (current !== token) return;
    promptField.placeholder = "未读取到预设";
    notice.textContent = error.message;
    $("#reset").textContent = "重新读取";
    $("#reset").disabled = false;
  }
}

promptField.oninput = refreshControls;
$("#reset").onclick = () => {
  if (promptField.disabled) return loadPrompt(token);
  promptField.value = preset;
  refreshControls();
};
generate.onclick = async () => {
  if (generate.disabled) return;
  const current = token;
  promptField.disabled = true;
  refreshControls();
  generate.textContent = "正在生成…";
  notice.textContent = "";
  $("#copy").textContent = "复制";
  try {
    const data = await request("greeting", { prompt: promptField.value.trim() });
    if (current !== token) return;
    if (!data?.text?.trim()) throw Error("模型未返回文案，请重试");
    result.value = data.text.trim();
    $("#draft").hidden = false;
  } catch (error) {
    if (current === token) notice.textContent = error.message;
  } finally {
    if (current === token) {
      promptField.disabled = false;
      generate.textContent = result.value ? "重新生成" : "生成打招呼文案";
      refreshControls();
    }
  }
};
$("#copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(result.value);
    $("#copy").textContent = "已复制";
  } catch {
    result.select();
    $("#copy").textContent = "请手动复制";
  }
};
async function update() {
  const s = await chrome.storage.local.get(["status", "running", "token", "detailLog"]);
  if (token !== (s.token || "")) await loadPrompt(s.token || "");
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
$("#connect").onclick = async () => {
  await chrome.runtime.sendMessage({
    op: "pair",
    token: document.querySelector("input").value.trim(),
  });
  update();
};
chrome.storage.onChanged.addListener(update);
update();

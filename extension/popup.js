const $ = selector => document.querySelector(selector);
const msg = $("#status");
const promptField = $("#prompt");
const generate = $("#generate");
const notice = $("#notice");
const result = $("#result");
let token, preset, selected;

async function currentJob() {
  const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
  const url = new URL(tab?.url || "about:blank");
  const key = url.origin === "https://www.zhipin.com" &&
    url.pathname.match(/^\/job_detail\/([\w-]+)\.html$/)?.[1];
  if (!key) throw Error("请在 BOSS 直聘的岗位详情页打开扩展");
  const job = await chrome.tabs.sendMessage(tab.id, {renderedDetail: url.href}, {frameId:0})
    .catch(() => { throw Error("请刷新岗位详情页后重新打开扩展"); });
  if (job?.blocked) throw Error("请检查登录或验证状态，重新打开岗位详情页");
  if (job?.key !== key || !job.title?.trim() || !job.description?.trim() ||
      /(?:…|\.{3})$/.test(job.description.trim()))
    throw Error("未读取到完整岗位详情，请等待页面加载或刷新后重试");
  return {tabId:tab.id, key, title:job.title.trim(), company:job.company?.trim() || "",
    description:job.description.trim()};
}

async function readJob() {
  let timer;
  try {
    return await Promise.race([currentJob(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("读取岗位超时，请刷新页面")), 4000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function verifyJob() {
  const job = await readJob();
  if (job.tabId !== selected.tabId || job.key !== selected.key || job.title !== selected.title ||
      job.company !== selected.company || job.description !== selected.description)
    throw Error("岗位信息已变化，请重新打开扩展");
  return job;
}

async function request(op, data = {}) {
  const response = await fetch("http://127.0.0.1:17639/" + op, {
    method: "POST",
    headers: { "X-Token": token, "X-Applyst-Version": chrome.runtime.getManifest().version },
    body: JSON.stringify(data),
    redirect: "error",
    signal: AbortSignal.timeout(op === "greeting" ? 50000 : 7000),
  }).catch(error => {
    throw Error(error.name === "TimeoutError" ? "请求超时，请检查 App 和模型服务后重试" : "无法连接，请先打开 Applyst");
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
  selected = null;
  $("#job").textContent = "";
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
    const job = await readJob();
    if (current !== token) return;
    $("#job").textContent = [job.title, job.company].filter(Boolean).join(" · ") + " · JD " + job.description.length + " 字";
    const data = await request("greeting_prompt");
    if (current !== token) return;
    if (!data?.prompt || !data.requiresJob) throw Error("请更新 Applyst 后重试");
    selected = job;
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
  generate.textContent = "正在核对岗位…";
  let timer;
  notice.textContent = "";
  $("#copy").textContent = "复制";
  try {
    const {title, company, description} = await verifyJob();
    if (current !== token) return;
    let seconds = 0;
    generate.textContent = "正在生成…";
    timer = setInterval(() => {
      if (current === token) generate.textContent = "正在生成 · " + (++seconds) + " 秒";
    }, 1000);
    const data = await request("greeting", { prompt: promptField.value.trim(), job:{title, company, description} });
    if (current !== token) return;
    await verifyJob();
    if (current !== token) return;
    if (!data?.text?.trim()) throw Error("模型未返回文案，请重试");
    result.value = data.text.trim();
    $("#draft").hidden = false;
  } catch (error) {
    if (current === token) notice.textContent = error.message;
  } finally {
    clearInterval(timer);
    if (current === token) {
      promptField.disabled = false;
      generate.textContent = result.value ? "重新生成" : "生成打招呼文案";
      refreshControls();
    }
  }
};
$("#copy").onclick = async () => {
  try {
    await verifyJob();
  } catch (error) {
    $("#draft").hidden = true;
    notice.textContent = error.message;
    return;
  }
  try {
    await navigator.clipboard.writeText(result.value);
    $("#copy").textContent = "已复制";
  } catch {
    result.select();
    $("#copy").textContent = "请手动复制";
  }
};
$("#contacts").onclick = async () => {
  $("#contacts").disabled = true;
  await chrome.runtime.sendMessage({op:"checkContacts"});
  await update();
};
async function update() {
  const {contactProgress} = await chrome.storage.local.get("contactProgress");
  $("#contactProgress").textContent = contactProgress?.label || "";
  const s = await chrome.storage.local.get(["status", "running", "token", "detailLog"]);
  $("#contacts").disabled = !s.token || Date.now() < contactProgress?.until;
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

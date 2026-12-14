const $ = (q) => document.querySelector(q),
  api = (op, p = {}) => window.__TAURI__.core.invoke("call", { op, p });
if (window.__TAURI_INTERNALS__)
  document.documentElement.classList.add("native-window");
const labels = {
  all: "全部岗位",
  new: "待处理",
  draft: "待确认",
  queued: "待投递",
  sending: "投递中",
  sent: "已投递",
  contacted: "已沟通",
  review: "待核实",
  skipped: "已跳过",
  ignored: "已忽略",
};
const captions = {
  all: "集中查看、筛选并推进所有求职机会",
  new: "刚刚采集，等待查看与判断的岗位",
  draft: "文案已起草，确认后即可进入投递队列",
  queued: "逐条打开岗位核对文案和附件，点击正式投递后才会发送",
  contacted: "平台已显示沟通记录，不再重复投递",
  sending: "扩展正在与招聘者发起沟通",
  sent: "已经完成沟通的岗位记录",
  review: "发送结果不确定，需要回到网页核实",
  skipped: "暂时跳过、可以稍后重新处理",
  ignored: "不再关注的岗位机会",
};
const navIcons = {
  all: '<svg viewBox="0 0 16 16" fill="none"><rect x="2" y="2" width="5" height="5" rx="1.3" stroke="currentColor" stroke-width="1.35"/><rect x="9" y="2" width="5" height="5" rx="1.3" stroke="currentColor" stroke-width="1.35"/><rect x="2" y="9" width="5" height="5" rx="1.3" stroke="currentColor" stroke-width="1.35"/><rect x="9" y="9" width="5" height="5" rx="1.3" stroke="currentColor" stroke-width="1.35"/></svg>',
  new: '<svg viewBox="0 0 16 16" fill="none"><path d="M8 2.2v11.6M2.2 8h11.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  draft:
    '<svg viewBox="0 0 16 16" fill="none"><path d="M3 12.8l.5-2.7 7.7-7.7 2.4 2.4-7.7 7.7-2.9.3Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/></svg>',
  queued:
    '<svg viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.35"/><path d="M8 4.7v3.6l2.4 1.4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  sending:
    '<svg viewBox="0 0 16 16" fill="none"><path d="m2.5 8.4 10.9-5-3.8 9.3-2.1-3-5-.8Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/></svg>',
  sent: '<svg viewBox="0 0 16 16" fill="none"><path d="m3 8 3.1 3.1L13 4.8" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  review:
    '<svg viewBox="0 0 16 16" fill="none"><path d="M8 2.2 14 13H2L8 2.2Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/><path d="M8 6v3.2M8 11.4v.1" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/></svg>',
  skipped:
    '<svg viewBox="0 0 16 16" fill="none"><path d="m3.2 4.2 5 3.8-5 3.8V4.2ZM9.6 4.2l3.2 3.8-3.2 3.8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  ignored:
    '<svg viewBox="0 0 16 16" fill="none"><path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"/></svg>',
};
const esc = (x) =>
  String(x ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const escAttr = (x) => esc(x).replaceAll('"', "&quot;");
let rows = [],
  folder = "all",
  timer;
const drawer = $("#drawer"),
  prefs = $("#prefs");
function notice(msg) {
  const o = $("output") || document.createElement("output");
  (document.querySelector("dialog[open]") || document.body).append(o);
  o.textContent = msg;
  o.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (o.hidden = true), 4000);
}
window.onunhandledrejection = (e) => {
  const message =
    e.reason?.message || (typeof e.reason === "string" ? e.reason : "");
  if (message && message !== "null") notice(message);
};
function draw() {
  const counts = Object.fromEntries(
    Object.keys(labels).map((key) => [
      key,
      rows.filter((r) => key === "all" || r.status === key).length,
    ]),
  );
  $("nav").innerHTML = Object.entries(labels)
    .map(
      ([k, v]) =>
        '<button type="button" data-folder="' +
        k +
        '" class="' +
        (folder === k ? "active" : "") +
        '" aria-current="' +
        (folder === k ? "page" : "false") +
        '"><span class="nav-icon" aria-hidden="true">' +
        (navIcons[k] || navIcons.sent) +
        '</span><span class="nav-label">' +
        v +
        '</span><span class="nav-count">' +
        counts[k] +
        "</span></button>",
    )
    .join("");
  $("h1").textContent = labels[folder];
  $("#view-caption").textContent = folder==="all"&&rows.length ? "已采集 JD "+rows.filter(r=>r.description?.trim()).length+" / "+rows.length+"　·　浏览 BOSS 时自动补齐" : captions[folder];
  const q = $("#search").value.trim().toLowerCase();
  const visible = rows.filter(
    (r) =>
      (folder === "all" || r.status === folder) &&
      [r.title, r.company, r.location, r.experience]
        .join(" ")
        .toLowerCase()
        .includes(q),
  );
  $("#outbox").textContent = "待投递 · " + counts.queued;
  $("#view-count").textContent = visible.length;
  $("#stat-total").textContent = rows.length;
  $("#stat-pending").textContent = rows.filter((r) =>
    ["new", "draft", "review"].includes(r.status),
  ).length;
  const sentCount = rows.filter((r) => r.status === "sent").length;
  $("#stat-sent").textContent = sentCount;
  $("#stat-progress").style.width = rows.length
    ? `${sentCount ? Math.max(4, Math.round((sentCount / rows.length) * 100)) : 0}%`
    : "0%";
  $("#jobs").innerHTML =
    visible
      .map(
        (r) =>
          '<button type="button" class="row" data-id="' +
          r.id +
          '" aria-label="查看岗位：' +
          escAttr(r.title) +
          '"><span><b>' +
          esc(r.title) +
          "</b><small>" +
          esc(r.company) +
          "</small></span><span>" +
          esc(r.location) +
          "</span><span>" +
          esc(r.experience || "不限") +
          "</span><span>" +
          esc(r.salary) +
          '</span><em class="' +
          r.status +
          '">' +
          (r.authorized && r.status === "queued"
            ? "已授权"
            : labels[r.status]) +
          "</em><small>" +
          new Date(r.date.replace(" ", "T") + "Z").toLocaleDateString("zh-CN") +
          "</small></button>",
      )
      .join("") ||
    '<div class="empty"><span class="empty-icon" aria-hidden="true"><svg viewBox="0 0 28 28" fill="none"><path d="M6.3 10h15.4v11H6.3zM10.4 10V8.2c0-.9.7-1.6 1.6-1.6h4c.9 0 1.6.7 1.6 1.6V10M6.8 13.6c4.4 3.1 10 3.1 14.4 0" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></span><strong>' +
      (rows.length ? "暂无匹配的岗位" : "等待采集岗位") +
      "</strong><span>" +
      (rows.length
        ? "试试其他分类或关键词"
        : "在偏好设置中复制配对码，连接扩展后浏览 BOSS 直聘。") +
      "</span></div>";
}
async function load(force = false) {
  const next = await api("list");
  if (force || JSON.stringify(next) !== JSON.stringify(rows)) {
    rows = next;
    draw();
  }
}
$("nav").onclick = (e) => {
  const button = e.target.closest("button");
  if (!button) return;
  folder = button.dataset.folder;
  draw();
};
$("#search").oninput = draw;
$("#refresh").onclick = async () => {
  const button = $("#refresh");
  button.classList.add("is-loading");
  button.disabled = true;
  try {
    await load(true);
  } finally {
    button.classList.remove("is-loading");
    button.disabled = false;
  }
};
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    $("#search").focus();
  }
});
$("#outbox").onclick = () => {
  folder = "queued";
  $("#search").value = "";
  draw();
};
let config = {};
function showResume() {
  const d = $("#preview");
  d.hidden = !config.image;
  d.querySelector("summary").textContent = "预览长图 · " + config.filename;
  d.querySelector("img").src = config.image
    ? "data:image/jpeg;base64," + config.image
    : "";
  $("#resume").value = config.resume;
}
$("#pdf").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 20 * 1024 * 1024) return notice("请选择 20 MB 以内的 PDF");
  const done = $("#done");
  done.disabled = true;
  e.target.disabled = true;
  done.textContent = "正在拼接…";
  try {
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject("无法读取文件");
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.readAsDataURL(file);
    });
    const result = await api("pdf", { data });
    Object.assign(config, {
      resume: result.text,
      image: result.image,
      filename: file.name,
    });
    showResume();
    $("#preview").open = true;
    notice(result.pages + " 页已合成一张图片，请保存设置");
  } finally {
    done.disabled = false;
    e.target.disabled = false;
    done.textContent = "保存设置";
  }
};
$("#remove").onclick = () => {
  Object.assign(config, { resume: "", image: "", filename: "" });
  $("#pdf").value = "";
  showResume();
};
$("#settings").onclick = async () => {
  if ($("#done").disabled) return notice("请等待 PDF 处理完成");
  const i = await api("info");
  config = await api("settings");
  for (const k of ["base", "model"]) $("#" + k).value = config[k];
  $("#pdf").value = "";
  $("#secret").value = "";
  $("#preview").open = false;
  showResume();
  $("#token").value = i.key;
  $("#path").textContent = i.path;
  $("#profile").value = localStorage.profile || "";
  prefs.showModal();
  prefs.scrollTop = 0;
};
$("#done").onclick = async () => {
  await api("configure", {
    ...config,
    base: $("#base").value,
    key: $("#secret").value,
    model: $("#model").value,
    resume: $("#resume").value,
  });
  localStorage.profile = $("#profile").value;
  prefs.close();
  notice("设置已保存");
};
prefs.onclose = () => {
  $("#secret").value = "";
};
$("#copy-token").onclick = async () => {
  await api("copy", { text: $("#token").value });
  notice("配对码已复制");
};
$("#jobs").onclick = (e) => {
  const b = e.target.closest("button");
  if (b) openJob(rows.find((r) => r.id == b.dataset.id));
};
async function openJob(r) {
  const opts = await api("settings");
  const queued = r.status === "queued";
  const image = r.task
    ? r.attachment
      ? await api("preview", { id: r.task })
      : ""
    : opts.image;
  const filename = r.task ? r.attachment : opts.filename;
  const photo = image
    ? '<details class="photo"><summary>查看图片简历 · ' +
      esc(filename) +
      '</summary><img alt="简历" src="data:image/jpeg;base64,' +
      image +
      '"></details>'
    : "";

  const edit = ["new", "draft"].includes(r.status);
  const btn = (op, label, primary = false) =>
    '<button data-op="' +
    op +
    '" class="' +
    (primary ? "primary" : "") +
    '">' +
    label +
    "</button>";
  drawer.innerHTML =
    '<div class="bar"><em>' +
    labels[r.status] +
    "</em>" +
    btn("close", "关闭 ×") +
    '</div><div class="drawer-title-row"><h1>' +
    esc(r.title) +
    '</h1><button type="button" class="external-link" data-op="open" aria-label="在默认浏览器打开岗位"><svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M7 4h-2.4C3.7 4 3 4.7 3 5.6v7.8c0 .9.7 1.6 1.6 1.6h7.8c.9 0 1.6-.7 1.6-1.6V11M10 3h5v5M15 3 8.2 9.8" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div><p>' +
    esc(
      [r.company, r.location, r.experience, r.salary]
        .filter(Boolean)
        .join("　"),
    ) +
    "</p><p>" +
    (r.contacted || r.status === "sent"
      ? "已沟通"
      : r.contacted === 0
        ? "页面显示可发起沟通"
        : "沟通状态未知，执行前将再次核对") +
    '</p><div class="job-description"><h3>岗位详情</h3><pre>' +
    esc(r.description || "等待扩展自动补全。也可点击标题旁的链接打开原岗位。") +
    '</pre></div><div class="bar"><h3>打招呼文案</h3>' +
    (edit ? btn("ai", "✧ AI 生成") : "") +
    "</div><textarea " +
    (edit ? "" : "readonly") +
    ' placeholder="写一段自我介绍，或让 AI 起草"></textarea><div class="bar">' +
    (edit
      ? btn("ignore", "忽略") +
        btn("save", "保存草稿") +
        (r.ready
          ? btn("confirm", "加入待投递", true)
          : "<small>请浏览原岗位详情补全招聘者</small>")
      : {
          ignored: btn("restore", "恢复"),
          queued: btn("cancel", "撤回到草稿"),
          review:
            btn("cancel", "核实未发送，退回草稿") + btn("sent", "核实已发送"),
        }[r.status] || "") +
    "</div><p>" +
    esc(r.result) +
    "</p>" +
    (edit && image
      ? '<label class="check"><input type="checkbox" id="attach">打招呼后发送图片简历（1 张）</label>' +
        photo
      : r.task
        ? photo
        : "") +
    (queued
      ? r.authorized
        ? "<p>已授权，等待扩展领取。90 秒内未领取将自动失效。</p>"
        : '<section class="verify"><h3>核对本次投递</h3><p>' +
          esc(r.company + " · " + r.title) +
          "</p><p>仅发送上方文案" +
          (image ? "和一张简历长图" : "，无附件") +
          '。点击后扩展会真实发起沟通。</p><label class="check"><input type="checkbox" id="checked">已核对当前 BOSS 账号，并关闭平台自动招呼</label>' +
          btn("authorize", "正式投递这个岗位", true) +
          "</section>"
      : "") +
    '<div class="bar"><h3>JD 分析</h3>' +
    btn("analysis", "✧ 分析匹配度") +
    '</div><pre id="analysis">' +
    esc(r.analysis || "结合简历评估匹配度、能力缺口与面试准备方向。") +
    "</pre>";

  const field = $("#drawer textarea");
  const send = $('[data-op="authorize"]');
  if (send) {
    send.disabled = true;
    $("#checked").onchange = (e) => (send.disabled = !e.target.checked);
  }

  field.value = r.confirmed ?? r.body;
  if (!drawer.open) drawer.showModal();
  drawer.scrollTop = 0;
  const dirty = () => edit && field.value !== r.body;
  drawer.oncancel = (e) => {
    if (dirty() && !confirm("放弃未保存的修改？")) e.preventDefault();
  };
  drawer.onclick = async (e) => {
    const b = e.target.closest?.("button[data-op]");
    if (!b) return;
    const op = b.dataset.op;
    if (op === "close") {
      drawer.requestClose();
      return;
    }
    if (op === "open") {
      await api("open", { url: r.url });
      return;
    }
    const p = { id: r.id, body: field.value.trim() };
    if (op === "authorize") {
      if (!$("#checked").checked) return;
      b.disabled = true;
      try {
        await api("authorize", { id: r.task });
        drawer.close();
        await load(true);
        notice("仅已授权该岗位，等待扩展领取");
      } finally {
        b.disabled = false;
      }
      return;
    }
    if (op === "ai" || op === "analysis") {
      const label = b.textContent,
        target = $("#analysis");
      b.disabled = true;
      b.textContent = "生成中…";
      if (op === "ai") field.readOnly = true;
      try {
        const result = await api(op, {
          id: r.id,
          profile: localStorage.profile || "",
        });
        if (op === "ai") field.value = result;
        else target.textContent = result;
      } finally {
        if (op === "ai") field.readOnly = false;
        b.disabled = false;
        b.textContent = label;
      }
      return;
    }
    p.attach = !!$("#attach")?.checked;
    if (edit && op !== "ignore" && !p.body) return notice("请填写打招呼文案");
    if (edit && dirty()) await api("save", p);
    if (op !== "save" || !dirty()) await api(op, p);
    drawer.close();
    await load(true);
    notice(
      op === "confirm" ? "已加入待投递，请在 App 核对后正式投递" : "已保存",
    );
  };
}
load(true);
setInterval(() => load(), 4000);

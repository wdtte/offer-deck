const $ = (q) => document.querySelector(q),
  api = (op, p = {}) => window.__TAURI__.core.invoke("call", { op, p });
const labels = {
  all: "全部岗位",
  new: "待处理",
  draft: "待确认",
  queued: "待投递",
  sending: "投递中",
  sent: "已投递",
  review: "待核实",
  skipped: "已跳过",
  ignored: "已忽略",
};
const esc = (x) =>
  String(x ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
let rows = [],
  folder = "all",
  timer;
const drawer = $("#drawer"),
  prefs = $("#prefs");
function notice(msg) {
  const o = $("output");
  (document.querySelector("dialog[open]") || document.body).append(o);
  o.textContent = msg;
  o.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (o.hidden = true), 4000);
}
window.onunhandledrejection = (e) => notice(String(e.reason));
function draw() {
  $("nav").innerHTML = Object.entries(labels)
    .map(
      ([k, v]) =>
        '<button data-folder="' +
        k +
        '" class="' +
        (folder === k ? "active" : "") +
        '">' +
        v +
        "<span>" +
        rows.filter((r) => k === "all" || r.status === k).length +
        "</span></button>",
    )
    .join("");
  $("h1").textContent = labels[folder];
  const q = $("#search").value.trim().toLowerCase();
  const visible = rows.filter(
    (r) =>
      (folder === "all" || r.status === folder) &&
      [r.title, r.company, r.location].join(" ").toLowerCase().includes(q),
  );
  $("section").innerHTML =
    visible
      .map(
        (r) =>
          '<button class="row" data-id="' +
          r.id +
          '"><span><b>' +
          esc(r.title) +
          "</b><small>" +
          esc(r.company) +
          "</small></span><span>" +
          esc(r.location) +
          "</span><span>" +
          esc(r.salary) +
          '</span><em class="' +
          r.status +
          '">' +
          labels[r.status] +
          "</em><small>" +
          new Date(r.date.replace(" ", "T") + "Z").toLocaleDateString("zh-CN") +
          "</small></button>",
      )
      .join("") ||
    '<div class="empty"><strong>' +
      (rows.length ? "暂无匹配的岗位" : "等待采集岗位") +
      "</strong>" +
      (rows.length
        ? "试试其他分类或关键词"
        : "在偏好设置中复制配对码，连接扩展后浏览 BOSS 直聘。") +
      "</div>";
}
async function load(force = false) {
  const next = await api("list");
  if (force || JSON.stringify(next) !== JSON.stringify(rows)) {
    rows = next;
    draw();
  }
}
$("nav").onclick = (e) => {
  folder = e.target.closest("button").dataset.folder;
  draw();
};
$("#search").oninput = draw;
$("#refresh").onclick = () => load(true);
$("#settings").onclick = async () => {
  const i = await api("info");
  $("#token").value = i.key;
  $("#path").textContent = i.path;
  $("#profile").value = localStorage.profile || "";
  prefs.showModal();
};
$("#done").onclick = () => {
  localStorage.profile = $("#profile").value;
  prefs.close();
};
$("section").onclick = (e) => {
  const b = e.target.closest("button");
  if (b) openJob(rows.find((r) => r.id == b.dataset.id));
};
function openJob(r) {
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
    "</div><h1>" +
    esc(r.title) +
    "</h1><p>" +
    esc([r.company, r.location, r.salary].filter(Boolean).join("　")) +
    '</p><input readonly value="' +
    esc(r.url).replaceAll('"', "&quot;") +
    '"><div class="bar"><h3>打招呼文案</h3>' +
    (edit ? btn("ai", "✧ AI 生成") : "") +
    "</div><textarea " +
    (edit ? "" : "readonly") +
    ' placeholder="写一段自我介绍，或让 AI 起草"></textarea><div class="bar">' +
    (edit
      ? btn("ignore", "忽略") +
        btn("save", "保存草稿") +
        (r.ready
          ? btn("confirm", "确认投递", true)
          : "<small>请浏览原岗位详情补全招聘者</small>")
      : {
          ignored: btn("restore", "恢复"),
          queued: btn("cancel", "撤销确认"),
          review:
            btn("cancel", "核实未发送，退回草稿") + btn("sent", "核实已发送"),
        }[r.status] || "") +
    "</div><p>" +
    esc(r.result) +
    "</p><h3>岗位详情</h3><pre>" +
    esc(r.description || "请在 Chrome 打开岗位详情以采集完整描述。") +
    "</pre>";
  const field = $("#drawer textarea");
  field.value = r.confirmed ?? r.body;
  if (!drawer.open) drawer.showModal();
  drawer.scrollTop = 0;
  const dirty = () => edit && field.value !== r.body;
  drawer.oncancel = (e) => {
    if (dirty() && !confirm("放弃未保存的修改？")) e.preventDefault();
  };
  drawer.onclick = async (e) => {
    const b = e.target,
      op = b.dataset.op;
    if (!op) return;
    if (op === "close") {
      drawer.requestClose();
      return;
    }
    const p = { id: r.id, body: field.value.trim() };
    if (op === "ai") {
      if (!localStorage.profile) return notice("请先在偏好设置填写个人简介");
      b.disabled = true;
      b.textContent = "生成中…";
      field.readOnly = true;
      try {
        field.value = await api("ai", {
          profile: localStorage.profile,
          title: r.title,
          company: r.company,
          jd: r.description,
        });
      } finally {
        field.readOnly = false;
        b.disabled = false;
        b.textContent = "✧ AI 生成";
      }
      return;
    }
    if (edit && op !== "ignore" && !p.body) return notice("请填写打招呼文案");
    if (edit && dirty()) await api("save", p);
    if (op !== "save" || !dirty()) await api(op, p);
    drawer.close();
    await load(true);
    notice(op === "confirm" ? "已加入投递队列" : "已保存");
  };
}
load(true);
setInterval(() => load(), 4000);

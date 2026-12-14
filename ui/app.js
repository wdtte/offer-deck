const $ = (q) => document.querySelector(q),
  api = (op, p = {}) => window.__TAURI__.core.invoke("call", { op, p });
if (window.__TAURI_INTERNALS__)
  document.documentElement.classList.add("native-window");
const labels = {
  all: "全部岗位",
  applied: "手动已投", replied: "已回复", rejected: "已拒绝",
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
  applied: "手动记录已投递", replied: "已收到回复", rejected: "手动记录的拒绝结果",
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
const esc = (x) =>
  String(x ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const escAttr = (x) => esc(x).replaceAll('"', "&quot;");
let snapshot, revision, sequence = 0,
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
const logos = new Map();
function avatar(r) {
  const initial = Array.from(r.company?.trim() || "职")[0];
  return '<span aria-hidden="true" class="company-avatar" data-logo="' +
    (Number(r.logo) || 0) + '">' + esc(initial) + '</span>';
}
const logoObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const el = entry.target;
    logoObserver.unobserve(el);
    const id = Number(el.dataset.logo);
    if (!logos.has(id)) {
      const pending = api("logo", { id }).catch(() => null);
      logos.set(id, pending);
      pending.then(src => {
        if (!src) setTimeout(() => logos.delete(id), 60000);
      });
    }
    logos.get(id).then(src => {
      if (!src || !el.isConnected) return;
      const img = new Image();
      img.alt = "";
      img.onload = () => el.replaceChildren(img);
      img.src = src;
    });
  }
});
function observeLogos(root) {
  root.querySelectorAll('.company-avatar:not([data-logo="0"])').forEach(el => logoObserver.observe(el));
}
let page = 1, filterKey;
function setSidebar(compact) {
  $(".app-shell").classList.toggle("compact", compact);
  const toggle = $("#collapse");
  toggle.title = compact ? "展开侧栏" : "折叠侧栏";
  toggle.setAttribute("aria-label", toggle.title);
  toggle.setAttribute("aria-expanded", String(!compact));
  localStorage.setItem("compact", String(compact));
}
setSidebar(localStorage.getItem("compact") === "true");
$("#collapse").onclick = () => setSidebar(!$(".app-shell").classList.contains("compact"));
function goPage(n) {
  page = n;
  load(true);
  $(".list-card").scrollTop = 0;
}
$("#prev").onclick = () => goPage(page - 1);
$("#next").onclick = () => goPage(page + 1);
$("#size").onchange = () => goPage(1);
$("#pages").onchange = () => goPage(Number($("#pages").value));
let filters = {location:"",experience:"",detail:""};
const marked = new Set();
let ignoring = false;
function markJobs(ids, checked) {
  if (ignoring) return;
  for (const id of ids) checked ? marked.add(id) : marked.delete(id);
  draw();
}
async function ignoreMarked() {
  if (ignoring || !marked.size) return;
  const ids = [...marked];
  ignoring = true;
  draw();
  try {
    const changed = await api("ignore_many", {ids});
    marked.clear();
    await load(true);
    notice("已忽略 " + changed + " 个岗位" + (changed < ids.length ? "，跳过 " + (ids.length-changed) + " 个状态已变化的岗位" : "，可在「已忽略」中恢复"));
  } finally {
    ignoring = false;
    draw();
  }
}
function detailState(row) {
  return row.unavailable ? "不可访问" : needsDetail(row) ? "待补采" : "已补齐";
}
function query() {
  return {folder, filters, q: $("#search").value.trim(), page, size:Number($("#size").value)};
}
function draw() {
  if (!snapshot) return;
  logoObserver.disconnect();
  const {jobs, count, size, options} = snapshot;
  const counts = Object.fromEntries(Object.keys(labels).map(k=>[k,snapshot.counts[k] || 0]));
  $("h1").textContent = labels[folder];
  $("#view-caption").textContent = folder==="all" && counts.all ? "已采集 JD "+snapshot.jd+" / "+counts.all : captions[folder];
  const total = Math.max(1, Math.ceil(count / size));
  const start = (page - 1) * size;
  $("#pager").hidden = !count;
  $("#range").textContent = `${start+1}–${Math.min(start+size,count)} / ${count} 条`;
  const pages = $("#pages");
  if (pages.options.length !== total) {
    pages.replaceChildren(...Array.from({length:total}, (_,i) =>
      new Option(`第 ${i+1} / ${total} 页`, String(i+1))));
  }
  pages.value = String(page);
  $("#prev").disabled = page === 1;
  $("#next").disabled = page === total;
  batchButton();
  $("#outbox").textContent = "待投递 · " + counts.queued;
  $("#view-count").textContent = count;
  $("#stat-total").textContent = snapshot.total;
  $("#stat-pending").textContent = counts.new+counts.draft+counts.review;
  $("#stat-sent").textContent = counts.sent;
  $("#stat-progress").style.width = counts.sent ? Math.max(4,Math.round(100*counts.sent/snapshot.total))+"%" : "0%";
  const eligible = new Set(jobs.filter(r=>["new","draft"].includes(r.status)).map(r=>r.id));
  const current = snapshot;
  window.renderInbox({jobs, labels, counts, folder, eligible, marked, markJobs, ignoring, ignoreMarked,
    eligibleCount:snapshot.eligible, markAll:async()=>{
      const ids = await api("inbox_ids",{...query(),kind:"eligible"});
      if (snapshot === current) markJobs(ids,true);
    },
    options, filters, change: next => { filters = next; load(true); },
    salary: displaySalary, open: openJob, empty: snapshot.total ? "暂无匹配的岗位" : "等待采集岗位"});
  observeLogos(document);
}
const collecting = new Map();
let batchRunning = false, stopBatch = false;
const batchDialog = $("#batch-dialog");
function batchButton() {
  $("#batch").hidden = !batchRunning && !(snapshot?.missing || 0);
  $("#batch").textContent = batchRunning ? "补采进度" : "一键补采 · " + (snapshot?.missing || 0);
}
$("#batch-hide").onclick = () => batchDialog.close();
$("#batch-stop").onclick = () => {
  if (!batchRunning) return batchDialog.close();
  stopBatch = true;
  $("#batch-stop").disabled = true;
};
$("#batch").onclick = async () => {
  batchDialog.showModal();
  if (batchRunning) return;
  batchRunning = true;
  stopBatch = false;
  batchButton();
  let ids = [], skipped = 0, full = 0;
  let done = 0, message = "";
  const render = () => {
    $("#batch-summary").textContent = `已处理 ${done} / ${ids.length}　已补齐 ${full}　仍缺失 ${done-full-skipped}　不可访问 ${skipped}`;
    $("#batch-progress").max = ids.length;
    $("#batch-progress").value = done;
    $("#batch-current").textContent = message;
  };
  $("#batch-stop").disabled = false;
  $("#batch-stop").textContent = "停止后续补采";
  try {
    ids = await api("inbox_ids",{...query(),kind:"missing"});
    for (const id of ids) {
      if (stopBatch) break;
      let row = await api('job_detail',{id});
      if (row && needsDetail(row)) {
        message = [row.company, row.title].filter(Boolean).join(" · ");
        render();
        const ticket = crypto.randomUUID();
        await api("prioritize_detail", {id, ticket});
        const limit = Date.now() + 22000;
        let result;
        do {
          await new Promise(resolve => setTimeout(resolve, 500));
          result = await api("detail_status", {id, ticket});
        } while (!result && Date.now() < limit && !stopBatch);
        row = await api('job_detail',{id});
        await load();
        if (!result) {
          await api("detail_cancel", {id, ticket});
          message = stopBatch ? "已停止" : "扩展未回执，请检查扩展配对和采集窗口";
          return;
        }
        if (result === "blocked") {
          done++;
          message = "补采已暂停，请查看扩展日志确认原因。";
          return;
        }
      }
      if (row.unavailable) skipped++;
      else if (!needsDetail(row)) full++;
      done++;
    }
    message = stopBatch ? "已停止" : "本轮补采结束";
  } catch (error) {
    message = "补采中断，" + String(error);
  } finally {
    batchRunning = false;
    render();
    batchButton();
    $("#batch-stop").disabled = false;
    $("#batch-stop").textContent = "完成";
  }
};
function needsDetail(r) {
  return !r.description?.trim() || !r.location?.trim() ||
    !r.experience?.trim() || r.experience.trim() === "学历不限" ||
    displaySalary(r.salary?.trim()) === "待补全";
}
function updateDetail(r) {
  if (!drawer.open || drawer.dataset.job !== String(r.id)) return;
  const button = drawer.querySelector('[data-op="prioritize_detail"]');
  const missing = needsDetail(r);
  if (!missing) {
    clearTimeout(collecting.get(r.id));
    collecting.delete(r.id);
  }
  button.hidden = !missing;
  button.disabled = collecting.has(r.id);
  button.textContent = button.disabled ? "补采中…" : "补采";
  const title = drawer.querySelector(".drawer-title-row");
  window.renderJobTitle(title.querySelector("h1"), r);
  const icon = title.querySelector(".company-avatar");
  if (icon.dataset.logo !== String(r.logo || 0)) {
    icon.outerHTML = avatar(r);
    observeLogos(title);
  }
  const meta = title.parentElement.nextElementSibling;
  meta.textContent = [r.company,r.location,r.experience || "经验待补全",displaySalary(r.salary)].filter(Boolean).join("　");
  const skills = drawer.querySelector(".job-skills") || document.createElement("div");
  skills.className = "job-skills";
  if (!skills.isConnected) drawer.querySelector(".job-description pre").before(skills);
  skills.replaceChildren(...(r.tags || []).map(tag=>{
    const label = document.createElement("span");
    label.textContent = tag;
    return label;
  }));
  const observedAt = time => new Date(time.replace(" ","T")+"Z").toLocaleString("zh-CN");
  const history = [];
  if (r.appSent) history.push("App 投递 · " + observedAt(r.appSent));
  if (r.resumeSeen) history.push("BOSS 手动投递 · 首次记录 " + observedAt(r.resumeSeen));
  else if (r.browserSeen && !r.appSent) history.push("BOSS 已沟通 · 首次记录 " + observedAt(r.browserSeen));
  meta.nextElementSibling.textContent = history.join("　") || (r.contacted || r.status === "sent" ? "已沟通" :
    r.contacted === 0 || r.contacted === false ? "页面显示可发起沟通" : "沟通状态未知，执行前将再次核对");
  if (r.description?.trim()) drawer.querySelector(".job-description pre").textContent = r.description;
  const badge = drawer.querySelector(".bar em");
  if (badge && ["contacted","sent"].includes(r.status)) {
    badge.className = r.status;
    badge.textContent = labels[r.status];
    drawer.querySelectorAll('[data-op="authorize"],[data-op="confirm"]').forEach(b => b.disabled = true);
  }
}
async function load(force = false) {
  const params = query();
  const key = JSON.stringify([folder,params.q,filters]);
  if (key !== filterKey) {
    filterKey = key;
    marked.clear();
    params.page = page = 1;
    $(".list-card").scrollTop = 0;
    snapshot = null;
    $("#selection-actions").hidden = true;
    $("#batch").disabled = true;
    $(".list-card").inert = true;
  }
  const seq = ++sequence;
  const version = await api("inbox_version");
  if (seq !== sequence) return;
  if (!force && snapshot && page === snapshot.page && params.size === snapshot.size && revision === version && !snapshot.jobs.some(j=>j.authorized)) return;
  const next = await api("inbox_page",params);
  if (seq !== sequence) return;
  if (marked.size && version !== revision) {
    const valid = new Set(await api("inbox_ids",{...params,kind:"eligible"}));
    if (seq !== sequence) return;
    for (const id of marked) if (!valid.has(id)) marked.delete(id);
  }
  snapshot = next;
  page = next.page;
  revision = version;
  $("#selection-actions").hidden = false;
  $("#batch").disabled = false;
  $(".list-card").inert = false;
  draw();
  if (drawer.open && drawer.dataset.job) updateDetail(await api("job_detail",{id:Number(drawer.dataset.job)}));
}
$("nav").onclick = (e) => {
  const button = e.target.closest("button");
  if (!button) return;
  folder = button.dataset.folder;
  load(true);
};
$("#search").oninput = () => load(true);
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
  load(true);
};
function displaySalary(value) {
  return value && !/[\ue000-\uf8ff]/.test(value) ? value : "待补全";
}
for (const modal of [$("#drawer"), $("#prefs")]) {
  const outside = (e) => {
    const box = modal.getBoundingClientRect();
    return e.target === modal && (e.clientX < box.left || e.clientX > box.right ||
      e.clientY < box.top || e.clientY > box.bottom);
  };
  let startedOutside = false;
  modal.addEventListener("pointerdown", e => { startedOutside = outside(e); });
  modal.addEventListener("click", e => {
    if (!startedOutside || !outside(e)) return;
    if (modal.requestClose) modal.requestClose();
    else if (modal.dispatchEvent(new Event("cancel", {cancelable:true}))) modal.close();
  });
}
let config = {};
const viewer = $("#viewer");
function resumeThumbnail(image, filename) {
  if (!image) return "";
  return `<button type="button" class="resume-thumb" aria-haspopup="dialog" title="全屏预览简历">
    <img alt="预览简历" src="data:image/jpeg;base64,${image}">
    <span>${esc(filename || "简历")}</span>
  </button>`;
}
document.addEventListener("click", (event) => {
  const thumb = event.target.closest(".resume-thumb");
  if (!thumb) return;
  $("#viewer span").textContent = thumb.querySelector("span").textContent;
  $("#viewer img").src = thumb.querySelector("img").src;
  viewer.showModal();
  $("#viewer div").scrollTop = 0;
});
viewer.onclick = (event) => {
  if (event.target === $("#viewer div") || event.target.closest("button"))
    viewer.close();
};
viewer.onclose = () => $("#viewer img").removeAttribute("src");

function showResume() {
  $("#preview").innerHTML = resumeThumbnail(config.image, config.filename);
  $("#resume").value = config.resume;
  $("#remove").hidden = !config.image && !config.filename;
  $("#choose-pdf span").textContent = config.filename ? "替换 PDF" : "选择 PDF";
}
$("#pdf").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  e.target.value = "";
  if (!/\.pdf$/i.test(file.name)) return notice("请选择 PDF 文件");
  if (file.size > 20 * 1024 * 1024) return notice("请选择 20 MB 以内的 PDF");
  $("#choose-pdf").disabled = $("#remove").disabled = true;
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
    notice(result.pages + " 页已合成一张图片，请保存设置");
  } finally {
    done.disabled = false;
    e.target.disabled = false;
    $("#choose-pdf").disabled = $("#remove").disabled = false;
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
let copiedTimer;
prefs.onclose = () => {
  $("#token").value = "";
  delete $("#copy-token").dataset.copied;
  $("#secret").value = "";
};
$("#copy-token").onclick = async () => {
  await api("copy", { text: $("#token").value });
  $("#copy-token").dataset.copied = "true";
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(()=>delete $("#copy-token").dataset.copied, 2000);
};

document.addEventListener("click", async event => {
  const link = event.target.closest?.("a.job-link");
  if (!link) return;
  event.preventDefault();
  await api("open", {url: link.href});
}, true);

async function openJob(job) {
  const r = await api("job_detail",{id:job.id});
  const opts = await api("settings");
  const queued = r.status === "queued";
  const image = r.task
    ? r.attachment
      ? await api("preview", { id: r.task })
      : ""
    : opts.image;
  const filename = r.task ? r.attachment : opts.filename;
  const photo = resumeThumbnail(image, filename);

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
    '<div class="bar"><div class="drawer-title-row">' + avatar(r) +
    '<h1></h1></div><em class="' + escAttr(r.status) + '">' +
    labels[r.status] + "</em>" + btn("close", "关闭 ×") +
    '</div><p>' +
    esc(
      [r.company, r.location, r.experience || "经验待补全", displaySalary(r.salary)]
        .filter(Boolean)
        .join("　"),
    ) +
    "</p><p>" +
    (r.contacted || r.status === "sent"
      ? "已沟通"
      : r.contacted === 0
        ? "页面显示可发起沟通"
        : "沟通状态未知，执行前将再次核对") +
    '</p><div class="job-description"><div class="bar"><h3>岗位详情</h3>' +
    btn("prioritize_detail", "补采") + '</div><pre>' +
    esc(r.description || "详情缺失，可手动补采或打开原岗位。") +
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

  field.value = r.confirmed ?? r.body ?? "";
  if (!drawer.open) drawer.showModal();
  drawer.dataset.job = String(r.id);
  updateDetail(r);
  observeLogos(drawer);
  drawer.scrollTop = 0;
  const dirty = () => edit && field.value !== (r.body ?? "");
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
    if (op === "prioritize_detail") {
      if (collecting.has(r.id)) return;
      const timer = setTimeout(async () => {
        if (collecting.get(r.id) !== timer) return;
        collecting.delete(r.id);
        const current = await api('job_detail',{id:r.id});
        if (current && drawer.open && drawer.dataset.job === String(r.id)) {
          updateDetail(current);
          notice("信息尚未补齐，请检查扩展连接和 BOSS 登录状态后重试");
        }
      }, 20000);
      collecting.set(r.id, timer);
      updateDetail(r);
      try {
        await api("prioritize_detail", {id:r.id, ticket:crypto.randomUUID()});
      } catch (error) {
        clearTimeout(timer);
        collecting.delete(r.id);
        updateDetail(r);
        notice(String(error));
      }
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
window.addEventListener("inbox-refresh",()=>load(true));
load(true);
const discover = $("#discover");
async function discovery(enabled) {
  if (discover.disabled) return;
  discover.disabled = true;
  try {
    const active = await api("discovery", {enabled}) === true;
    if (discover.getAttribute("aria-pressed") !== String(active)) window.renderToolbar(active);
    if (enabled !== undefined)
      notice(active ? "已开启 BOSS 推荐列表采集，10 分钟后自动停止" : "已停止采集推荐岗位");
  } finally {
    discover.disabled = false;
  }
}
discover.onclick = () => discovery(discover.getAttribute("aria-pressed") !== "true");
discovery();
setInterval(() => { load(); discovery(); }, 4000);

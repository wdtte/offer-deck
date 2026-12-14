const store = chrome.storage.local;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(op, data = {}, token) {
  const r = await fetch("http://127.0.0.1:17639/" + op, {
    method: "POST",
    headers: { "X-Token": token || (await store.get("token")).token,
      "X-Applyst-Version": chrome.runtime.getManifest().version },
    redirect: "error",
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(op === "detail_wait" ? 22000 : 7000),
  });
  if (!r.ok) throw Error("连接失败，请检查配对码和应用状态");
  return r.json();
}
async function connect(token) {
  if (!token || await api("ping", {}, token) !== true) throw Error("请检查配对码");
  await store.set({token, status:"已连接，请刷新职位页"});
  await sync();
  listenDetails();
}

async function autoPair() {
  // Only the desktop-prepared unpacked extension has a one-time ticket.
  let ticket;
  try {
    const file = await fetch(chrome.runtime.getURL("pair.json"), {cache:"no-store"});
    if (file.ok) ({ticket} = await file.json());
  } catch {}
  if (!ticket) return;
  try {
    const pair = await api("pair", {}, ticket);
    await connect(pair.token);
  } catch {
    await store.set({status:"自动配对未完成，请在 Connector 重新准备或使用配对码"});
  }
}

async function flush() {
  const entries = Object.entries(await store.get()).filter(([k]) =>
    k.startsWith("pending-"),
  );
  for (const [k, v] of entries) {
    await api("jobs", v);
    await store.remove(k);
  }
  if (entries.length)
    await store.set({
      status: "已同步岗位 · " + new Date().toLocaleTimeString(),
    });
}
let syncing = Promise.resolve();
function sync() {
  syncing = syncing
    .then(flush)
    .catch(() => store.set({ status: "待同步，请打开 Applyst 并检查配对" }));
  return syncing;
}
chrome.alarms.create("sync", { periodInMinutes: 1 });
async function checkReload() {
  try {
    const res = await fetch(chrome.runtime.getURL("dev-reload.json"), {cache:"no-store"});
    const {id,port,expires} = await res.json();
    if (expires < Date.now() || !/^[a-f0-9-]{36}$/.test(id) || !Number.isInteger(port)) return;
    if ((await store.get("reloadId")).reloadId === id) {
      if (reloading) return;
      await fetch("http://127.0.0.1:" + port + "/" + id, {method:"POST"});
      return;
    }
    const {running} = await store.get("running");
    if (busy || reloading || running) return;
    reloading = true;
    await store.set({reloadId:id});
    chrome.runtime.reload();
  } catch {
    // The local marker exists only while make reload is waiting.
  }
}
let reloading = false;
checkReload();
chrome.runtime.onInstalled.addListener(checkReload);
chrome.alarms.onAlarm.addListener(async () => {
  await checkReload();
  if (reloading) return;
  sync();
  listenDetails();
  poll();
});
chrome.runtime.onMessage.addListener((m, s, reply) => {
  (async () => {
    if (m.jobs && s.tab) {
      if (!(await store.get("token")).token) return;
      await store.set({ ["pending-" + crypto.randomUUID()]: m.jobs });
      return sync();
    }
    if (s.tab && m.op === "tick") {
      await checkReload();
      listenDetails();
      return poll();
    }
    if (s.tab) return;
    if (m.op === "pair") {
      await connect(m.token);
    }
  })()
    .catch((e) => store.set({ status: String(e) }))
    .finally(() => reply(true));
  return true;
});
let busy = false, listening = false;
async function logDetail(start, batch, diagnostic, item, failure) {
  const reasons = {
    login:"疑似登录页", verify:"疑似验证页", redirect:"目标岗位不符",
    timeout:"请求超时", network:"网络请求失败", parse:"未解析到岗位",
    read:"已解析", page:"页面未响应", unknown:"旧版页面未提供诊断",
    unavailable:"岗位不可访问", http:({403:"拒绝访问",429:"请求限流",401:"需要登录"})[diagnostic.http] || "HTTP 错误",
  };
  const fields = {location:"城市", experience:"经验", salary:"薪资", description:"JD"};
  const missing = item ? Object.keys(fields).filter(k => !item[k]?.trim()).map(k => fields[k]) : [];
  const entry = {
    start, batch, elapsed:Date.now()-start,
    http:Number.isInteger(diagnostic.http) ? diagnostic.http : null,
    redirected:!!diagnostic.redirected,
    result:reasons[diagnostic.reason] || reasons.unknown, missing, failure,
  };
  const {detailLog = []} = await store.get("detailLog");
  await store.set({detailLog:[entry, ...detailLog.slice(0,99)]});
}
const listUrl = "https://www.zhipin.com/web/geek/job";
function lookupUrl({query,city}) {
  if (!query) return listUrl;
  const url = new URL(listUrl);
  const codes = new Map(Object.entries({
    北京:101010100,上海:101020100,天津:101030100,重庆:101040100,
    广州:101280100,深圳:101280600,杭州:101210100,南京:101190100,
    成都:101270100,武汉:101200100,苏州:101190400,西安:101110100,
    长沙:101250100,合肥:101220100,厦门:101230200,郑州:101180100,
  }));
  url.searchParams.set("query",query);
  url.searchParams.set("city",codes.get(city.replace(/市$/,"")) || "100010000");
  return url.href;
}
function sameSearch(actual, expected) {
  if (!matchesPage(actual,listUrl)) return false;
  const a = new URL(actual).searchParams, b = new URL(expected).searchParams;
  return (a.get("query") || "") === (b.get("query") || "") &&
    (!b.has("city") || a.get("city") === b.get("city"));
}
const slots = {};
const matchesPage = (url, expected) => expected === listUrl
  ? /^https:\/\/www\.zhipin\.com\/web\/geek\/jobs?\/?(?:[?#]|$)/.test(url)
  : url?.split(/[?#]/)[0] === expected;

chrome.webRequest.onHeadersReceived.addListener(event => {
  for (const slot of Object.values(slots)) {
    if (slot.id !== event.tabId) continue;
    if (event.type === "main_frame" || [401,403,429].includes(event.statusCode))
      slot.http = event.statusCode;
    if ([401,403,429].includes(event.statusCode)) slot.denied = event.statusCode;
  }
}, {urls:["https://www.zhipin.com/*"], types:["main_frame","xmlhttprequest"]});

async function owned(slot) {
  const tab = await chrome.tabs.get(slot.id).catch(()=>null);
  return tab && tab.windowId === slot.windowId &&
    slot.matches(tab.url,slot.url) && (!tab.pendingUrl || slot.matches(tab.pendingUrl,slot.url));
}
async function release(kind, keep = false) {
  const slot = slots[kind];
  if (!slot) return;
  delete slots[kind];
  if (!keep && !slot.denied && await owned(slot))
    await chrome.tabs.remove(slot.id).catch(()=>{});
}
async function navigate(kind, url) {
  let slot = slots[kind];
  if (!slot) {
    const win = await chrome.windows.create({type:"popup",focused:false,url:"about:blank"});
    const tab = win.tabs?.[0] || (await chrome.tabs.query({windowId:win.id}))[0];
    if (!tab?.id) throw Error("missing tab");
    slot = slots[kind] = {id:tab.id,windowId:win.id};
  } else if (slot.denied || !await owned(slot)) {
    throw Error("page changed");
  }
  slot.url = url;
  slot.matches = kind === "lookup" || kind === "list" ? sameSearch : matchesPage;
  slot.http = null;
  await chrome.tabs.update(slot.id,{url});
  return slot;
}
function blocked(reason, http) {
  return {blocked:true,diagnostic:{reason,http,redirected:reason==="redirect"}};
}
async function rendered(kind, url) {
  const once = kind === "lookup";
  const list = kind === "list" || once;
  if (!list && !/^https:\/\/www\.zhipin\.com\/job_detail\/[\w-]+\.html$/.test(url))
    return blocked("redirect");
  try {
    const slot = kind === "list" && slots.list || await navigate(kind,url);
    let partial;
    for (let i=0;i<24;i++) {
      await sleep(500);
      if (slot.denied) return blocked("http",slot.denied);
      const tab = await chrome.tabs.get(slot.id);
      if (tab.windowId !== slot.windowId) return blocked("page");
      if (tab.pendingUrl || tab.status !== "complete") continue;
      if (!slot.matches(tab.url,url)) {
        const path = tab.url && new URL(tab.url).pathname || "";
        return blocked(/login|passport/.test(path) ? "login" :
          /verify|captcha|security/.test(path) ? "verify" : "redirect",slot.http);
      }
      if (!list && [404,410].includes(slot.http))
        return {unavailable:true,diagnostic:{reason:"unavailable",http:slot.http}};
      if (slot.http >= 400) return blocked("http",slot.http);
      const item = await chrome.tabs.sendMessage(slot.id,list ? {scan:true,once} : {renderedDetail:url})
        .catch(()=>null);
      if (item?.blocked) return blocked(item.diagnostic.reason,slot.http);
      if (list && item?.scanned && (!once || Array.isArray(item.jobs))) {
        if (once && (slot.denied || !await owned(slot))) return blocked("page");
        return item;
      }
      if (!list && item?.title) {
        if (!url.endsWith("/"+item.key+".html")) return blocked("redirect");
        partial = {...item,diagnostic:{reason:"read",http:slot.http}};
        if (item.description && item.experience && item.location && item.salary) return partial;
      }
    }
    return partial || blocked("timeout",slot.http);
  } catch {
    return slots[kind]?.denied ? blocked("http",slots[kind].denied) : blocked("page");
  }
}
async function halt(kind) {
  await store.set({detailAfter:Date.now()+60000,status:"采集已停止，请检查专用窗口、登录或验证状态"});
  await release(kind,true);
  await api("discovery",{enabled:false,blocked:true});
}
async function listenDetails() {
  if (listening || reloading) return;
  listening = true;
  try {
    if (!(await store.get("token")).token) return;
    while (!reloading) {
      const {detailAfter = 0} = await store.get("detailAfter");
      if (detailAfter > Date.now()) {
        await sleep(Math.min(1000,detailAfter-Date.now()));
        continue;
      }
      const active = await api("discovery",{once:true});
      if (active?.waiting) {
        await sleep(1000);
        continue;
      }
      if (active?.ticket) {
        const result = await rendered("lookup",lookupUrl(active));
        if (result.blocked) await halt("lookup");
        else await release("lookup");
        await api("discover_done",{
          ticket:active.ticket, jobs:result.jobs, error:result.diagnostic?.reason
        });
        continue;
      }
      if (!active) await release("list");
      const task = await api("detail", {manualOnly:true, receipts:true});
      const url = task?.url || task;
      if (!url) {
        await release("detail");
        if (active) {
          if (await api("scan") === true) {
            const result = await rendered("list",listUrl);
            if (result.blocked) await halt("list");
          }
          await sleep(1000);
        } else {
          if (await api("detail_wait")) poll();
        }
        continue;
      }
      const now = Date.now();
      await store.set({detailAfter:now+5000});
      const response = await rendered("detail", url);
      const {diagnostic = {reason:"unknown"}, ...item} = response || {};
      const valid = item.title && url.endsWith("/" + item.key + ".html");
      let failure = "";
      try {
        if (item.blocked) {
          await halt("detail");
        } else if (item.unavailable) {
          await store.set({status:"岗位不可访问，已跳过"});
        } else if (valid) {
          failure = "岗位同步失败";
          await api("jobs",[item]);
        } else {
          await store.set({status:"未读取到岗位详情"});
        }
        if (task.ticket) {
          failure = "回执失败";
          await api("detail_done", {
            ticket:task.ticket,unavailable:!!item.unavailable,result:item.blocked ? "blocked" : valid ? "read" : "empty"
          });
        }
        failure = "";
      } finally {
        await logDetail(now, !!task.ticket, diagnostic, valid && item, failure).catch(()=>{});
        if (!task.ticket || failure) await release("detail");
        else if (!item.blocked) await sleep(1500);
      }
    }
  } catch (error) {
    await store.set({status:"补采连接中断，请检查 App 和扩展版本"});
    await sleep(5000);
  } finally {
    await release("detail");
    await release("list");
    listening = false;
    if (!reloading && (await store.get("token")).token) setTimeout(listenDetails,5000);
  }
}
autoPair().finally(listenDetails);
async function poll() {
  if (busy || reloading) return;
  busy = true;
  try {
    if (!(await store.get("token")).token) return;
    const job = await api("claim_v2");
    if (!job) return;
    await store.set({ running: true, status: job.title });
    let result;
    try {
      const tab = await chrome.tabs.create({ url: job.url, active: true });
      for (let i = 0; i < 30; i++) {
        await sleep(500);
        if ((await chrome.tabs.get(tab.id)).status === "complete") break;
      }
      const [frame] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: deliver,
        args: [job],
      });
      result = frame.result;
    } catch {}
    result ||= {
      state: "review",
      detail: "页面跳转或执行中断，请检查聊天记录",
    };
    await api("result", { id: job.id, ...result });
    await store.set({ status: result.detail });
  } catch (e) {
    await store.set({ status: String(e) + "，请检查队列" });
  } finally {
    busy = false;
    await store.set({ running: false });
  }
}
async function deliver(job) {
  const wait = () => new Promise((r) => setTimeout(r, 500));
  const review = (detail) => ({ state: "review", detail });
  const visible = (q) =>
    [...document.querySelectorAll(q)].filter((x) => x.getClientRects().length);
  const same = () =>
    location.href.split("?")[0] === job.url &&
    document
      .querySelector(".job-banner h1,.job-primary h1")
      ?.textContent.trim() === job.title;
  await wait();
  const [button] = visible(".btn-startchat,.op-btn-chat");
  if (!same() || !button) return review("岗位或沟通入口无法校验");
  if (button.innerText.trim() === "继续沟通")
    return { state: "skipped", detail: "已经沟通" };
  const boss =
    button.dataset.bossid ||
    button.dataset.bossId ||
    document.querySelector(".job-boss-info [data-boss-id]")?.dataset.bossId;
  if (boss !== job.boss || button.innerText.trim() !== "立即沟通")
    return review("无法确认招聘者或沟通状态");
  button.click();
  for (let i = 0; i < 15; i++) {
    await wait();
    const inputs = visible("#chat-input,.chat-input [contenteditable=true]");
    if (inputs.length !== 1) continue;
    const input = inputs[0],
      root = input.closest("[data-boss-id],[data-bossid]");
    if (
      !same() ||
      !root ||
      (root.dataset.bossId || root.dataset.bossid) !== job.boss
    )
      return review("聊天窗口身份未确认");
    const mine = () => [
      ...root.querySelectorAll(
        ".item-myself,.message-item.mine,.message-item-right",
      ),
    ];
    if (mine().length || input.innerText?.trim() || input.value)
      return review("已有消息或草稿");
    const send = root.querySelector(
      ".submit-button,.send-message,.btn-send,.send-btn",
    );
    if (!send || !input.isContentEditable) return review("编辑器不可用");
    input.focus();
    document.execCommand("insertText", false, job.body);
    await wait();
    if (
      input.innerText.trim() !== job.body ||
      mine().length ||
      !same() ||
      !root.isConnected
    )
      return review("发送前检查失败");
    send.click();
    for (let n = 0; n < 10; n++) {
      await wait();
      if (
        mine().some(
          (el) =>
            el.innerText.trim() === job.body &&
            !el.querySelector(".error,.failed"),
        )
      ) {
        if (!job.image)
          return { state: "sent", detail: "已检测到本人消息气泡" };
        const valid = () =>
          same() &&
          root.isConnected &&
          (root.dataset.bossId || root.dataset.bossid) === job.boss;
        const files = [...root.querySelectorAll("input[type=file]")].filter(
          (f) => /image|jpg|jpeg/i.test(f.accept),
        );
        if (!valid() || files.length !== 1)
          return review("文字已发，未找到唯一图片上传入口");
        const images = () =>
          mine()
            .flatMap((el) => [...el.querySelectorAll("img:not(.avatar)")])
            .filter((img) => img.naturalWidth > 120);
        const before = new Set(images());
        const dt = new DataTransfer();
        dt.items.add(
          new File(
            [Uint8Array.from(atob(job.image), (c) => c.charCodeAt(0))],
            "resume.jpg",
            { type: "image/jpeg" },
          ),
        );
        files[0].files = dt.files;
        files[0].dispatchEvent(new Event("change", { bubbles: true }));
        for (let i = 0; i < 16; i++) {
          await wait();
          if (!valid()) break;
          if (
            images().some(
              (img) => !before.has(img) && !img.closest(".error,.failed"),
            )
          )
            return { state: "sent", detail: "已检测到文字和图片气泡" };
        }
        return review("文字已发，请核实图片是否发送成功，勿重复投递");
      }
    }
    break;
  }
  return review("未确认发送结果，请核实");
}

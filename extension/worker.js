const store = chrome.storage.local;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(op, data = {}, token) {
  const r = await fetch("http://127.0.0.1:17639/" + op, {
    method: "POST",
    headers: { "X-Token": token || (await store.get("token")).token,
      "X-Applyst-Version": chrome.runtime.getManifest().version,
      ...(op === "detail_wait" ? {"X-Applyst-Reload":"1"} : {}) },
    redirect: "error",
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(op === "detail_wait" ? 22000 : 7000),
  });
  if (!r.ok) throw Error("连接失败，请检查配对码和应用状态");
  return r.json();
}
function reportEvent(action) {
  void api("extension_event",{action}).catch(()=>{});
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
let reloadRetry, reloadCheck;
function checkReload() {
  if (!reloadCheck) reloadCheck = readReloadMarker().finally(() => { reloadCheck = undefined; });
  return reloadCheck;
}
function retryReload(expires) {
  if (reloadRetry || reloading || Date.now()+1500>=expires) return;
  reloadRetry=setTimeout(()=>{
    reloadRetry=undefined;
    void checkReload();
  },1500);
}
async function readReloadMarker() {
  try {
    const res = await fetch(chrome.runtime.getURL("dev-reload.json"), {cache:"no-store"});
    const {id,port,expires} = await res.json();
    if (!Number.isFinite(expires) || expires <= Date.now() || !/^[a-f0-9-]{36}$/.test(id) || !Number.isInteger(port)) return;
    if ((await store.get("reloadId")).reloadId === id) {
      if (reloading) return;
      const ack = await fetch("http://127.0.0.1:" + port + "/" + id, {
        method:"POST", redirect:"error", signal:AbortSignal.timeout(2500)
      }).catch(()=>null);
      if (!ack?.ok) retryReload(expires);
      return;
    }
    const {running} = await store.get("running");
    if (reloading) return;
    if (busy || running || checkingContacts) return retryReload(expires);
    reloading = true;
    try {
      await store.set({reloadId:id});
      chrome.runtime.reload();
    } catch (error) {
      await store.remove("reloadId");
      reloading=false;
      retryReload(expires);
    }
  } catch {
    // The local marker exists only while make reload is waiting.
  }
}
let reloading = false;
const initialReload=checkReload();
// A long scan can keep the worker out of detail_wait for several minutes.
setInterval(() => {
  if (listening && !reloading && !busy && !checkingContacts) void checkReload();
}, 10000);
chrome.runtime.onInstalled.addListener(checkReload);
chrome.alarms.onAlarm.addListener(async () => {
  await checkReload();
  if (reloading) return;
  sync();
  listenDetails();
  await restoreClosedWorkspace();
});
// Runs in the isolated world of the background tab.
function contactListPage(expected,page,day) {
  const visible=selector=>[...document.querySelectorAll(selector)].filter(n=>n.getClientRects().length);
  if(location.href!==expected || /登录|验证|访问受限|访问过于频繁/.test(document.title) ||
     visible(".login-dialog,.verify-wrap,.security-check,iframe[src*='captcha']").length)
    return {blocked:true};
  const label=visible(".active,.selected,.cur,.current,[aria-selected=true],h1,h2,h3")
    .map(n=>n.innerText.replace(/\s/g,""))
    .find(s=>/^(?:已沟通|沟通过)(?:的?职位|的?岗位)?(?:[（(]?[0-9,]+[）)]?)?$/.test(s));
  if(!label) return null;
  const history=visible(".chat-history-wrap .user-jobs-tab-nav .job-tab-count")
    .map(n=>n.innerText.replace(/\s/g,"").match(/^累计沟通职位数量[：:]?([\d,]+)$/)?.[1]).find(Boolean);
  const markers=visible(history
    ? ".chat-history-wrap .options-pages .selected,.chat-history-wrap .options-pages :is(.active,.cur,.current,[aria-current=page])"
    : ".pagination .active,.page .cur,.page .active,[aria-current=page]")
    .filter(n=>/^\d+$/.test(n.innerText.trim()));
  if(markers.some(n=>Number(n.innerText)!==page)) return {issue:"page"};
  const current=markers[0];
  const pager=history && visible(".chat-history-wrap .options-pages a");
  if(history && (!current && (pager.length || page>1))) return {issue:"page"};
  const count=history || label.match(/[\d,]+/)?.[0] ||
    visible(".pagination,.page,.total,.total-count").map(n=>n.innerText.match(/共\s*([\d,]+)\s*[条个份]/)?.[1]).find(Boolean);
  if(!count) return null;
  const total=Number(count.replaceAll(",",""));
  // Only the dated action is relevant. The tab count includes previous days.
  const usage=new Set();
  for(const line of (document.body?.innerText || "").split("\n")) {
    const match=line.replace(/\s/g,"").match(/^(?:今日|今天)(?:已)?(?:主动)?(?:打招呼|发起沟通|主动沟通)(?:次数|人数)?[：:]?(\d{1,4})(?:次|人|个)?(?:\/150)?$/);
    if(match) usage.add(Number(match[1]));
  }
  function greeting(card) {
    const lines=(card.innerText||"").split("\n").map(s=>s.replace(/\s/g,""));
    const incoming=lines.some(s=>/^(?:对方|BOSS|招聘者)(?:主动|发起|先)/i.test(s));
    const date=card.querySelector(".communicate-time,.communication-time,.greet-time,.greeting-time,.contact-time")?.innerText?.trim();
    if(date && /^(?:今天|今日|昨天|昨日|前天|刚刚|\d+分钟前|\d{1,2}:\d{2}|(?:\d{4}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?)(?:\s+\d{1,2}:\d{2})?$/.test(date))
      lines.push(date.replace(/\s/g,"")+"沟通过");
    for(const line of lines) {
      if(/回复|活跃|最近沟通|最后沟通|更新|发布/.test(line)) continue;
      const match=line.match(/^(?:我|你|本人|对方|BOSS)?(?:于|在)?(今天|今日|昨天|昨日|前天|刚刚|\d+分钟前|(?:\d{4}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?|\d{1,2}:\d{2})(?:\d{1,2}:\d{2})?(?:我|你|本人|对方|BOSS)?(?:已|主动|首次|发起|首次发起)?(?:沟通(?:过|了)?|打招呼|打了招呼)$/i)
        || line.match(/^(?:首次沟通|发起沟通|打招呼|主动沟通)(?:时间)?[：:]?(今天|今日|昨天|昨日|前天|刚刚|\d+分钟前|(?:\d{4}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?|\d{1,2}:\d{2})(?:\d{1,2}:\d{2})?$/);
      if(!match) continue;
      const stamp=match[1];
      let today=/^(今天|今日|刚刚|\d+:)/.test(stamp);
      if(stamp.endsWith("分钟前")) {
        const minutes=(Date.now()+28800000)%86400000/60000;
        if(parseInt(stamp,10)+1>minutes) return null;
        today=true;
      }
      if(/[年月./-]/.test(stamp)) {
        const parts=stamp.match(/\d+/g).map(v=>v.padStart(2,"0"));
        today=day.endsWith(parts.join("-"));
      }
      return !today ? "older" : incoming || /对方|BOSS/i.test(line) ? "incoming" : "today";
    }
    return null;
  }
  const dates=Object.create(null),cards=new Map();
  for(const link of visible('a[href*="/job_detail/"]')) {
    if(link.closest("aside,.sider,.sider-recommend,.recommend-list,.similar-job,.job-detail-container")) continue;
    // The link can itself be a nested card, with the company and date in a sibling.
    const card=history ? link.closest(".chat-history-wrap .user-jobs-ul li.item-boss") :
      link.closest(".job-card-wrapper,.job-card-wrap,.job-item,.job-list li,.job-list-box li") ||
      link.closest(".job-card-box,.job-card-container,.job-card");
    if(!card || /立即沟通/.test(card.innerText)) continue;
    const id=link.href.match(/^https:\/\/www\.zhipin\.com\/job_detail\/([\w-]{1,128})\.html(?:[?#]|$)/)?.[1];
    if(!id || cards.has(id)) continue;
    const text=selector=>card.querySelector?.(selector)?.innerText?.trim() || "";
    const title=text(".job-name-text") || text(".job-name,.job-title,.position-name") || link.title?.trim() || "";
    const company=text(".company-info b a,.company-name,.company-title,.brand-name,.company-info h3,.boss-name .company");
    const name=text(".info-header h3.name span:first-child,.boss-name,.recruiter-name,.boss-info .name-text,.job-boss-info .name-text");
    const recruiterName=name===company ? "" : name;
    const boss=card.dataset?.bossId || card.querySelector?.("[data-boss-id]")?.dataset.bossId;
    dates[id]=greeting(card);
    cards.set(id,{key:id,contacted:true,contactCard:{title,company,recruiterName,boss,
      salary:text(".salary,.job-salary") || text(".job-info p.gray").split(/\s/)[0],
      location:text(".job-area,.job-location,.job-name .location em")}});

  }
  if(!Number.isSafeInteger(total) || cards.size>total || (total && !cards.size)) return null;
  if(!total && !visible(".job-list-empty,.job-empty,.empty,.empty-box,.no-data").some(n=>/暂无|没有|空空/.test(n.innerText))) return null;
  if(history) {
    const rows=visible(".chat-history-wrap .user-jobs-ul li.item-boss");
    if(rows.length!==cards.size) return {issue:"cards"};
    const lastPage=Math.max(1,...pager.map(n=>Number(n.innerText.trim())||0));
    const next=current?.nextElementSibling;
    const end=next?.matches(".disabled,[disabled],[aria-disabled=true]") || (!pager.length && total===cards.size);
    if(end ? lastPage>page : lastPage<=page) return {issue:"pager"};
    return {jobs:[...cards.values()],total,end,history:true,dates,usage:usage.size===1?[...usage][0]:null};
  }
  const end=visible(".pagination .next,.page .next,[aria-label=下一页]")
    .some(n=>n.matches(".disabled,[disabled],[aria-disabled=true]"));
  return {jobs:[...cards.values()],total,end,dates,usage:usage.size===1?[...usage][0]:null};
}

let checkingContacts=false;
async function checkContacts(automatic=false, startup=false) {
  if(checkingContacts) return;
  checkingContacts=true;
  const seen=new Set();
  let total,tab,url,dated=true,older=false,reported=false,missing=0;
  const at=Date.now(),day=new Date(at+28800000).toISOString().slice(0,10);
  let page=0,stage="connect",samples=0;
  const todayKeys=new Set();
  let usageAttempted=false;
  const publish=async used=>{
    if(usageAttempted || !Number.isInteger(used) || used<0 || used>150) return;
    // An older desktop can still accept the ordinary job pages.
    usageAttempted=true;
    for(const delay of [0,500,1500]) {
      if(delay) await sleep(delay);
      try {
        reported=await api("greeting_usage",{day,at,used})===true;
        return;
      } catch {
        // Only retry transport failures. A rejected snapshot must not replace a newer one.
      }
    }
  };
  const report=(label,running=false)=>store.set({contactProgress:{label,until:running?Date.now()+30000:0}});
  const owned=async()=>{
    const current=await chrome.tabs.get(tab.id);
    return current.windowId===tab.windowId && !current.pinned &&
      current.url===url && !current.pendingUrl;
  };
  try {
    if(!automatic) await report("正在读取已沟通岗位…",true);
    const {token}=await store.get("token");
    if(!token || await api("ping",{},token)!==true) throw Error("请先连接 Applyst");
    const reuse=automatic && !!(await chrome.storage.session.get("managedTabs")).managedTabs?.contacts;
    for(page=1;page<=500;page++) {
      stage="navigate";samples=0;
      const next="https://www.zhipin.com/web/geek/recommend?tab=1&page="+page+"&tag=5";
      if(tab && !await owned()) throw Error("核对标签页已变化");
      tab=await workspaceTab(next,"contacts",true,reuse || (automatic && page>1));
      if(!tab) return;
      url=next;
      let data,previous;
      stage="load";
      for(let i=0;i<48;i++) {
        if(i===24) {
          if(stage!=="page" && stage!=="pager") break;
          if(deniedTabs.has(tab.id)) throw Error("访问受限，请检查专窗");
          if(!await owned()) throw Error("核对标签页已变化");
          await report("第 "+page+" 页页码未确认，正在重新加载该页…",true);
          await chrome.tabs.reload(tab.id);
          previous=undefined;
        }
        await sleep(500);
        const current=await chrome.tabs.get(tab.id);
        if(deniedTabs.has(tab.id)) throw Error("访问受限，请检查专窗");
        if(current.pendingUrl || current.status!=="complete") continue;
        if(!await owned()) throw Error("请检查登录或核对标签页");
        samples++;
        stage="extract";
        const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:contactListPage,args:[url,page,day]});
        const result=frame?.result;
        if(result?.blocked) throw Error("请检查登录或验证状态");
        stage=result?.issue || (result?"unstable":"structure");
        if(result && !result.issue && JSON.stringify(result)===previous) {data=result;break}
        previous=JSON.stringify(result);
      }
      if(!data) throw Error(stage==="page" || stage==="pager"
        ? "重新加载后仍无法确认第 "+page+" 页的页码"
        : "无法确认已沟通列表或总数");
      total??=data.total;
      const fresh=data.jobs.filter(job=>!seen.has(job.key));
      stage=total!==data.total ? "total" : "duplicate";
      if(total!==data.total || seen.size+fresh.length>total || (total && !fresh.length))
        throw Error("列表变化或分页重复，请重新核对");
      if(fresh.length) {
        if(startup) fresh[0].contactReceipt=true;
        stage="save";
        const receipt=await api("jobs",fresh,token);
        if(startup) {
          if(!Number.isInteger(receipt?.imported)) throw Error("缺少桌面端岗位回执");
          missing+=fresh.length-receipt.imported;
        }
      }
      for(const job of data.jobs) {
        const date=data.dates[job.key];
        if(!date || seen.has(job.key) || (older && date!=="older")) dated=false;
        if(date==="today") todayKeys.add(job.key);
        if(date==="older") older=true;
        seen.add(job.key);
      }
      stage="summary";
      // The cumulative count can include jobs that are no longer accessible.
      const done=data.history ? data.end : seen.size===total;
      if(page===1 && data.usage!=null) await publish(data.usage);
      // Save today's count at the date boundary even when historical paging continues.
      else if(dated && (done || (older && !data.end))) await publish(todayKeys.size);
      if(automatic) {
        if(reported || !dated || done || older || data.end || page>=10) {reportEvent("contacts");return;}
        continue;
      }
      await report((done?"核对完成":"第 "+page+" 页")+" · 平台累计 "+total+" 个，已识别 "+seen.size+" 个岗位"+(usageAttempted && !reported?" · 今日统计未获确认":""),!done);
      if(done) {
        if(startup) {
          await api("extension_event",{action:"contactSummary",total,seen:seen.size,imported:seen.size-missing,verified:reported});
          if(missing) await report("已核对全部 "+seen.size+" 个岗位 · "+missing+" 个岗位信息不全或招聘者冲突");
        } else reportEvent("contacts");
        await chrome.storage.session.set({contactPaused:false,sitePaused:false,lastContact:Date.now()});
        return true;
      }
      if(data.end) throw Error("已到末页，部分岗位缺少编号");
    }
    throw Error("达到分页上限");
  } catch(error) {
    // Closing the window interrupts the scan, but is not a platform restriction.
    const closed=tab && !await chrome.windows.get(tab.windowId).catch(()=>null);
    if(!closed && (!startup || /登录|验证|访问受限/.test(error.message)))
      await chrome.storage.session.set({contactPaused:true, ...(/登录|验证|访问受限/.test(error.message)?{sitePaused:true}:{})});
    const code=closed ? "closed" : error.message==="访问受限，请检查专窗" ? "restricted" :
      error.message==="请检查登录或验证状态" ? "login" :
      /标签页/.test(error.message) ? "changed" : page>500 ? "limit" :
      error.message==="已到末页，部分岗位缺少编号" ? "short" : stage;
    await api("extension_event",{action:"contactFailed",code,page,seen:seen.size,total,samples,
      elapsed:Date.now()-at,mode:startup?"startup":automatic?"auto":"manual"}).catch(()=>{});
    await report("核对中止 · 已提交 "+seen.size+" 个岗位 · "+error.message);
    return false;
  } finally {
    checkingContacts=false;
    if (typeof checkReload==="function") await checkReload();
  }
}

chrome.runtime.onMessage.addListener((m, s, reply) => {
  (async () => {
    if (m.jobs && s.tab) {
      if (!(await store.get("token")).token) return;
      await store.set({ ["pending-" + crypto.randomUUID()]: m.jobs });
      return sync();
    }
    if (s.tab) return;
    if (m.op === "checkContacts") return inWorkspace(()=>checkContacts());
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
    login:({redirect:"已跳转至登录页",dialog:"岗位页显示登录弹窗",form:"岗位页显示登录表单",title:"页面标题提示登录"})[diagnostic.signal] || "疑似登录页", verify:"疑似验证页", redirect:"目标岗位不符",
    timeout:"请求超时", network:"网络请求失败", parse:"未解析到岗位",
    read:"已解析", sync:"岗位保存失败", page:"页面未响应", unknown:"旧版页面未提供诊断",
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
// Serialize setup so simultaneous requests never allocate two windows.
let setupTail=Promise.resolve();
function workspaceTab(url,kind="delivery",refresh=false,existingOnly=false) {
  return queueSetup(()=>prepareTab(url,kind,refresh,existingOnly));
}
function belongs(tab,saved) {
  if(!tab || tab.id!==saved.id || tab.windowId!==saved.windowId || tab.pinned) return false;
  const matches=value=>{
    if(!value) return false;
    const actual=new URL(value), expected=new URL(saved.url);
    if(actual.origin!==expected.origin || actual.pathname!==expected.pathname) return false;
    if(expected.pathname==="/web/geek/recommend") return actual.search===expected.search;
    if(expected.pathname==="/web/geek/job") return sameSearch(value,saved.url);
    return true;
  };
  return matches(tab.url) && (!tab.pendingUrl || matches(tab.pendingUrl));
}
async function checkTabReady(tab,detail=false) {
  if(deniedTabs.has(tab.id)) throw Error("访问受限，请检查专窗");
  if(tab.pendingUrl || tab.status==="loading") throw Error("专窗正在加载");
  if(detail) {
    const prompt=await chrome.tabs.sendMessage(tab.id,{checkDetailLogin:true}).catch(()=>null);
    if(prompt?.signal) throw Object.assign(Error("请在专窗登录 BOSS"),{loginSignal:prompt.signal});
    // Older or disconnected content scripts retain the conservative check.
    detail=prompt?.checked===true;
  }
  const [state]=await chrome.scripting.executeScript({target:{tabId:tab.id},args:[detail],func:checked=>({
    blocked:/安全验证|访问验证|验证码|访问受限|访问过于频繁/.test(document.title) ||
      !!document.querySelector(".verify-wrap,.security-check,iframe[src*='captcha']") ||
      (!checked && (/登录/.test(document.title) || !!document.querySelector(".login-dialog"))),
    draft:[...document.querySelectorAll("#chat-input,.chat-input textarea,.chat-input [contenteditable=true]")]
      .some(el=>(el.value||el.innerText||"").trim())
  })});
  if(state?.result?.blocked) throw Error("请检查专窗登录或验证状态");
  if(!state?.result || state.result.draft) throw Error("请检查专窗验证或未发送草稿");
}
async function prepareTab(url,kind,refresh,existingOnly) {
  const storage=chrome.storage.session;
  const {managedTabs={},applystWorkspace:legacy}=await storage.get(["managedTabs","applystWorkspace"]);
  if(!Object.keys(managedTabs).length && legacy) {
    managedTabs[legacy.url.includes("/web/geek/chat")?"chat":"delivery"]=legacy;
  }
  let windowId,tab;
  for(const [role,saved] of Object.entries(managedTabs)) {
    const current=await chrome.tabs.get(saved.id).catch(()=>null);
    if(current && !current.pinned && current.windowId===saved.windowId &&
       current.pendingUrl===saved.url && (!current.url || current.url==="about:blank")) {
      if(role===kind) throw Error("专窗正在加载");
      windowId=current.windowId;
      continue;
    }
    if(!belongs(current,saved)) {
      if(current && current.windowId===saved.windowId && !current.pinned &&
         /login|passport|captcha|verify|security/.test(current.url || "")) throw Error("请检查专窗登录或验证状态");
      if(existingOnly && role===kind) return null;
      delete managedTabs[role];
      continue;
    }
    windowId=current.windowId;
    if(role===kind) tab=current;
  }
  if(tab) {
    await checkTabReady(tab,kind==="detail");
    if(!belongs(await chrome.tabs.get(tab.id),managedTabs[kind])) throw Error("专窗已变化");
    if(existingOnly && tab.active && (await chrome.windows.get(tab.windowId)).focused) return null;
    if(refresh || (kind!=="chat" && tab.url!==url)) {
      responseStatus.delete(tab.id);
      await chrome.tabs.update(tab.id,{url});
    }
  } else if(windowId!==undefined) {
    tab=await chrome.tabs.create({windowId,url,active:false});
  } else {
    if(existingOnly) return null;
    const win=await chrome.windows.create({url,type:"normal",focused:false});
    reportEvent("opened");
    tab=win.tabs?.[0] || (await chrome.tabs.query({windowId:win.id}))[0];
  }
  if(!tab?.id) throw Error("无法创建专窗标签");
  managedTabs[kind]={id:tab.id,windowId:tab.windowId,url};
  await storage.set({managedTabs});
  if(legacy) await storage.remove("applystWorkspace");
  return tab;
}
// Only a whole-window close requests recovery. Session storage survives MV3 suspension.
function queueSetup(action) {
  const task=setupTail.then(action);
  setupTail=task.catch(()=>{});
  return task;
}
async function rememberWindowClose(windowId) {
  const storage=chrome.storage.session;
  const {managedTabs={},contactPaused}=await storage.get(["managedTabs","contactPaused"]);
  const roles=Object.keys(managedTabs).filter(role=>managedTabs[role].windowId===windowId);
  if(!roles.length || contactPaused || reloading) return;
  const recovery={windowId,after:Date.now()+3000,chat:roles.includes("chat"),contacts:roles.includes("contacts")};
  reportEvent("closed");
  await storage.set({workspaceRecovery:recovery});
  setTimeout(restoreClosedWorkspace,3000);
}
async function restoreClosedWorkspace() {
  const storage=chrome.storage.session;
  const {workspaceRecovery:request}=await storage.get("workspaceRecovery");
  if(!request || reloading || Date.now()<request.after) return;
  try {
    const {token}=await store.get("token");
    if(!token || await api("ping",{},token)!==true) return;
    await queueSetup(async()=>{
      const {workspaceRecovery,managedTabs={},contactPaused}=await storage.get(["workspaceRecovery","managedTabs","contactPaused"]);
      if(!workspaceRecovery || workspaceRecovery.windowId!==request.windowId ||
          workspaceRecovery.after!==request.after || reloading) return;
      if(contactPaused || !Object.values(managedTabs).some(t=>t.windowId===request.windowId)) {
        await storage.remove("workspaceRecovery");
        return;
      }
      // Never revisit a delivery URL or replay a search, click or message scan.
      if(request.chat) await prepareTab("https://www.zhipin.com/web/geek/chat?ka=header-message","chat",false,false);
      if(request.contacts) {
        await prepareTab("https://www.zhipin.com/web/geek/recommend?tab=1&page=1&tag=5","contacts",false,false);
        await storage.set({lastContact:Date.now()});
      }
      if(!request.chat && !request.contacts) await prepareTab(listUrl,"list",false,false);
      await storage.remove("workspaceRecovery");
      reportEvent("restored");
    });
  } catch {
    // The minute alarm retries after the desktop reconnects.
  }
}
chrome.windows.onRemoved.addListener(windowId=>{
  void queueSetup(()=>rememberWindowClose(windowId)).catch(()=>{});
});
const slots = {};
const deniedTabs=new Set();
const responseStatus=new Map();
chrome.tabs.onRemoved.addListener(id => {
  deniedTabs.delete(id);
  responseStatus.delete(id);
  for(const [kind,slot] of Object.entries(slots)) {
    if(slot.id===id && !slot.denied) delete slots[kind];
  }
});
const matchesPage = (url, expected) => expected === listUrl
  ? /^https:\/\/www\.zhipin\.com\/web\/geek\/jobs?\/?(?:[?#]|$)/.test(url)
  : url?.split(/[?#]/)[0] === expected;

chrome.webRequest.onHeadersReceived.addListener(event => {
  if(event.type==="main_frame" && event.tabId>=0) responseStatus.set(event.tabId,event.statusCode);
  if(event.tabId>=0 && [401,403,429].includes(event.statusCode)) {
    deniedTabs.add(event.tabId);
    void chrome.storage.session.get("managedTabs").then(({managedTabs={}})=>{
      if(Object.values(managedTabs).some(t=>t.id===event.tabId))
        return chrome.storage.session.set({contactPaused:true});
    });
  } else if(event.type==="main_frame" && event.statusCode===200) deniedTabs.delete(event.tabId);
  for (const slot of Object.values(slots)) {
    if (slot.id !== event.tabId) continue;
    if (event.type === "main_frame" || [401,403,429].includes(event.statusCode))
      slot.http = event.statusCode;
    if ([401,403,429].includes(event.statusCode)) slot.denied = event.statusCode;
  }
}, {urls:["https://www.zhipin.com/*"], types:["main_frame","xmlhttprequest"]});

async function owned(slot) {
  const tab = await chrome.tabs.get(slot.id).catch(()=>null);
  return tab && !tab.pinned && tab.windowId === slot.windowId &&
    slot.matches(tab.url,slot.url) && (!tab.pendingUrl || slot.matches(tab.pendingUrl,slot.url));
}
async function release(kind) {
  // End the scan, retaining the tab for the next request.
  delete slots[kind];
}
async function navigate(kind,url) {
  const role=kind==="lookup"?"list":kind;
  const tab=await workspaceTab(url,role,true);
  return slots[kind]={id:tab.id,windowId:tab.windowId,url,http:responseStatus.get(tab.id),
    matches:role==="list"?sameSearch:matchesPage};
}
function blocked(reason, http, signal) {
  return {blocked:true,diagnostic:{reason,http,signal,redirected:reason==="redirect" || signal==="redirect"}};
}
async function rendered(kind, url) {
  const once = kind === "lookup";
  const list = kind === "list" || once;
  if (!list && !/^https:\/\/www\.zhipin\.com\/job_detail\/[\w-]+\.html$/.test(url))
    return blocked("redirect");
  try {
    const slot = kind === "list" && slots.list || await navigate(kind,url);
    let partial, completeAt, pendingLogin;
    for (let i=0;i<24;i++) {
      await sleep(500);
      if (slot.denied || deniedTabs.has(slot.id)) return blocked("http",slot.denied || responseStatus.get(slot.id));
      const tab = await chrome.tabs.get(slot.id);
      if (tab.pinned || tab.windowId !== slot.windowId) return blocked("page");
      if (tab.pendingUrl || tab.status !== "complete") continue;
      if (!slot.matches(tab.url,url)) {
        const path = tab.url && new URL(tab.url).pathname || "";
        if (/^\/(?:web\/\w+\/)?(?:login|passport)(?:[/.\-]|$)/i.test(path) ||
            /^(?:login|passport)\./i.test(new URL(tab.url).hostname)) return blocked("login",slot.http,"redirect");
        return blocked(/verify|captcha|security/.test(path) ? "verify" : "redirect",slot.http);
      }
      if (!list && [404,410].includes(slot.http))
        return {unavailable:true,diagnostic:{reason:"unavailable",http:slot.http}};
      if (slot.http >= 400) return blocked("http",slot.http);
      const item = await chrome.tabs.sendMessage(slot.id,list ? {scan:true,once} : {renderedDetail:url})
        .catch(()=>null);
      if (!list && item?.blocked && item.diagnostic?.reason==="login") {
        // Confirm against the same loaded document, without navigating or submitting anything.
        const login=blocked("login",slot.http,item.diagnostic.signal);
        if (pendingLogin) return login;
        pendingLogin=login;
        partial=completeAt=undefined;
        continue;
      }
      if (item?.blocked) return blocked(item.diagnostic?.reason || "verify",slot.http);
      if (pendingLogin && !item?.title) continue;
      pendingLogin=undefined;
      if (list && item?.scanned && (!once || Array.isArray(item.jobs))) {
        if (once && (slot.denied || !await owned(slot))) return blocked("page");
        return item;
      }
      if (!list && item?.title) {
        if (!url.endsWith("/"+item.key+".html")) return blocked("redirect");
        const complete = item.description && item.experience && item.location && item.salary;
        if (complete && completeAt === undefined) completeAt = i;
        // The chat controls can render after the description. Keep the complete JD.
        const previous = partial;
        if (complete || completeAt === undefined)
          partial = {...item,diagnostic:{reason:"read",http:slot.http}};
        if ((!previous?.boss || !item.boss || previous.boss === item.boss) &&
            (!previous?.recruiterName || !item.recruiterName || previous.recruiterName === item.recruiterName)) {
          partial.contacted = previous?.contacted === true || item.contacted === true
            ? true : item.contacted ?? previous?.contacted;
          if (item.exchanged === true || previous?.exchanged === true) {
            partial.exchanged = true;
            partial.contacted = true;
          }
          partial.recruiterActivity ||= item.recruiterActivity || previous?.recruiterActivity;
        }
        if (completeAt !== undefined && (partial.exchanged === true || i - completeAt >= 3)) return partial;
      }
    }
    return pendingLogin || partial || blocked("timeout",slot.http);
  } catch (error) {
    if(error.loginSignal) return blocked("login",undefined,error.loginSignal);
    if(error.message==="请检查专窗登录或验证状态" || error.message==="访问受限，请检查专窗") return blocked("verify");
    return slots[kind]?.denied ? blocked("http",slots[kind].denied) : blocked("page");
  }
}
async function halt(kind,diagnostic={}) {
  const restricted=["login","verify"].includes(diagnostic.reason) || [401,403,429].includes(diagnostic.http);
  const stopDiscovery=kind==="list" || restricted;
  const status=restricted ? "采集暂停，请检查专窗登录、验证或访问限制" :
    kind==="detail" ? "岗位详情读取失败，请检查专窗" : "列表读取失败，请检查专窗";
  await release(kind);
  await store.set({detailAfter:Date.now()+60000,status}).catch(()=>{});
  if(restricted) await chrome.storage.session.set({contactPaused:true,sitePaused:true}).catch(()=>{});
  if(stopDiscovery) {
    reportEvent("blocked");
    await api("discovery",{enabled:false,blocked:true,reason:diagnostic.reason,http:diagnostic.http}).catch(()=>{});
  }
  return restricted;
}

async function processDetail(task) {
  const url=task.url || task, now=Date.now();
  let diagnostic={reason:"page"}, failure="", valid=false, item={}, restricted=false;
  try {
    try {
      await store.set({detailAfter:now+5000});
      const response=await rendered("detail",url);
      ({diagnostic={reason:"unknown"},...item}=response || {});
      if(item.blocked) {
        restricted=await halt("detail",diagnostic);
      } else if(item.unavailable) {
        await store.set({status:"岗位不可访问，已跳过"}).catch(()=>{});
      } else if(item.title && url.endsWith("/"+item.key+".html")) {
        failure="岗位同步失败";
        await api("jobs",[item]);
        failure="";
        valid=true;
      } else {
        await store.set({status:"未读取到岗位详情"}).catch(()=>{});
      }
    } catch {
      diagnostic={reason:failure ? "sync" : "page"};
      item={blocked:true};
    }
    if(task.ticket) {
      const receipt={ticket:task.ticket,unavailable:!!item.unavailable,
        result:item.blocked ? "blocked" : valid ? "read" : "empty",
        reason:diagnostic.reason,http:diagnostic.http};
      try {
        await api("detail_done",receipt);
      } catch(error) {
        failure="回执失败";
        throw error;
      }
    }
    return restricted;
  } finally {
    reportEvent(valid?"detail":"detailFailed");
    await logDetail(now,!!task.ticket,diagnostic,valid && item,failure).catch(()=>{});
    await release("detail");
    if(task.ticket && !failure && !item.blocked) await sleep(1500);
  }
}

// Called only between complete chat reads, while the worker already owns the workspace.
async function detailDuringChat() {
  const {detailAfter=0}=await store.get("detailAfter");
  if(Date.now()<detailAfter || reloading) return;
  if(await scanRecommendations()) return true;
  const task=await api("detail",{manualOnly:true,receipts:true});
  if(!task) return;
  if(await processDetail(task)) throw Error("blocked");
  return true;
}
// Serialize navigation and the entire observation period, including the send receipt.
let workspaceTail = Promise.resolve();
function inWorkspace(fn) {
  const task = workspaceTail.then(fn);
  workspaceTail = task.catch(()=>{});
  return task;
}
const CHAT_INTERVAL_MS=500;
async function collectMessages(ticket,targets,allThreads=false,checkDetail,deep=false) {
  const timed=new Set();
  let seenRows=0, stop, expected=0;
  const startedAt=Date.now();
  let probes=0,maxRows=0,scrollHeight=0,viewport=0;
  const stats=()=>({probes,maxRows,scrollHeight,viewport,elapsed:Date.now()-startedAt,expected});
  const absent=new Set(targets.filter(t=>t.missingBody).map(t=>t.pendingRef));
  const done=new Set(), unchanged=new Set(), unread=new Set();
  // Piggyback counters on existing receipts so progress does not generate site visits.
  const submit=data=>api("messages_done",{ticket,partial:true,jobs:[],seenRows,expected,
    processed:done.size+unchanged.size,...data});
  // A larger history can arrive after the most recent bubbles have stabilized.
  // Leave a short quiet period after each growth, bounded by the scan timeout.
  function historyProbe() {
    let height=allThreads ? 0 : undefined, changed=0;
    return {
      get height(){return height},
      waiting(value) {
        if(!allThreads || !value) return false;
        if(value>height) {height=value;changed=Date.now();}
        return Date.now()-changed<2000;
      }
    };
  }
  async function saveThread(thread,tab,read) {
    const messages=thread.chat?.messages || [];
    let result;
    for(let i=0;i===0 || i+1<messages.length;i+=49) {
      result=await submit({checkPosition:i+50>=messages.length,
        thread:{...thread,chat:thread.chat && {...thread.chat,messages:messages.slice(i,i+50)}}});
    }
    if(!result?.needsPosition || thread.unread) return;
    if(!thread.title) {reportEvent("positionMissing");return;}
    const detail=await readPosition(thread,tab,read);
    if(detail==="positionControl") {reportEvent("positionControl");return;}
    if(!detail) {reportEvent("reverseFailed");return;}
    await submit({position:{ref:thread.ref,detail}});
  }
  let indexed=false;
  const progress=(jobs=[],rows=0,confirmedRef)=>submit({jobs,rows,confirmedRef,clicked:true,panel:!!jobs.length});
  try {
    const tab=await workspaceTab("https://www.zhipin.com/web/geek/chat?ka=header-message","chat",allThreads);
    // A hidden tab may never deliver the list's intersection callbacks.
    // Activate only our own tab in the managed window. Do not focus the window.
    const activateChat=async()=>{
      const current=await chrome.tabs.get(tab.id);
      if(current.windowId!==tab.windowId || current.pinned) throw Error("window");
      if(current.active===false) await chrome.tabs.update(tab.id,{active:true});
    };
    await activateChat();
    const read=async options=>{
      const current=await chrome.tabs.get(tab.id).catch(()=>null);
      if(!current) throw Error("window");
      if(deniedTabs.has(tab.id) || [current.url,current.pendingUrl].some(url=>
        /^https?:\/\/(?:login\.|passport\.|www\.zhipin\.com\/(?:web\/)?(?:passport|login|verify|captcha|security)(?:[/?#]|$))/i.test(url||"")) ||
        /安全验证|访问验证|访问受限/.test(current.title||"")) throw Error("blocked");
      if(current.pendingUrl || current.pinned || current.windowId!==tab.windowId || !/^https:\/\/www\.zhipin\.com\/web\/geek\/chat\/?(?:[?#]|$)/.test(current.url)) throw Error("window");
      const page=await chrome.tabs.sendMessage(tab.id,{collectMessages:true,...options}).catch(error=>{
        if(options.reset) throw error;
        throw Error("channel");
      });
      if(page?.blocked) throw Error("blocked");
      if(!page || !Array.isArray(page.jobs)) throw Error("channel");
      return page;
    };
    for(let i=0;i<15;i++){
      await sleep(1000);
      if((await chrome.tabs.get(tab.id)).status==="complete") break;
    }
    await progress();
    let ready;
    try { ready=await read({reset:true}); } catch(e) { if(!/Receiving end does not exist|Could not establish connection/.test(e.message)) throw e; }
    if(!ready?.safeUnread || (allThreads && !ready.allThreads)) {
      await chrome.tabs.reload(tab.id);
      await sleep(1500);
      ready=await read({reset:true});
      if(!ready.safeUnread || (allThreads && !ready.allThreads)) throw Error("请刷新私信页");
    }
    if(deep && !(allThreads && ready.deepCapable && ready.twoPass && ready.backfillUp)) throw Error("channel");
    const retries=new Set();
    let listOnly=!!(ready.twoPass && allThreads);
    let previous="", stillSince=0, lastHeartbeat=Date.now();
    let next=Math.min(Date.now()+CHAT_INTERVAL_MS,(await chrome.storage.session.get("nextChatClick")).nextChatClick||0);
    let scrolling=true, stillLoading=0, returning=false, hold=false;
    let lastProgress=Date.now(), furthest=-1, checkAfter=0;
    const unreadRefs=new Set();
    let sampled=false, probedAt=-1, retriedAt=-1, partialList=false;
    while(true) {
      await sleep(Math.max(scrolling ? 500 : 0,next-Date.now()));
      if(!deep && checkDetail && Date.now()>=checkAfter) {
        const before=Date.now();
        if(await checkDetail()) {
          // Time spent on a different tab is not evidence that the chat list has stalled.
          const elapsed=Date.now()-before;
          lastProgress+=elapsed;
          if(stillSince) stillSince+=elapsed;
          if(stillLoading) stillLoading+=elapsed;
          await progress();
          lastHeartbeat=Date.now();
        }
        checkAfter=Date.now()+5000;
      }
      if(Date.now()-lastHeartbeat>15000){
        await progress();
        lastHeartbeat=Date.now();
      }
      const page=await read({ticket,allThreads,deep,listOnly,returning,hold,rescan:retriedAt>=0 && listOnly,sample:!deep && listOnly && !sampled,targets:indexed?undefined:targets,done:[...done,...unchanged]});
      sampled=!!page.selected;
      maxRows=Math.max(maxRows,page.rows||0);
      if(listOnly && page.height) {scrollHeight=page.height;viewport=page.viewport||0;}
      if(listOnly && page.total) expected=Math.max(expected,page.total);
      if(page.snapshots?.length) {
        indexed=true;
        for(const {chatRow} of page.snapshots) absent.delete(chatRow.ref);
        if(listOnly) for(const {chatRow} of page.snapshots) {
          if(chatRow.unread) unreadRefs.add(chatRow.ref);
          else unreadRefs.delete(chatRow.ref);
        }
        if(page.seen>seenRows) {lastProgress=Date.now();previous="";}
        seenRows=Math.max(seenRows,page.seen||0);
        for(let i=0;i<page.snapshots.length;i+=50) {
          const receipt=await submit({snapshots:page.snapshots.slice(i,i+50)})
            .catch(()=>{throw Error("snapshot")});
          if(deep) for(const ref of receipt?.resume || []) if(!done.has('list:'+ref)) unchanged.add("list:"+ref);
          if(deep) for(const ref of receipt?.refresh || []) unchanged.delete("list:"+ref);
        }
        if(!page.selected && !listOnly && page.position===undefined) continue;
      }
      indexed=Array.isArray(page.unchanged);
      for(const key of page.unchanged || []) unchanged.add(key);
      const flags=[];
      for(const key of page.unread || []) {
        const t=targets.find(t=>t.key===key);
        if(!t || unread.has(key)) continue;
        unread.add(key);
        done.add(key);
        unchanged.delete(key);
        flags.push({key,boss:t.boss});
      }
      const times=(page.times || []).filter(t=>!timed.has(t.key));
      for(const t of times) timed.add(t.key);
      if(flags.length || times.length) await submit({unread:flags,times});
      if(!page.selected) {
        scrolling=true;
        if(returning && page.top && !page.loading) break;
        const now=Date.now();
        const cursor=JSON.stringify([page.position,page.height,page.rows,page.tail]);
        const moved=cursor!==previous;
        if(moved || page.loading) stillSince=now;
        const distance=returning ? -page.position : page.position;
        if(distance>furthest) {
          furthest=distance;
          lastProgress=now;
        }
        // A slow virtual page can append rows without changing its height. Wait passively.
        const complete=page.end || (listOnly && expected>0 && seenRows>=expected && page.bottom);
        const stable=page.bottom && !page.loading && now-stillSince>=10000;
        if(listOnly && stable && !complete && page.position>1 && probedAt!==seenRows && probes<3) {
          // Re-enter the bottom threshold once per stalled list size.
          probedAt=seenRows;
          probes++;
          await read({probe:true,ticket,listOnly:true,allThreads});
          previous="";hold=false;stillSince=lastProgress=now;
          continue;
        }
        // An initial page of mounted rows is not evidence of a complete list.
        // A second pass from the top lets lazy/virtual lists rebuild their observers.
        if(listOnly && stable && !complete && absent.size && retriedAt<0 && ready.rescan) {
          retriedAt=seenRows;
          probes++;
          await activateChat();
          await read({reset:true,ticket,listOnly:true,allThreads});
          previous="";hold=false;stillSince=lastProgress=now;furthest=-1;
          continue;
        }
        if(!returning && (complete || stable)) {
          if(listOnly) {
            if(expected>seenRows && (!ready.backfillUp || !seenRows)) throw Error("short");
            if(!seenRows && !page.end) throw Error("missing");
            stop=expected>seenRows ? "short" : complete ? "end" : "stable";
            if(!seenRows) break;
            if(!deep && unreadRefs.size===seenRows) {
              for(const ref of unreadRefs) {done.add("list:"+ref);unread.add("list:"+ref);}
              if(!page.top) await read({reset:true});
              break;
            }
            await submit({listed:seenRows,stop});
            returning=!!ready.backfillUp;
            if(!returning) await read({reset:true});
            previous="";listOnly=false;stillLoading=0;hold=false;
            lastProgress=now;furthest=-Infinity;
            continue;
          }
          break;
        }
        // Never suppress every subsequent scroll after one missed movement.
        hold=!hold && !moved && !page.loading;
        previous=cursor;
        if(page.loading) {
          if(!stillLoading) stillLoading=now;
          if(now-stillLoading>30000) throw Error("loading");
        } else {
          stillLoading=0;
          if(now-lastProgress>30000) {
            if(!listOnly || !seenRows || !ready.backfillUp) throw Error("scroll");
            partialList=true;
            stop="scroll";
            await submit({listed:seenRows,stop});
            listOnly=false;returning=true;hold=false;previous="";
            lastProgress=now;furthest=-Infinity;
          }
        }
        continue;
      }
      scrolling=false;
      hold=false;
      previous="";
      lastProgress=Date.now();
      if(deep) {
        if(!page.thread || page.thread.unread) throw Error("channel");
        next=Date.now()+CHAT_INTERVAL_MS;
        await chrome.storage.session.set({nextChatClick:next});
        let previous, stable=0, height=0, complete=false, last, discontinuous=false;
        // Keep each new window before another scroll can evict its bubbles.
        for(let attempt=0;attempt<120;attempt++) {
          await sleep(500);
          if(attempt && attempt%20===0) await progress();
          const {thread}=await read({thread:page.thread,historyHeight:height});
          const messages=thread?.chat?.messages;
          if(!messages?.length || thread.ref!==page.thread.ref || thread.unread) {
            stable=0;
            if(attempt>=19) break;
            continue;
          }
          const body=JSON.stringify(messages);
          if(body!==previous) {
            const before=last?.chat.messages;
            if(before && (messages.length<before.length || !before.every((m,i)=>{
              const current=messages[messages.length-before.length+i];
              return current.text===m.text && current.sender===m.sender && current.key===m.key;
            })))
              discontinuous=true;
            for(let i=0;i===0 || i+1<messages.length;i+=49)
              await submit({thread:{...thread,chat:{...thread.chat,messages:messages.slice(i,i+50)}}});
            previous=body;
            stable=0;
          } else stable++;
          last=thread;
          if(thread.historyHeight>height) {height=thread.historyHeight;stable=0;}
          if(thread.chat.first && stable>=2) {complete=!discontinuous;break;}
          if(stable>=10) break;
        }
        const messages=last?.chat.messages || [];
        const receipt=await submit({audit:{ref:page.thread.ref,complete,length:messages.length,
          tail:messages.at(-1)?.text,preview:last?.preview}});
        if(receipt?.verified || retries.has(page.selected)) done.add(page.selected);
        else retries.add(page.selected);
        lastHeartbeat=Date.now();
        continue;
      }
      if(page.thread) {
        let thread=page.thread;
        if(thread.unread) unread.add(page.selected);
        else {
          next=Date.now()+CHAT_INTERVAL_MS;
          await chrome.storage.session.set({nextChatClick:next});
          let priorBody;
          const history=historyProbe();
          for(let attempt=0;attempt<60;attempt++) {
            await sleep(500);
            if(attempt && attempt%20===0) await progress();
            const result=await read({thread:page.thread,historyHeight:history.height});
            if(result.thread) {
              const previous=thread;
              thread=result.thread;
              if(!thread.chat?.messages?.length && previous.chat?.messages?.length &&
                 thread.ref===previous.ref && !thread.unread &&
                 ["boss","jobKey","title"].every(k=>!thread[k] || !previous[k] || thread[k]===previous[k]))
                thread={...thread,chat:previous.chat};
            }
            const body=JSON.stringify(thread.chat?.messages);
            if(history.waiting(result.thread?.historyHeight)) continue;
            if(thread.chat?.messages?.length && body===priorBody && (thread.title || attempt>=5)) break;
            if(attempt>=15) break;
            priorBody=body;
          }
        }
        // An empty sample is still eligible for the normal pass, with a fresh unread check.
        if(!listOnly || thread.unread || thread.chat?.messages?.length) done.add(page.selected);
        await saveThread(thread,tab,read);
        lastHeartbeat=Date.now();
        continue;
      }
      const target=targets.find(t=>t.key===page.selected);
      if(!target || done.has(target.key)) throw Error();
      unchanged.delete(target.key);
      next=Date.now()+CHAT_INTERVAL_MS;
      await chrome.storage.session.set({nextChatClick:next});
      const choices=page.choices ? targets.filter(t=>page.choices.includes(t.key)) : [target];
      let job,alternate,priorBody;
      const history=historyProbe();
      for(let attempt=0;attempt<60;attempt++) {
        await sleep(500);
        if(attempt && attempt%20===0) await progress();
        const opened=await read({target:{...target,choices},fallback:page.fallback,historyHeight:history.height});
        if(opened.thread) alternate=opened.thread;
        const loading=history.waiting(opened.thread?.historyHeight || opened.historyHeight);
        if(!loading && alternate?.chat?.messages?.length && attempt>=2) break;
        const candidate=opened.jobs.find(j=>choices.some(t=>j.key===t.key && j.boss===t.boss) && j.chat?.messages?.length);
        if(candidate) {
          job=candidate;
          const body=JSON.stringify(job.chat.messages);
          if(!allThreads || (!loading && priorBody===body)) break;
          priorBody=body;
        }
        if(!loading && attempt>=15) break;
      }
      // Leave an empty first-pass sample eligible for the return pass and its unread check.
      if(!listOnly || job || alternate?.chat?.messages?.length) done.add(target.key);
      if(!job && alternate) {
        await saveThread(alternate,tab,read);
        lastHeartbeat=Date.now();
        continue;
      }
      const matched=job || (choices.length===1 && target);
      if(page.avatar && matched) await submit({
        portrait:{key:matched.key,boss:matched.boss,source:page.avatar}});
      if(job) {
        const messages=job.chat.messages;
        for(let i=0;i===0 || i+1<messages.length;i+=49) {
          await progress([{...job,chat:{...job.chat,messages:messages.slice(i,i+50)}}],page.rows,i===0 ? page.fallback?.ref : undefined);
        }
      } else await progress();
      lastHeartbeat=Date.now();
    }
    // The list may expose only the most recent contacts. Resolve missing read
    // rows through the site's sidebar, requiring the original full reference.
    if(ready.lookupCapable && allThreads && absent.size) {
      const groups=new Map();
      for(const ref of absent) {
        if(!ref.startsWith("[")) continue;
        let parts;
        try {parts=JSON.parse(ref)} catch {continue}
        if(!Array.isArray(parts) || parts.length!==4 || !parts[0]) continue;
        const company=parts[1];
        if(typeof company!=="string" || company.trim().length<2 || company.length>80) continue;
        if(!groups.has(company)) groups.set(company,new Set());
        groups.get(company).add(ref);
      }
      let searching=false;
      try {
        for(const [company,refs] of groups) {
          await progress();
          searching=true;
          if(!(await read({ticket,findMissing:company})).lookup) break;
          await sleep(1200);
          let misses=0;
          while(refs.size && misses<3) {
            await sleep(Math.max(500,next-Date.now()));
            const {thread}=await read({ticket,lookupRefs:[...refs]});
            if(!thread) {misses++;continue;}
            if(thread.unread || !refs.delete(thread.ref)) break;
            next=Date.now()+CHAT_INTERVAL_MS;
            await chrome.storage.session.set({nextChatClick:next});
            if(deep) await submit({snapshots:[{chatRow:thread}]});
            let last,previous,height=0,stable=0;
            for(let i=0;i<40;i++) {
              await sleep(500);
              if(i===20) await progress();
              const result=(await read({thread,historyHeight:height})).thread;
              if(!result || result.ref!==thread.ref || result.unread || !result.chat?.messages?.length) continue;
              const body=JSON.stringify(result.chat.messages);
              if(body===previous && !(result.historyHeight>height)) stable++;
              else stable=0;
              height=Math.max(height,result.historyHeight||0);
              previous=body;last=result;
              if(stable>=(result.chat.first?2:6)) break;
            }
            if(!last) continue;
            const messages=last.chat.messages;
            for(let i=0;i===0 || i+1<messages.length;i+=49)
              await submit({thread:{...last,chat:{...last.chat,messages:messages.slice(i,i+50)}}});
            if(deep) await submit({audit:{ref:last.ref,length:messages.length,tail:messages.at(-1).text,
              preview:last.preview,complete:false}});
            absent.delete(last.ref);
            done.add("list:"+last.ref);
            seenRows++;
          }
        }
      } finally {
        if(searching) await read({ticket,clearLookup:true}).catch(()=>{});
      }
    }
    if(partialList) throw Error("scroll");
    if(stop==="short" && seenRows<expected) throw Error("short");
    if(stop==="short") stop="end";
  } catch(error) {
    stop=["loading","scroll","missing","short","window","channel","snapshot","blocked"].includes(error.message)?error.message:undefined;
    if(error.message==="blocked") {
      await chrome.storage.session.set({contactPaused:true,sitePaused:true});
      await api("discovery",{enabled:false,blocked:true,reason:"verify"}).catch(()=>{});
    }
    return api("messages_done",{ticket,...stats(),seenRows,stop,absent:absent.size,blocked:true,attempted:done.size-unread.size,unreadCount:unread.size});
  }
  return api("messages_done",{ticket,...stats(),seenRows,stop,absent:absent.size,attempted:done.size-unread.size,unreadCount:unread.size,unchanged:unchanged.size});
}
// The thread is already committed before a separate detail lookup begins.
async function readPosition(thread,tab,read) {
  let detail;
  if(thread.jobKey && /^[\w-]{1,128}$/.test(thread.jobKey)) {
    detail=await rendered("detail","https://www.zhipin.com/job_detail/"+thread.jobKey+".html");
    await release("detail");
  } else {
    const children=new Set();
    const created=t=>{if(t.openerTabId===tab.id && t.windowId===tab.windowId) children.add(t.id)};
    chrome.tabs.onCreated.addListener(created);
    try {
      if(!(await read({openPosition:thread})).clicked) return "positionControl";
      for(let i=0;i<20;i++) {
        await sleep(500);
        if(!children.size) continue;
        if(children.size!==1) return;
        const [id]=children;
        const child=await chrome.tabs.get(id).catch(()=>null);
        if(!child || child.pinned || child.windowId!==tab.windowId || child.openerTabId!==tab.id) return;
        if(deniedTabs.has(id) || /login|passport|captcha|verify|security/.test(child.url||"")) throw Error("blocked");
        if(child.pendingUrl || child.status!=="complete") continue;
        const match=/^https:\/\/www\.zhipin\.com\/job_detail\/([\w-]+)\.html(?:[?#]|$)/.exec(child.url);
        if(!match) return;
        const item=await chrome.tabs.sendMessage(id,{renderedDetail:child.url}).catch(()=>null);
        if(item?.blocked) throw Error("blocked");
        if(item?.key!==match[1] || !item.title) continue;
        detail=item;
        if(!item.description && i<19) continue;
        const current=await chrome.tabs.get(id);
        if(children.size!==1 || current.pinned || current.pendingUrl || current.url!==child.url ||
          current.windowId!==tab.windowId || current.openerTabId!==tab.id) return;
        if(item.title===thread.title && (!thread.company || item.company===thread.company) &&
          (!thread.boss || !item.boss || item.boss===thread.boss) && (!item.recruiterName || item.recruiterName===thread.name))
          await chrome.tabs.remove(id).catch(()=>{});
        break;
      }
    } finally {
      chrome.tabs.onCreated.removeListener(created);
    }
  }
  if(detail?.blocked) throw Error("blocked");
  if(!detail?.key || detail.title!==thread.title || thread.jobKey && detail.key!==thread.jobKey ||
      thread.company && detail.company && thread.company!==detail.company ||
      thread.boss && detail.boss && thread.boss!==detail.boss ||
      detail.recruiterName && detail.recruiterName!==thread.name) return;
  const current=(await read({thread})).thread;
  if(current?.ref!==thread.ref || current.unread || current.title!==thread.title ||
    current.jobKey && current.jobKey!==detail.key || current.boss && detail.boss && current.boss!==detail.boss) return;
  const {key,title,company,boss,recruiterName,description,location,salary,experience}=detail;
  return {key,title,company,boss,recruiterName,description,location,salary,experience};
}

// Only the local queue is polled frequently. A site visit requires a separate budget.
async function scheduledContactCheck(active) {
  if(checkingContacts || busy || reloading) return;
  const storage=chrome.storage.session;
  const {lastContact=0,contactPaused,managedTabs}=await storage.get(["lastContact","contactPaused","managedTabs"]);
  if(contactPaused || !managedTabs || (!active && !managedTabs.contacts)) return;
  const now=Date.now();
  if(now-lastContact<(active ? 90000 : 900000)) return;
  await storage.set({lastContact:now});
  await checkContacts(true);
}
async function scheduledRecommendations(active,executing) {
  const {recommendAfter=0}=await store.get("recommendAfter");
  const now=Date.now();
  if(now<recommendAfter || executing || reloading || busy || checkingContacts) return;
  if((await chrome.storage.session.get("contactPaused")).contactPaused) return;
  if(!active && await api("discovery",{enabled:true})!==true) return;
  await store.set({recommendAfter:now+3*60*60*1000});
  if(!active) reportEvent("scheduled");
}
// A manual discovery shares the same 15-second server budget during long batches.
async function scanRecommendations() {
  if(await api("scan")!==true) return false;
  const result=await rendered("list",listUrl);
  if(result.blocked) {
    if(await halt("list",result.diagnostic)) throw Error("blocked");
  } else reportEvent("scan");
  return true;
}
let connectionDelay=5000;
async function listenDetails() {
  if (listening || reloading) return;
  listening = true;
  try {
    if (!(await store.get("token")).token) return;
    let claimAfter=0;
    while (!reloading) {
      const {detailAfter = 0} = await store.get("detailAfter");
      if (detailAfter > Date.now()) {
        await sleep(Math.min(15000,detailAfter-Date.now()));
        continue;
      }
      const {contactPaused,contactsReady,sitePaused}=await chrome.storage.session.get(["contactPaused","contactsReady","sitePaused"]);
      if(sitePaused) {
        // Remain reachable for local reloads. Only a successful manual check resumes site work.
        const signal=await api("detail_wait");
        if(signal==="reload") await checkReload();
        if(signal===true) await sleep(1000);
        continue;
      }
      const command=await api("discovery",{once:true,messages:true,batchChats:true,safeUnread:true,
        allThreads:true,deepCapable:true,bootstrap:true,paused:!!contactPaused,contactsReady});
      connectionDelay=5000;
      if(command?.startupContacts) {
        reportEvent("startup");
        const ok=await inWorkspace(()=>checkContacts(false,true));
        if(ok) await chrome.storage.session.set({contactsReady:command.startupContacts});
        continue;
      }
      const active=command?.startupDeferred ? command.active : command;
      if(active?.messageTicket) {
        reportEvent("chat");
        await inWorkspace(()=>collectMessages(active.messageTicket,active.targets,active.allThreads,active.deep===true ? undefined : detailDuringChat,active.deep===true));
        continue;
      }
      if (active?.waiting) {
        await sleep(1000);
        continue;
      }
      if (active?.ticket) {
        await release("list");
        const result = await inWorkspace(()=>rendered("lookup",lookupUrl(active)));
        if (result.blocked) await halt("lookup",result.diagnostic);
        else await release("lookup");
        reportEvent(result.blocked?"lookupFailed":"lookup");
        await api("discover_done",{
          ticket:active.ticket, jobs:result.jobs, error:result.diagnostic?.reason
        });
        continue;
      }
      if (!active) await release("list");
      if(Date.now()>=claimAfter) {
        await poll();
        claimAfter=Date.now()+5000;
      }
      if(active && await inWorkspace(()=>scanRecommendations())) continue;
      const task = await api("detail", {manualOnly:true, receipts:true});
      if (!task) {
        await release("detail");
        const {deliveryActiveUntil=0}=await store.get("deliveryActiveUntil");
        const executing=deliveryActiveUntil>Date.now();
        if(!command?.startupDeferred) await inWorkspace(()=>scheduledContactCheck(executing));
        await scheduledRecommendations(active,executing);
        if (active) {
          await sleep(5000);
        } else if(executing) {
          await sleep(5000);
        } else {
          const signal = await api("detail_wait");
          if (signal === "reload") await checkReload();
          else if (signal === true) claimAfter=0;
        }
        continue;
      }
      await inWorkspace(()=>processDetail(task));
    }
  } catch (error) {
    await store.set({status:"补采连接中断，请检查 App 和扩展版本"});
    connectionDelay=Math.min(connectionDelay*2,60000);
  } finally {
    await release("detail");
    await release("list");
    listening = false;
    if (!reloading && (await store.get("token")).token) setTimeout(listenDetails,connectionDelay);
  }
}
initialReload.then(()=>{
  if (!reloading) autoPair().finally(listenDetails);
});
async function poll() {
  if (busy || reloading) return;
  let claimed=false;
  busy = true;
  try {
    if (!(await store.get("token")).token) return;
    await inWorkspace(async()=>{
    // Check the existing delivery page before claiming another authorized job.
    const {managedTabs={},sitePaused}=await chrome.storage.session.get(["managedTabs","sitePaused"]);
    if(sitePaused) return;
    const saved=managedTabs.delivery;
    if(saved) {
      const current=await chrome.tabs.get(saved.id).catch(()=>null);
      if(current && current.windowId===saved.windowId && !current.pinned) {
        if(deniedTabs.has(current.id) || /login|passport|captcha|verify|security/.test(current.url || ""))
          throw Error("投递暂停，请检查专窗登录或验证状态");
        if(belongs(current,saved)) await checkTabReady(current);
      }
    }
    const job = await api("claim_v3");
    if (!job) return;
    claimed=true;
    reportEvent("claim");
    await store.set({deliveryActiveUntil:Date.now()+120000,running:true,status:job.title});
    let result;
    try {
      const tab = await workspaceTab(job.url);
      for (let i = 0; i < 30; i++) {
        await sleep(500);
        if ((await chrome.tabs.get(tab.id)).status === "complete") break;
      }
      const current=await chrome.tabs.get(tab.id);
      if(deniedTabs.has(tab.id) || !belongs(current,{...tab,url:job.url}) || current.status!=="complete" || current.pendingUrl)
        throw Error("投递标签页已变化");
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
    if(result.quota) await chrome.storage.session.set({contactPaused:true});
    await store.set({ status: result.detail });
    });
  } catch (e) {
    await store.set({ status: String(e) + "，请检查队列" });
  } finally {
    busy = false;
    if(claimed) await store.set({running:false});
  }
}
async function deliver(job) {
  const wait = () => new Promise((r) => setTimeout(r, 500));
  const stages = {conversation:"none",text:"none",attachment:"none"};
  const expired = () => job.expires && Date.now() >= job.expires * 1000;
  const quota = () => [...document.querySelectorAll('[role="alert"],[role="dialog"],.dialog-wrap,.toast,.tip-text,.dialog-content')]
    .some(el => el.getClientRects().length && /(?:今日|今天|当日|每日|当天).{0,18}(?:沟通|打招呼|联系|次数|额度).{0,16}(?:上限|用完|耗尽|已满|不足)|(?:沟通|打招呼).{0,10}(?:额度|次数).{0,8}(?:用完|上限|耗尽)/.test(el.innerText || ""));
  const review = (detail) => ({...stages, state:"review", detail});
  // Older apps treat skipped as proof of prior contact. Fall back to review there.
  const precheck = (detail) => ({...review(detail), precheckFailed:true});
  const exhausted = () => ({...review("平台提示今日沟通额度已耗尽，请核实本次结果"), quota:true});
  const visible = (q) =>
    [...document.querySelectorAll(q)].filter((x) => x.getClientRects().length);
  const same = () =>
    location.href.split("?")[0] === job.url &&
    document
      .querySelector(".job-banner h1,.job-primary h1,.job-detail-header .job-name,.job-detail-header h1,.job-detail-box .job-name,h1.job-name")
      ?.textContent.trim() === job.title;
  const identity = "[data-boss-id],[data-bossid],[data-encrypt-boss-id]";
  const owners = [".job-boss-info", ".job-banner", ".job-primary", ".job-detail-header", ".job-boss", ".job-op", ".job-btn-container"]
    .flatMap(scope => identity.split(",").flatMap(attr => [scope + attr, scope + " " + attr])).join(",");
  const entry = ".btn-startchat,.op-btn-chat,:is(.job-banner,.job-primary,.job-detail-header,.job-op,.job-btn-container) :is(a,button,.btn,[role=button],.btn-chat,.job-chat-btn,.chat-btn)";
  const inDetail = el => !el.closest?.(".job-card-wrapper,.job-card-wrap,.job-card-box,.job-card-container") &&
    (!el.checkVisibility || el.checkVisibility({visibilityProperty:true,opacityProperty:true}));
  const label = el => (el.innerText || el.textContent || "").replace(/[\s\u200b-\u200d\ufeff]+/g, "");
  let button, reason;
  // Only retry observation. A click may immediately send the platform greeting.
  for (let attempt = 0; attempt < 10; attempt++) {
    await wait();
    if (expired()) return review("已过北京时间执行日");
    if (quota()) return exhausted();
    if (location.href.split("?")[0] !== job.url) return precheck("岗位地址不匹配");
    if (!same()) { reason = "岗位标题缺失或不匹配"; continue; }
    // The detail page wraps its anchor in a second .btn with the same text.
    const candidates = visible(entry).filter(el => inDetail(el) &&
      !el.matches?.(".btn-startchat-wrap") &&
      ["立即沟通","继续沟通","已沟通","继续聊天"].includes(label(el)));
    if (candidates.length > 1) return precheck("存在多个可见沟通入口");
    const target = candidates[0];
    if (!target) { reason = "未找到可见的立即沟通或继续沟通按钮"; continue; }
    if (target.matches?.(":disabled,[aria-disabled=true]")) { reason = "沟通按钮不可用"; continue; }
    const ids = new Set();
    // Read only the destination of the primary job action. Never follow it.
    if (target.matches?.(".job-op .btn-container .btn-startchat-wrap > a.btn-startchat[redirect-url]")) {
      let destination;
      try { destination = new URL(target.getAttribute("redirect-url"), location.href); }
      catch { return precheck("沟通入口地址无效"); }
      const params = destination.searchParams;
      if (destination.origin !== "https://www.zhipin.com" ||
          params.getAll("jobId").length !== 1 || params.getAll("id").length !== 1 ||
          !params.get("jobId") || !job.url.endsWith("/" + params.get("jobId") + ".html"))
        return precheck("沟通入口与当前岗位不符");
      if (params.get("id")) ids.add(params.get("id"));
    }
    const nodes = [target, target.closest?.(identity), target.parentElement?.closest(identity), ...visible(owners).filter(inDetail)];
    for (const node of nodes) {
      const data = node?.dataset;
      for (const id of [data?.encryptBossId, data?.encryptbossid, data?.bossId, data?.bossid])
        if (id?.trim()) ids.add(id.trim());
    }
    if (ids.size > 1) return precheck("页面招聘者标识冲突");
    if (ids.size && !ids.has(job.boss)) return precheck("招聘者标识与授权不匹配");
    if (label(target) !== "立即沟通")
      return { ...stages,state: "skipped", detail: "已经沟通" };
    if (!ids.size) { reason = "未找到招聘者标识"; continue; }
    button = target;
    break;
  }
  if (!button) return precheck(reason);
  const mineSelector = ".item-myself,.message-item.mine,.message-item-right";
  const previous = new Set(document.querySelectorAll(mineSelector));
  const started = Date.now();
  stages.conversation = "unknown";
  stages.text = "unknown";
  button.click();
  for (let i = 0; i < 15; i++) {
    await wait();
    if (quota()) return exhausted();
    if (job.platformDefault && !job.image && same() && label(button) === "继续沟通") {
      // A changed button alone can also mean that a conversation was opened.
      for (const msg of visible(mineSelector)) {
        const box = msg.closest("[data-boss-id],[data-bossid],[data-encrypt-boss-id]");
        if (!box || (box.dataset.bossId || box.dataset.bossid || box.dataset.encryptBossId) !== job.boss ||
            (box.dataset.jobId && !job.url.endsWith("/"+box.dataset.jobId+".html")) ||
            previous.has(msg) || msg.matches(".failed,.sending,.error,[data-status='failed'],[data-status='sending']") ||
            msg.querySelector(".send-fail,.send-error,.sending,.message-fail,.resume-card,.image-message")) continue;
        const receipt = msg.querySelector(".message-status,.send-status,.msg-status,.read-status")?.innerText?.trim();
        const raw = msg.dataset.timestamp || msg.dataset.time;
        if (raw && !(Number(raw)*(raw.length===10?1000:1) >= Math.floor(started/1000)*1000 &&
            Number(raw)*(raw.length===10?1000:1) <= Date.now()+1000)) continue;
        if (/^(已发送|已读|对方已读)$/.test(receipt) && msg.querySelector(".text,.message-text,.text-content")?.innerText?.trim())
          return {...stages,conversation:"ok",text:"ok",state:"sent",detail:"沟通按钮已更新，已核对本人招呼回执"};
      }
    }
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
    stages.conversation="ok";
    const mine = () => [...root.querySelectorAll(mineSelector)];
    const initial = new Set(mine());
    const fresh = (el) => {
      if (previous.has(el)) return false;
      const raw = el.dataset?.timestamp || el.dataset?.time;
      if (!raw) return !initial.has(el);
      // BOSS may report only whole seconds.

      const at = Number(raw) * (raw.length === 10 ? 1000 : 1);
      return Number.isFinite(at) && at >= (raw.length === 10 ? Math.floor(started/1000)*1000 : started) && at <= Date.now() + 1000;
    };
    if (!job.platformDefault) {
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
      if (quota()) return exhausted();
      if (expired() || (root.dataset.bossId || root.dataset.bossid)!==job.boss) return review("发送条件已变化");
      send.click();
    }
    for (let n = 0; n < 10; n++) {
      await wait();
      if (quota()) return exhausted();
      if (!same() || !root.isConnected || (root.dataset.bossId || root.dataset.bossid)!==job.boss) return review("会话已变化");
      if (
        mine().some(
          (el) =>
            (job.platformDefault ? fresh(el) && !!el.innerText?.trim() : el.innerText.trim() === job.body) &&
            !el.matches?.(".error,.failed,.sending,.send-fail,[data-status='failed'],[data-status='sending']") &&
            !/发送失败|发送中/.test(el.querySelector(".message-status,.send-status,.msg-status")?.innerText || "") &&
            !el.querySelector(".error,.failed,.sending,.send-error,.send-fail,.message-fail"),
        )
      ) {
        stages.text="ok";
        if (!job.image)
          return { ...stages,state: "sent", detail: job.platformDefault ? "已观察到平台招呼消息" : "已检测到本人消息气泡" };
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
        if (expired()) return review("文字已确认，附件已过期");
        stages.attachment="unknown";
        files[0].files = dt.files;
        files[0].dispatchEvent(new Event("change", { bubbles: true }));
        for (let i = 0; i < 16; i++) {
          await wait();
          if (quota()) return exhausted();
          if (!valid()) break;
          if (
            images().some(
              (img) => !before.has(img) && !img.closest(".error,.failed"),
            )
          )
            return { ...stages,attachment:"ok",state: "sent", detail: "已检测到文字和图片气泡" };
        }
        return review("文字已发，请核实图片是否发送成功，勿重复投递");
      }
    }
    break;
  }
  return review(stages.conversation==="ok" ? "会话已打开，未确认新消息" : "已点击立即沟通，未取得会话回执");
}

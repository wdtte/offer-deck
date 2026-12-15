const found = new Map();
const companyImages = new Map();
function record(jobs, upload = true) {
  const changed = [];
  for (const j of jobs) {
    const company = typeof j.company === "string" ? j.company.trim() : "";
    if (company && typeof j.logo === "string" && j.logo.length < 2048 &&
        /^(?:https?:)?\/\/|^\/(?!\/)/i.test(j.logo) && companyImages.get(company) !== j.logo) {
      companyImages.set(company, j.logo);
      changed.push({company, logo:j.logo});
    }
    if (!j.title || !j.key) continue;
    const item = found.get(j.key) || {},
      before = JSON.stringify(item);
    if ((j.boss && item.boss && j.boss !== item.boss) ||
        (j.recruiterName && item.recruiterName && j.recruiterName !== item.recruiterName)) {
      delete item.recruiterName;
      delete item.recruiterRole;
      delete item.recruiterActivity;
    }
    if (company && item.company !== company) delete item.logo;
    if (!company && typeof j.logo === "string" && j.logo.length < 2048 && !j.logo.startsWith("data:"))
      item.logo = j.logo;
    for (const k of [
      "key",
      "title",
      "company",
      "salary",
      "location",
      "experience",
      "description",
      "boss",
      "recruiterName",
      "recruiterRole",
      "recruiterActivity",
    ])
      if (typeof j[k] === "string" && j[k].trim()) {
        if (k === "salary" && /[\ue000-\uf8ff]/.test(j[k])) continue;
        if (k === "description" && item[k] && j[k].endsWith("…")) continue;
        item[k] = j[k].trim();
      }
    // A relation-only update may have arrived before the first job insert.
    if (j.exchanged === true || exchanges.has(j.key)) {
      item.exchanged = true;
      item.contacted = true;
    }
    const contact = observed.get(j.key);
    if (typeof j.contacted === "boolean" || typeof contact === "boolean")
      item.contacted = item.contacted === true || contact === true || j.contacted === true;
    if (Array.isArray(j.tags) && j.tags.length)
      item.tags = [...new Set([...(item.tags || []), ...j.tags])].slice(0,64);
    found.set(j.key, item);
    if (JSON.stringify(item) !== before) changed.push(item);
  }
  if (upload && changed.length) chrome.runtime.sendMessage({ jobs: changed });
}
const observed = new Map();
const exchanges = new Set();
function syncContacts(jobs) {
  const changes = new Map();
  for (const job of jobs) {
    const {key} = job;
    const contacted = job.exchanged === true || job.contacted;
    if (typeof key !== "string" || !/^[\w-]+$/.test(key) || typeof contacted !== "boolean") continue;
    if (job.exchanged === true && !exchanges.has(key)) {
      exchanges.add(key);
      changes.set(key, {key, contacted:true, exchanged:true});
      observed.set(key, true);
      continue;
    }
    if (observed.get(key) === true || observed.get(key) === contacted) continue;
    observed.set(key, contacted);
    changes.set(key, {key, contacted});
  }
  if (changes.size) chrome.runtime.sendMessage({jobs: [...changes.values()]});
}
let pendingPage = [];
let leftRecommendations = false;
function onSearchPage() {
  return new URLSearchParams(location.search).getAll("query").some(Boolean);
}
window.addEventListener("message", (e) => {
  if (
    e.source === window &&
    e.data?.type === "jobdesk" &&
    Array.isArray(e.data.jobs)
  ) {
    if (/^\/web\/geek\/(chat|recommend)\/?$/.test(location.pathname)) return;
    syncContacts(e.data.jobs);
    if (location.pathname.startsWith("/web/geek/job") && onSearchPage()) leftRecommendations = true;
    if (location.pathname.startsWith("/web/geek/job"))
      pendingPage = pendingPage.concat(e.data.jobs).slice(-500);
    else if (location.pathname.startsWith("/job_detail/"))
      pendingPage = pendingPage.concat(e.data.jobs.filter(job => job.key === key(location.href))).slice(-20);
  }
});
const key = (url) => url?.match(/job_detail\/([\w-]+)\.html/)?.[1];
function skillTags(root) {
  const nodes = root.querySelectorAll(
    ".job-keyword-list li,.job-keyword-list > span,.job-detail-section .job-tags > *, .job-sec .job-tags > *, .job-detail .job-tags > *, .job-card-footer .tag-list > *, .job-card-footer .tags > *, .job-card-box .job-tags > *"
  );
  // textContent also includes hidden branding embedded between the skill characters.
  return [...new Set(Array.from(nodes, node=>(node.innerText ?? node.textContent).trim()).filter(Boolean))];
}
const experience = (root) =>
  [
    ...root.querySelectorAll(
      ".job-limit .text-city + .text-exper,.job-limit .text-exper,.job-banner .text-exper,.job-banner p span,.job-primary p span,.job-info .tag-list li,.job-card-left .tag-list li,.job-banner .tag-list li,.job-primary .tag-list li,.job-info .job-limit span,.job-detail-header .tag-list li,.job-card-body .tag-list li,.job-experience,.job-exp",
    ),
  ]
    .map((node) => node.textContent.trim())
    .find((text) =>
      /^(?:经验不限|不限经验|无需经验|应届.*|在校.*|经验\s*\d+年.*|\d+\s*(?:[-–—至~]\s*\d+)?\s*年(?:以上|以下|以内|经验)?)$/.test(text),
    );
function companyLogo(root) {
  const img = root.querySelector(".company-logo img,.company-info img,.company-item img,.company-logo-box img,.sider-company img,img.company-logo,.brand-logo img,img.brand-logo,.company-name img,.company-info-box img,a[href*='/gongsi/'] img,.company-info-logo img,.company-logo-wrap img,.job-company .logo img");
  return [img?.dataset?.src, img?.dataset?.original, img?.dataset?.lazySrc,
    img?.currentSrc, img?.getAttribute?.("src")].find(s => s && !s.startsWith("data:"));
}
function salary(root) {
  const text = root.querySelector(".job-salary,.salary,.salary-text,.job-banner .badge")?.textContent.replace(/\s+/g, "");
  return text?.match(/面议|薪资保密|\d+(?:\.\d+)?[kK万千]?(?:[-~至]\d+(?:\.\d+)?)?(?:[kK万千元])(?:\/[天月年时周]|\/小时)?(?:[·•]\d+薪)?/)?.[0];
}
function exchangeSignal(root) {
  const selector = ".job-chat-status,.chat-status,.exchange-status,.btn-startchat,.op-btn-chat," +
    ":is(.job-banner,.job-primary,.job-detail-header,.job-boss-info,.job-boss,.job-op,.job-card-body,.job-card-footer) :is(a,button,span,.btn,.tag,.badge)";
  for (const el of root.querySelectorAll(selector)) {
    if (root.nodeType === 9 && el.closest(cardSelector)) continue;
    if (!el.getClientRects?.().length || (el.checkVisibility && !el.checkVisibility({visibilityProperty:true}))) continue;
    if (el.innerText?.replace(/\s+/g, "") === "有交换") return true;
  }
}
function contactFields(root, id) {
  return exchangeSignal(root) ? { contacted:true, exchanged:true } :
    { contacted:id ? detailContact(root, id) : communication(root) };
}
function communication(root) {
  const selector = ".btn-startchat,.op-btn-chat,.btn-chat,.job-chat-btn,.chat-btn,.btn-container .btn,.job-chat-status,.chat-status," +
    ":is(.job-banner,.job-primary,.job-detail-header,.job-op,.job-btn-container) :is(a,button,.btn,[role=button])";
  let status;
  for (const button of root.querySelectorAll(selector)) {
    if (root.nodeType === 9 && button.closest(cardSelector)) continue;
    if (button.getClientRects && !button.getClientRects().length) continue;
    if (button.checkVisibility && !button.checkVisibility({visibilityProperty:true})) continue;
    const label = (button.innerText || button.textContent).replace(/[\s\u200b-\u200d\ufeff]+/g, "");
    if (/^(继续沟通|已沟通|继续聊天|已聊过)$/.test(label)) return true;
    if (label === "立即沟通") status = false;
  }
  return status;
}
// A detail-page chat popup may have no boss ID. Only use its delivery receipt
// for the job in the URL, never to infer a resume delivery.
function detailContact(doc, id) {
  const button = communication(doc);
  if (button === true || !id || doc.nodeType !== 9 || doc !== document) return button;
  const dialogs = [...doc.querySelectorAll(
    '.chat-dialog,.dialog-chat,.chat-pop,.chat-popup,.chat-container,.chat-box,.dialog-wrap,[role="dialog"],dialog'
  )].filter(el => el.getClientRects().length && el.querySelector(
    '#chat-input,.chat-input,textarea,[contenteditable="true"],[data-placeholder*="简短描述"]'
  ));
  const roots = dialogs.filter(el => !dialogs.some(other => el !== other && other.contains(el)));
  if (roots.length !== 1) return button;
  const chat = roots[0];
  const job = chat.closest("[data-job-id]")?.dataset.jobId;
  if (job && job !== id) return button;
  for (const item of chat.querySelectorAll("[data-job-id]")) {
    if (item.dataset.jobId && item.dataset.jobId !== id) return button;
  }
  for (const link of chat.querySelectorAll('a[href*="/job_detail/"]')) {
    if (key(link.href) !== id) return button;
  }
  const boss = chat.closest("[data-boss-id],[data-bossid]")?.dataset;
  const owner = doc.querySelector(".job-banner [data-boss-id],.job-banner [data-bossid],.job-boss-info [data-boss-id]")?.dataset;
  const chatBoss = boss?.bossId || boss?.bossid;
  const pageBoss = owner?.bossId || owner?.bossid;
  if (chatBoss && pageBoss && chatBoss !== pageBoss) return button;
  for (const row of chat.querySelectorAll(
    '.item-myself,.message-item.mine,.message-item-right,.message-right,.chat-message.mine,.chat-item-right,.msg-right,[data-self="true"]'
  )) {
    const failed = '.sending,.failed,.send-fail,.send-error,.message-fail,[data-status="failed"],[data-status="sending"]';
    if (!row.getClientRects().length || row.matches(failed) || row.querySelector(failed)) continue;
    if (row.matches('[data-status="sent"],[data-status="read"]')) return true;
    for (const receipt of row.querySelectorAll('.status,.read-status,.send-status,.message-status,.msg-status,.message-state,.read-state,.status-text')) {
      if (receipt.getClientRects().length && /^(已发送|已读|对方已读)$/.test(receipt.innerText.trim())) return true;
    }
  }
  return button;
}
const observedChats = new Map();
function classifyReply(raw) {
  const text = (raw || "").replace(/\s/g,"");
  if (!text || /自动回复|系统消息|撤回|不是不|并非不|如果|假如|不方便|暂时不安排|无需发送/.test(text)) return "unknown";
  const decline = /不太?合适|不太?匹配|不符合.{0,6}要求|暂不考虑|暂不推进|未通过|已招满|暂停招聘|岗位已关闭|不再招聘|不予考虑/.test(text);
  const invite = /(?:发|传|提供|投递).{0,8}简历|方便.{0,8}(?:聊|沟通|电话|面试)|(?:安排|邀请|参加|预约).{0,6}面试|面试邀请|进一步沟通|什么时候.{0,6}到岗|期望薪资|加.{0,3}微信/.test(text);
  if (decline && !/[?？]|是否/.test(text) && !invite) return "decline";
  if (invite && !decline && !/不用|不要|无需|不能|没法|无法|不考虑|不安排|暂不|不再|未能/.test(text)) return "invite";
  return "unknown";
}
function chatTime(node) {
  const raw = node.dataset?.timestamp || node.dataset?.time || node.querySelector("time[datetime]")?.dateTime;
  const ms = /^\d{10}$/.test(raw) ? Number(raw)*1000 : /^\d{13}$/.test(raw) ? Number(raw) :
    /^\d{4}-\d\d-\d\d[T ]/.test(raw) ? Date.parse(raw) : 0;
  return ms > 1e12 && ms <= Date.now()+5000 ? ms : 0;
}
function chatEvidence(root) {
  const bosses=new Set(), jobs=new Set();
  const add=(set,value)=>{if(value) set.add(value)};
  const read=el=>{
    const data=el.dataset || {};
    add(bosses,data.encryptBossId || data.bossId || data.bossid);
    add(jobs,data.encryptJobId || data.jobId || data.jobid);
  };
  read(root);
  add(jobs,key(location.href));
  for (const el of root.querySelectorAll('a[href*="/job_detail/"],[data-boss-id],[data-bossid],[data-encrypt-boss-id],[data-job-id],[data-jobid],[data-encrypt-job-id],a[href*="/web/geek/chat?"]')) {
    read(el);
    add(jobs,key(el.href));
    if(el.href && el.href.includes("/web/geek/chat?")) {
      const url=new URL(el.href,location.href);
      if(url.origin!==location.origin) continue;
      add(bosses,url.searchParams.get("encryptBossId") || url.searchParams.get("bossId"));
      add(jobs,url.searchParams.get("encryptJobId") || url.searchParams.get("jobId"));
    }
  }
  if (jobs.size>1 || bosses.size>1) return null;
  return {key:[...jobs][0],boss:[...bosses][0]};
}
function chatIdentity(root) {
  const owner=chatEvidence(root);
  if(owner?.boss && owner.key && /^[\w-]+$/.test(owner.key)) return owner;
}
function chatLabel(text) {
  return (text||"").replace(/[\s\u200b]/g,"");
}
function namedFriend(row,target) {
  if(!target.unique || !target.name || !target.company || !row.matches(".user-list-content li")) return false;
  const label=row.querySelector(".friend-content .title-box .name-box");
  if(!label || chatLabel(label.querySelector(".name-text")?.innerText)!==chatLabel(target.name)) return false;
  const parts=[...label.querySelectorAll("span:not(.name-text)")].map(el=>chatLabel(el.innerText)).filter(Boolean);
  return parts.includes(chatLabel(target.company));
}
function targetRows(rows,target) {
  const possible=rows.filter(row=>{
    const owner=chatEvidence(row);
    return owner?.boss===target.boss && (!owner.key || owner.key===target.key);
  });
  const exact=possible.filter(row=>chatEvidence(row).key===target.key);
  const candidates=exact.length ? exact : possible.length ? possible : rows.filter(row=>{
    if(!target.unique) return false;
    const owner=chatEvidence(row);
    return owner && !owner.boss && (!owner.key || owner.key===target.key) && namedFriend(row,target);
  });
  return candidates.filter(row=>!candidates.some(child=>child!==row && row.contains(child)));
}
// Keep inline images in reading order, including emoji-only paragraphs.
function bubbleText(content) {
  if(!content?.cloneNode) return {text:content?.innerText?.trim()};
  const copy=content.cloneNode(true);
  const legacy=content.querySelector(".text-content")?.innerText?.trim() ?? content.innerText?.trim();
  const icons=copy.querySelectorAll("img,[data-emoji],.emoji,.emoticon");
  if(!icons.length) return {text:content.innerText?.trim()};
  for(const icon of icons) {
    if(icon.querySelector("img")) continue;
    const name=(icon.alt || icon.title || icon.getAttribute("aria-label") ||
      icon.dataset.emoji || icon.textContent || "").trim();
    const label=/^(?:\[.*\]|.*\p{Extended_Pictographic}.*)$/u.test(name) ? name : "["+(name || "表情")+"]";
    icon.replaceWith(label);
  }
  copy.querySelectorAll("br").forEach(br=>br.replaceWith("\n"));
  return {text:copy.textContent.trim(),legacy};
}
function recordText(node) {
  if(node.querySelector(".job-card,.recommend-card,.resume-card,.image-message,.file-card,.system-message")) return;
  const paragraphs=Array.from(node.querySelectorAll?.(".message-content .text p") || []);
  if(paragraphs.length) {
    const parts=paragraphs.map(bubbleText);
    const text=parts.map(p=>p.text || "").join("\n").trim();
    const legacy=parts.length>1 ? parts[0].text : parts[0].legacy;
    return {text,legacy};
  }
  const content=node.querySelector(".message-content .text p .text-content,.message-content .text,.message-content .text-content,.message-content .message-text,.message-bubble .content");
  if(content) return bubbleText(content);
}
function syncChat(root, list=false, batch=[], manual=false, verified) {
  const owner=verified || chatIdentity(root);
  if(!owner) return;
  const {key:id,boss}=owner;
  const mine = '.message-item.item-myself,.message-item.myself,.item-myself,.message-item.mine,.message-item-right,.item-right,[data-self="true"]';
  const other = '.message-item.friend,.item-friend,.message-item-left,.message-item.other,.item-left,[data-self="false"]';
  const nodes = list ? [root.querySelector(".last-message,.last-msg,.push-text,.msg-preview,[data-last-message]")].filter(Boolean)
    : root.querySelectorAll(mine+","+other);
  const chat = {};
  const messages=[], seenBubbles=new Set(), repetitions=new Map();
  let activity, last, outgoing=false;
  for (const node of nodes) {
    if (node.matches(".sending,.failed,.send-fail,.error,.system,.notice,.auto-reply,[data-status='failed'],[data-status='sending']") || node.dataset?.messageType==="system" ||
        node.querySelector(".send-fail,.send-error,.sending,.message-fail")) continue;
    const receipt = node.querySelector(".message-status,.send-status,.msg-status,.read-status")?.innerText?.trim();
    if (/发送中|发送失败/.test(receipt)) continue;
    const self = node.matches(mine) || node.dataset?.sender==="me";
    const peer = node.matches(other) || node.dataset?.sender==="boss";
    if (list && self === peer) continue;
    if (node.dataset?.jobId && node.dataset.jobId !== id) return;
    if (node.dataset?.bossId && node.dataset.bossId !== boss) return;
    activity ||= "contact";
    if (self && (node.matches('[data-message-type="resume"][data-status="sent"]') ||
        node.querySelector('.resume-card[data-status="sent"],.resume-card .send-success,.resume-card .read-status'))) activity="resume";
    if (self === peer) continue;
    // BOSS renders non-message recommendation cards as item-friend too.
    const isRecord=!list && node.closest?.(".chat-record .im-list");
    const bubble=isRecord ? recordText(node) : null;
    if(isRecord && !bubble?.text) continue;
    const container=node.querySelector(".message-content") || node;
    if(seenBubbles.has(container)) continue;
    seenBubbles.add(container);
    const at = chatTime(node) || (list ? chatTime(root) : 0);
    const side = self ? "me" : "boss";
    if (!last && (root.dataset.historyComplete==="true" || node.dataset?.firstMessage==="true")) chat.first=side;
    // List snippets can be truncated. Only store actual conversation bubbles.
    if (!list && !node.querySelector(".resume-card,.image-message,.file-card,.system-message")) {
      const {text,legacy}=bubble || bubbleText(node.querySelector(".text,.message-text,.text-content,.message-content,.text-message,.message-bubble .content"));
      if(text) {
        const key=(node.dataset?.messageId || node.dataset?.msgId || "").slice(0,128);
        const body=Array.from(text).slice(0,2000).join("");
        const identity=JSON.stringify([side,at,body]);
        const occurrence=key ? 1 : (repetitions.get(identity)||0)+1;
        if(!key) repetitions.set(identity,occurrence);
        messages.push({sender:side,at,text:body,key,legacy:legacy!==body ? legacy : undefined,
          occurrence:occurrence>1 ? occurrence : undefined});
      }
    }
    last=side;
    chat.at=at;
    if (self) {
      outgoing=true;
      chat.mine=at;
      chat.read=receipt==="已读" || receipt==="对方已读" || node.dataset?.status==="read";
      if (at && (!list || chatTime(node)) && (chat.read || receipt==="已发送" || node.dataset?.status==="sent") &&
          !node.querySelector(".resume-card,.image-message") && (node.querySelector(".text,.message-text,.text-content")?.innerText || "").trim())
        chat.receipt=at;
    } else {
      if (outgoing) chat.replied=true;
      chat.peer=at;
      const content=node.querySelector(".text,.message-text,.text-content,.message-content,.text-message,.message-bubble .content") || node;
      chat.intent=classifyReply(bubble?.text || content.innerText);
    }
  }
  if (!activity) return;
  const job={key:id,boss,activity};
  if (last) job.chat={...chat,last};
  else if (typeof location!=="undefined" && location.pathname?.startsWith("/web/geek/chat")) return;
  if (last && messages.length) {
    // A separate short bubble can legitimately equal an older first-paragraph extraction.
    for(const m of messages) if(m.legacy && !m.key && repetitions.has(JSON.stringify([m.sender,m.at,m.legacy]))) delete m.legacy;
    job.chat.messages=messages;
  }
  const identity=JSON.stringify([id,boss,list]);
  const stamp=JSON.stringify(job);
  if (!manual && observedChats.get(identity)===stamp) return;
  observedChats.set(identity,stamp);
  if (manual || list) batch.push(job);
  else if (messages.length) {
    for (let i=0;i===0 || i+1<messages.length;i+=49) {
      chrome.runtime.sendMessage({jobs:[{...job,chat:{...job.chat,messages:messages.slice(i,i+50)}}]});
    }
  } else chrome.runtime.sendMessage({jobs:[job]});
}
function openedFriend(rows,target) {
  const selected=rows.filter(r=>r.matches(".user-list-content li") &&
    (r.matches(".active,.selected,.cur,[aria-selected=true]") || r.querySelector(".friend-content.selected,.friend-content.active,.friend-content-warp.active")));
  if(selected.length!==1 || !targetRows(rows,target).includes(selected[0])) return;
  const panes=[...document.querySelectorAll(".chat-conversation,.chat-window,.chat-content,.dialog-chat,.chat-message-list,.chat-box,.chat-wrap,.chat-dialog")].filter(
    e=>e.getClientRects().length && !e.querySelector(".user-list-content") && e.querySelector(".item-myself,.item-friend,.message-item,.item-left,.item-right"));
  for(const root of panes) {
    const owner=chatEvidence(root);
    if(!owner || (owner.key && owner.key!==target.key) || (owner.boss && owner.boss!==target.boss)) continue;
    const header=root.querySelector(".name-content .name-text");
    if(header && target.name && chatLabel(header.innerText)!==chatLabel(target.name)) continue;
    const title=root.querySelector(".chat-position-content .position-name") ||
      root.querySelector(".job-name,.job-title,.chat-job-name,.job-card .name,.job-info .name");
    if(owner.key===target.key || (target.unique && target.title && chatLabel(title?.innerText)===chatLabel(target.title))) return root;
  }
}
function currentConversation() {
  const visible = selector=>[...document.querySelectorAll(selector)].filter(e=>e.getClientRects().length);
  const owner="[data-boss-id],[data-bossid],[data-encrypt-boss-id]";
  const roots=new Set(visible("#chat-input,.chat-input [contenteditable=true],.chat-input[contenteditable=true],.chat-input textarea")
    .map(e=>e.closest(owner)).filter(Boolean));
  if (!roots.size && /^\/web\/geek\/chat\/?$/.test(location.pathname)) {
    for (const el of visible(".chat-conversation,.chat-message-list,.message-list,.chat-record")) {
      const root=el.closest(owner);
      if(root) roots.add(root);
    }
  }
  if(roots.size===1) return [...roots][0];
  if(!roots.size && location.pathname.startsWith("/web/geek/chat")) {
    const panes=visible(".chat-conversation,.chat-window,.chat-content,.dialog-chat,.chat-message-list")
      .filter(el=>!el.querySelector(".user-list,.chat-list") && chatIdentity(el));
    if(panes.length===1) return panes[0];
  }
}
function visibleContacts() {
  if (/^\/web\/geek\/recommend\/?$/.test(location.pathname)) return;
  if (/^\/web\/geek\/chat\/?$/.test(location.pathname)) {
    const batch=[];
    for (const row of document.querySelectorAll(".user-list li,.chat-list li,.user-item,.chat-item,[data-conversation-id]")) {
      if (row.getClientRects().length) syncChat(row,true,batch);
    }
    for (let i=0;i<batch.length;i+=50) chrome.runtime.sendMessage({jobs:batch.slice(i,i+50)});
  }
  const panelRoot=currentConversation();
  if(panelRoot) syncChat(panelRoot);
  if (/^\/web\/geek\/chat\/?$/.test(location.pathname)) return;
  const contacts = [];
  for (const card of document.querySelectorAll(".job-card-wrapper,.job-card-wrap,.job-card-box,.job-card-container")) {
    const url = card.href || card.querySelector('a[href*="job_detail"]')?.href;
    contacts.push({key:key(url), ...contactFields(card)});
  }
  const panel = document.querySelector(".job-detail-container,.job-detail-box,.job-detail-wrap");
  const link = panel?.querySelector('.job-name[href*="job_detail"],.job-detail-header a[href*="job_detail"],h1 a[href*="job_detail"]');
  const id = key(location.pathname);
  if (id) contacts.push({key:id, ...contactFields(document, id)});
  else if (link) contacts.push({key:key(link.href), ...contactFields(panel)});
  syncContacts(contacts);
}
function advanceRecommendations(cards) {
  const card = Array.from(cards).reverse().find(node => node.getClientRects().length);
  if (!card) return;
  // The loading sentinel can sit below the last card, inside a nested scroll pane.
  const root = document.scrollingElement;
  let pane = card.parentElement;
  while (pane && pane !== root) {
    if (pane.clientHeight && pane.scrollHeight > pane.clientHeight &&
        /^(auto|scroll|overlay)$/.test(getComputedStyle(pane).overflowY)) break;
    pane = pane.parentElement;
  }
  pane ||= root;
  if (!pane) return;
  const bottom = pane.scrollHeight - pane.clientHeight;
  if (bottom <= 0) return;
  pane.scrollTo({top: bottom, behavior: "instant"});
}
function recruiterFields(scope) {
  const text = selector => scope.querySelector(selector)?.textContent?.trim();
  const parts = text(".boss-name,.job-boss-info .name,.boss-info .name,.boss-info-attr .name")?.split(/[·丨|]/);
  const activity = text(".boss-active-time,.boss-active,.boss-online-tag,.boss-online,.job-boss-info .active-time,.boss-info .active-time,.boss-name .active-time,.active-time")
    || text(".boss-info-attr,.boss-info .name,.job-boss-info .name,.boss-name");
  const label = activity?.replace(/\s+/g, "").match(/(?:超过7[天日]未活跃|(?:刚刚|今日|今天|昨日|昨天|本周|近?[37][天日]内?|\d+(?:分钟|小时|天)前)(?:活跃|在线)|^(?:当前)?在线$|^\d+(?:分钟|小时|天)前$)/)?.[0];
  return {
    recruiterName: text(".recruiter-name") || parts?.[0]?.replace(label || "", "").trim(),
    recruiterRole: text(".boss-info .job-title,.boss-title,.recruiter-title") || parts?.[1]?.trim(),
    recruiterActivity: label,
  };
}
const cardSelector = ".job-card-wrapper,.job-card-wrap,.job-card-box,.job-card-container";
const cardKey = c => key(c.href || c.querySelector('a[href*="job_detail"]')?.href);
let feed = null;

function intentTabs() {
  // Restrict clicks to position(city) labels grouped beside the recommendation tab.
  const visible = node => node.getClientRects().length && !node.closest(cardSelector);
  for (const anchor of document.querySelectorAll('li,a,span,button,div,[role="tab"]')) {
    if (anchor.childElementCount > 2 || anchor.textContent.trim() !== "推荐" || !visible(anchor)) continue;
    let group = anchor.parentElement;
    for (let depth = 0; group && group !== document.body && depth < 4; depth++, group = group.parentElement) {
      if (group.querySelector(cardSelector)) break;
      const tabs = new Map();
      for (const el of group.querySelectorAll('li,a,button,span,div,[role="tab"]')) {
        const label = el.textContent.trim();
        if (!/^[^()（）\n]{1,48}[(（][^()（）\n]{1,24}[)）]$/.test(label) || !visible(el)) continue;
        if (!(anchor.compareDocumentPosition(el) & 4) || el.closest('[disabled],[aria-disabled="true"],[target="_blank"]')) continue;
        const link = el.closest("a[href]");
        if (link && link.origin !== location.origin) continue;
        tabs.set(label, el);
      }
      if (tabs.size) return [...tabs].map(([label, el]) => ({
        label, el, selected: group.contains(el.closest(
          '[aria-selected="true"],[aria-current="page"],.active,.selected,.current,.cur,.on,.is-active,[class$="-active"]'
        ))
      }));
    }
  }
  return [];
}

function scanIntent() {
  const tabs = intentTabs();
  if (!tabs.length) return null;
  const cards = [...document.querySelectorAll(cardSelector)].filter(c => c.getClientRects().length);
  const ids = new Set(cards.map(cardKey).filter(Boolean));
  const signature = [...ids].join(",");
  let index = feed ? tabs.findIndex(t => t.label === feed.label) : 0;
  if (index < 0) return {blocked:true,diagnostic:{reason:"redirect"}};
  if (feed && tabs.length > 1 && (feed.rounds >= 4 || (feed.rounds && feed.last === signature))) {
    index = (index + 1) % tabs.length;
  }
  const target = tabs[index];
  if (feed?.label !== target.label) {
    pendingPage = [];
    feed = {label:target.label, rounds:0, last:null, previous:null};
    if (!target.selected) {
      feed.previous = signature;
      target.el.click();
      return null;
    }
  }
  if (!target.selected) return null;
  if (ids.size ? feed.previous === signature : !document.querySelector(".job-list-empty,.job-empty,.search-job-result .empty")) return null;
  feed.previous = null;
  feed.last = signature;
  feed.rounds++;
  scanPage(false, ids);
  advanceRecommendations(cards);
  return {scanned:true};
}

function scanPage(once = false, ids) {
  record(ids ? pendingPage.filter(j => ids.has(j.key)) : pendingPage,!once);
  pendingPage = [];
  const jobs = [];
  if (!ids) for (const box of document.querySelectorAll(".company-info,.company-item,.sider-company,.company-info-box,.company-card")) {
    const logo = companyLogo(box);
    const name = box.querySelector(".company-name,.brand-name,h3 a,a[href*='/gongsi/'][title]");
    const company = name?.textContent.trim() || name?.title;
    if (company && logo) jobs.push({ company, logo });
  }
  for (const c of document.querySelectorAll(cardSelector)) {
    if (ids && !c.getClientRects().length) continue;
    const text = (q) => c.querySelector(q)?.textContent.trim();
    jobs.push({
      key: cardKey(c),
      title: text(".job-name"),
      ...recruiterFields(c),
      ...contactFields(c),
      salary: salary(c),
      company: text(".company-name,.boss-name .company,.brand-name,.company-info h3"),
      logo: companyLogo(c),
      location: text(".job-area"),
      experience: experience(c),
      tags: skillTags(c),
    });
  }
  const job = detail(document, location.href);
  if (job) jobs.push(job);
  else {
    const panel = document.querySelector(".job-detail-container,.job-detail-box,.job-detail-wrap");
    const url = panel?.querySelector('.job-name[href*="job_detail"],.job-detail-header a[href*="job_detail"],h1 a[href*="job_detail"]')?.href;
    const selected = url && detail(panel, url);
    if (selected) jobs.push(selected);
  }
  record(ids ? jobs.filter(j => ids.has(j.key)) : jobs,!once);
}
function detail(doc, url) {
  const title = doc
    .querySelector(".job-banner h1,.job-primary h1,.job-detail-header .job-name,.job-detail-header h1,.job-detail-box .job-name,h1.job-name")
    ?.textContent.trim();
  if (!key(url) || !title) return null;
  const btn = doc.querySelector(".btn-startchat,.op-btn-chat");
  const desc = doc.querySelector(
    ".job-sec-text,.job-detail-section .job-detail-body,.job-detail .text,.job-description,.job-detail-body .text,.job-detail-content .text,.job-detail-section .text",
  );
  desc?.querySelectorAll("br").forEach((br) => {
    if (doc.nodeType === 9 && doc !== document) br.replaceWith("\n");
  });
  return {
    key: key(url),
    title,
    salary: salary(doc.querySelector(".job-banner,.job-detail-header,.job-primary") || doc),
    location: doc.querySelector(".job-banner .text-city,.job-primary .text-city,.job-detail-header .job-area")?.textContent.trim(),
    company: doc.querySelector(".sider-company .company-info a[title],.sider-company .company-info .company-name,.job-detail-header .company-name")?.textContent.trim(),
    logo: companyLogo(doc.querySelector(".sider-company,.job-company") || doc.querySelector(".job-detail-header") || doc),
    experience: experience(doc),
    ...recruiterFields(doc.querySelector(".job-boss-info,.job-boss,.job-detail-header") || doc),
    tags: skillTags(doc.querySelector(".job-detail-section,.job-sec,.job-detail") || doc),
    description: (desc?.innerText || desc?.textContent)?.trim(),
    boss:
      btn?.dataset.bossid ||
      btn?.dataset.bossId ||
      doc.querySelector(".job-boss-info [data-boss-id]")?.dataset.bossId,
    ...contactFields(doc, key(url)),
  };
}
function mergeDetailRecruiter(row, network) {
  if (!row?.key) return row;
  if (row.recruiterName && row.recruiterName===row.company) delete row.recruiterName;
  for (const item of network) {
    if (item.key !== row.key || (row.boss && item.boss && row.boss !== item.boss)) continue;
    if (row.recruiterName && item.recruiterName && row.recruiterName !== item.recruiterName) continue;
    if (item.title && row.title && item.title!==row.title) continue;
    if (item.company && row.company && item.company!==row.company) continue;
    if (item.exchanged === true) {
      row.exchanged = true;
      row.contacted = true;
    }
    if (typeof item.contacted === "boolean" && row.contacted !== true)
      row.contacted = item.contacted;
    for (const field of ["recruiterActivity", "recruiterName", "recruiterRole", "company", "description", "location", "experience", "salary"]) {
      if (field==="recruiterName" && item[field] && item[field]===(row.company || item.company)) continue;
      if (!row[field] && typeof item[field] === "string") row[field] = item[field].trim();
    }
  }
  return row;
}
function samePreview(row,saved) {
  if(!saved || hasUnread(row)) return false;
  const label=row.querySelector(".last-msg-text")?.innerText?.replace(/[\s\u200b]/g,"");
  if(!label || /撤回|^\[|…$|\.\.\.$/.test(label)) return false;
  const receipt=row.querySelector(".last-msg .message-status");
  if(saved.side!==(receipt?"me":"boss")) return false;
  if(receipt && (!receipt.matches(".status-delivery,.status-read") ||
      receipt.matches(".status-read")!==saved.read)) return false;
  let hash=0xcbf29ce484222325n;
  for(const byte of new TextEncoder().encode(label))
    hash=BigInt.asUintN(64,(hash^BigInt(byte))*0x100000001b3n);
  return hash.toString(16)===saved.hash;
}

function hasUnread(row) {
  const markers=".unread,.badge,.red-dot,.unread-count,.un-read,.unread-num,.msg-count,.badge-count,.notice-badge,.red-point,.dot,[class*=unread i],[class*=un-read i],[aria-label*=未读],[title*=未读],[data-unread]:not([data-unread='0']):not([data-unread=false]),[data-unread-count]:not([data-unread-count='0'])";
  if(row.matches?.(markers)) return true;
  const signals=row.querySelectorAll?.(markers) || [row.querySelector(markers)];
  for(const signal of signals) {
    if(!signal || signal.closest?.(".message-status,.send-status,.read-status,.status-delivery,.status-read,.status-unread")) continue;
    if(signal.getClientRects && !signal.getClientRects().length) continue;
    if(signal.textContent?.trim()==="0") continue;
    return true;
  }
  return false;
}

// Index once per scan. Never traverse the full list for every local job.
let chatIndex;
function indexChats(ticket,targets) {
  if(chatIndex?.ticket===ticket && ticket) return chatIndex;
  const byBoss=new Map(), byName=new Map(), pending=new Set(), missing=new Set();
  function add(map,key,t) {
    if(!map.has(key)) map.set(key,[]);
    map.get(key).push(t);
  }
  for(const t of targets) {
    if(t.pendingRef) {
      pending.add(t.pendingRef);
      if(t.missingBody) missing.add(t.pendingRef);
      continue;
    }
    add(byBoss,t.boss,t);
    if(t.name && t.company) add(byName,chatLabel(t.name),t);
  }
  return chatIndex={ticket,byBoss,byName,pending,missing};
}
function matchRows(rows,index) {
  const picks=new Map(),counts=new Map();
  for(const row of rows) {
    const owner=chatEvidence(row);
    if(!owner) continue;
    const name=chatLabel(row.querySelector(".name-box .name-text")?.innerText);
    const candidates=owner.boss ? index.byBoss.get(owner.boss) : index.byName.get(name);
    if(!candidates) continue;
    const hits=candidates.filter(t=>(!owner.key || owner.key===t.key) &&
      (owner.boss || namedFriend(row,{...t,unique:true})));
    if(!hits.length) continue;
    const target=hits.length===1 ? {...hits[0],unique:true} : {...hits[0],choices:hits,saved:null};
    picks.set(row,target);
    counts.set(target.key,(counts.get(target.key)||0)+1);
  }
  for(const [row,t] of picks) if(counts.get(t.key)>1) picks.delete(row);
  return picks;
}
// List dates are display hints only. Never use them as delivery receipts.
function listTime(row,now=new Date()) {
  const stamp=chatTime(row);
  if(stamp) return {at:stamp};
  const el=row.querySelector(".time,.time-box,.msg-time,.last-msg-time,.last-time,.update-time,.time-text,.time-label,.friend-time,time") ||
    [...(row.querySelectorAll?.(".title-box span,.title-box div") || [])].find(e=>
      !e.closest(".name-box") && !e.childElementCount && /^(?:\d{1,2}:\d\d|昨天|前天|\d{1,2}[-/]\d{1,2})$/.test(e.innerText?.trim()));
  const label=(el?.innerText || el?.textContent || row.dataset?.time || "").trim();
  const match=/^(?:(今天|昨天|前天|(?:周|星期)[一二三四五六日天]|(?:(\d{4})[-/.年])?(\d{1,2})[-/.月](\d{1,2})日?)\s*)?(?:(\d{1,2}):(\d{2}))?$/.exec(label);
  if(!match || !label) return;
  const [,day,y,m,d,h,min]=match;
  const date=new Date(now);
  if(m) {
    date.setFullYear(Number(y || now.getFullYear()),+m-1,+d);
    if(!y && date>now) date.setFullYear(date.getFullYear()-1);
    if(date.getMonth()+1!==+m || date.getDate()!==+d) return;
  } else if(day && day!=="今天") {
    const weekday="日一二三四五六".indexOf(day.at(-1).replace("天","日"));
    const ago=day==="昨天"?1:day==="前天"?2:(now.getDay()-weekday+7)%7 || 7;
    date.setDate(date.getDate()-ago);
  }
  if(+h>23 || +min>59) return;
  date.setHours(Number(h||0),Number(min||0),0,0);
  if(date<=now && +date>1e12) return {at:+date,dateOnly:!h};
}
const chatRows=".user-list-content li,.user-list li,.chat-list li,.user-list-content .user-item,.chat-list .chat-item,[data-conversation-id],[data-session-id],.user-list-content .friend-content";
function mountedRows() {
  const nodes=[...document.querySelectorAll(chatRows)].filter(row=>row.getClientRects().length &&
    !row.closest(".chat-record,.im-list,.job-card-wrapper") &&
    (row.matches(".friend-content") || row.querySelector(".friend-content,.last-msg,.last-message,.msg-preview,[data-last-message]") ||
      row.dataset.conversationId || row.dataset.sessionId));
  const roots=new Set(nodes);
  return nodes.filter(row=>{
    for(let parent=row.parentElement;parent;parent=parent.parentElement) if(roots.has(parent)) return false;
    return true;
  });
}
function listedThread(row) {
  if(!row.matches(chatRows)) return;
  const label=row.querySelector(".name-box") || row.querySelector(".title-box") || row;
  const name=label.querySelector(".name-text,.friend-name,.user-name,.nickname,.user-name-text")?.innerText?.trim() || row.dataset.name;
  if(!name) return;
  const parts=[...label.querySelectorAll("span:not(.name-text)")]
    .filter(el=>!el.querySelector(".name-text,.friend-name,.user-name,.nickname,span"))
    .map(el=>el.innerText.trim()).filter(value=>value && value!==name);
  const company=row.dataset.company || label.querySelector(".company-name,.company-text")?.innerText?.trim() || parts[0] || "";
  const role=label.querySelector(".job-title,.position-text")?.innerText?.trim() || parts.find(part=>part!==company) || "";
  const owner=chatEvidence(row);
  if(!owner) return;
  const image=row.querySelector(".figure img,.avatar img,img.avatar");
  const avatar=image?.currentSrc || image?.src || "";
  const inner=row.querySelector("[data-conversation-id],[data-session-id]");
  const ref=row.dataset.conversationId || row.dataset.sessionId || inner?.dataset.conversationId || inner?.dataset.sessionId ||
    owner.boss || JSON.stringify([name,company,role,avatar.split("?")[0]]);
  return {ref,name,company,role,avatar,listTime:listTime(row),boss:owner.boss,jobKey:owner.key,
    preview:(row.querySelector(".last-msg-text,.last-message,.msg-preview,[data-last-message],.last-msg .text,.push-text,.msg-text")?.innerText || row.dataset.lastMessage)?.trim().slice(0,90),unread:hasUnread(row)};
}
function selectedFriend(row) {
  return row.matches(".active,.selected,.cur,[aria-selected=true]") ||
    !!row.querySelector(".friend-content.selected,.friend-content.active,.friend-content-warp.active");
}
// Scroll only a verified conversation history, never the contacts list or the document.
function olderMessages(panel, chat, previousHeight) {
  if(!chat?.messages?.length || chat.first || previousHeight==null) return;
  const list=panel.querySelector(".chat-record .im-list");
  const record=list?.closest?.(".chat-record");
  if(!record || !panel.contains(record)) return;
  for(let node=list; node && record.contains(node); node=node.parentElement) {
    if(node.clientHeight && node.scrollHeight>node.clientHeight &&
        /auto|scroll|overlay/.test(getComputedStyle(node).overflowY)) {
      const height=node.scrollHeight;
      if(height>previousHeight && node.scrollTop>0) node.scrollTop=0;
      return height;
    }
  }
}
function readListed(rows,thread,openPosition=false,previousHeight) {
  const selected=rows.filter(selectedFriend);
  if(selected.length!==1 || hasUnread(selected[0]) || listedThread(selected[0])?.ref!==thread.ref) return;
  for(const panel of document.querySelectorAll(".chat-conversation,.chat-window,.chat-content,.chat-box,.chat-wrap,.chat-dialog")) {
    if(!panel.getClientRects().length || panel.querySelector(".user-list-content") || !panel.querySelector(".chat-record .im-list")) continue;
    const header=panel.querySelector(".name-content .name-text");
    if(!header || chatLabel(header.innerText)!==chatLabel(thread.name)) continue;
    const owner=chatEvidence(panel);
    if(!owner) continue;
    if(thread.boss && owner.boss && thread.boss!==owner.boss) continue;
    if(thread.jobKey && owner.key && thread.jobKey!==owner.key) continue;
    const position=panel.querySelector(".chat-position-content .position-name,.chat-position-content .job-name,.chat-position-content .job-title");
    const title=position?.innerText?.trim();
    const card=position?.closest(".chat-position-content");
    const link=position?.closest("a") || card?.querySelector('a[href*="/job_detail/"]');
    if(openPosition) {
      if(!title || title!==thread.title || !card || link || !/查看职位|查看岗位/.test(card.innerText) ||
        panel.querySelectorAll(".chat-position-content").length!==1 ||
        card.querySelectorAll(".position-name,.job-name,.job-title").length!==1 ||
        !position.getClientRects().length || position.closest("button,form,.btn-startchat,.op-btn-chat") ||
        position.querySelector("button,a,input,.btn-startchat,.op-btn-chat") || hasUnread(selected[0])) return;
      position.click();
      return true;
    }
    const cardKey=key(link?.href);
    if(cardKey && [thread.jobKey,owner.key].some(k=>k && k!==cardKey)) continue;
    const jobKey=cardKey || thread.jobKey || owner.key;
    const batch=[];
    syncChat(panel,false,batch,true,{key:jobKey,boss:owner.boss || thread.boss});
    const chat=batch[0]?.chat;
    const current=listedThread(selected[0]);
    return {...thread,preview:current?.preview || thread.preview,listTime:current?.listTime || thread.listTime,jobKey,title,boss:owner.boss || thread.boss,chat,
      historyHeight:olderMessages(panel,chat,previousHeight)};
  }
}
// Persist list entries even when opening the panel is unsafe or yields no bubbles.
const recentRows=new Map();
function changedRows(rows,cache) {
  const changes=[];
  for(const row of rows) {
    const thread=listedThread(row);
    if(!thread || thread.ref.length>4096) continue;
    const stamp=JSON.stringify(thread);
    if(cache.get(thread.ref)===stamp) continue;
    cache.set(thread.ref,stamp);
    changes.push({chatRow:thread});
  }
  return changes;
}
function listenForMessages() {
  let scheduled=false, lastOpened="";
  function flush() {
    scheduled=false;
    if(!chrome.runtime?.id || !/^\/web\/geek\/chat\/?$/.test(location.pathname)) return;
    if(/登录|验证|访问受限/.test(document.title) || visiblePrompt(".login-dialog,.verify-wrap,.security-check")) return;
    const rows=mountedRows();
    const updates=changedRows(rows,recentRows);
    for(let i=0;i<updates.length;i+=50) {
      chrome.runtime.sendMessage({jobs:updates.slice(i,i+50)}).catch(()=>recentRows.clear());
    }
    const selected=rows.filter(selectedFriend);
    if(selected.length===1 && !hasUnread(selected[0])) {
      const row=listedThread(selected[0]);
      const thread=row && readListed(rows,row);
      if(thread?.chat?.messages?.length) {
        const stamp=JSON.stringify([thread.ref,thread.jobKey,thread.boss,thread.title,thread.chat]);
        if(stamp===lastOpened) return;
        lastOpened=stamp;
        const messages=thread.chat.messages;
        for(let i=0;i===0 || i+1<messages.length;i+=49) {
          const chat={...thread.chat,messages:messages.slice(i,i+50)};
          chrome.runtime.sendMessage({jobs:[{chatThread:{...thread,chat}}]}).catch(()=>{lastOpened="";});
        }
        return;
      }
    }
    lastOpened="";
    const panel=currentConversation();
    if(panel) syncChat(panel);
  }
  const schedule=()=>{
    if(scheduled || !location.pathname.startsWith("/web/geek/chat")) return;
    scheduled=true;
    setTimeout(flush,200);
  };
  new MutationObserver(schedule).observe(document,{subtree:true,childList:true,characterData:true,
    attributes:true,attributeFilter:["class","data-unread","data-unread-count","data-conversation-id","data-session-id","data-last-message"]});
  document.addEventListener("visibilitychange",schedule);

  schedule();
  return schedule;
}
// End markers can be an unclassed sibling of the list, below its last contact.
function chatListEnded(pane,list,last) {
  const markers=new Set(list.querySelectorAll(".no-more,.load-end,.list-end,.empty"));
  for(let node=last || list;node && node!==pane;node=node.parentElement) {
    if(node.nextElementSibling) markers.add(node.nextElementSibling);
    if(node.parentElement?.lastElementChild) markers.add(node.parentElement.lastElementChild);
  }
  if(pane.lastElementChild) markers.add(pane.lastElementChild);
  if(!markers.size) return false;
  const bounds=pane.getBoundingClientRect();
  for(const el of markers) {
    if(el===last || (last && el.contains(last)) || el.closest(".friend-content,.last-msg,.msg-preview") ||
       !el.getClientRects().length || getComputedStyle(el).visibility==="hidden") continue;
    const rect=el.getBoundingClientRect();
    if(rect.bottom<=bounds.top || rect.top>=bounds.bottom) continue;
    if(/^(?:没有更多(?:了|消息|会话)?|已到底(?:了)?|暂无会话|暂无消息)[。.!！…]*$/.test(el.innerText?.replace(/\s/g,""))) return true;
  }
  return false;
}
const chatTail={label:"",revision:0};
let scanRows=new Map();
function visiblePrompt(selector) {
  return [...document.querySelectorAll(selector)].some(el =>
    el.getClientRects().length && getComputedStyle(el).visibility === "visible");
}
function detailLoginSignal() {
  // Job titles can themselves contain 登录. Check the page title as a whole.
  if (/^(?:BOSS直聘[\s_-]*)?(?:请先|请|扫码|账号|用户|手机)?登录(?:注册|\/注册)?(?:$|[\s_\-·|])/i.test(document.title.trim()))
    return "title";
  const visible = el => {
    if (!el.getClientRects().length || getComputedStyle(el).visibility !== "visible") return false;
    if (el.checkVisibility && !el.checkVisibility({checkOpacity:true})) return false;
    const rect=el.getBoundingClientRect();
    return rect.width>0 && rect.height>0;
  };
  if ([...document.querySelectorAll(".login-dialog")].some(visible)) return "dialog";
  // A standalone navigation link to sign in is not a modal or a login form.
  if ([...document.querySelectorAll(".login-register-box")].some(el =>
    visible(el) && (el.closest("[role=dialog],.dialog-wrap,.login-dialog") ||
      [...el.querySelectorAll("input,iframe,canvas,.qrcode,.qr-code")].some(visible)))) return "form";
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m.checkDetailLogin) return reply({checked:true,signal:detailLoginSignal()});
  if (!m.scan && !m.renderedDetail && !m.collectMessages) return;
  if (/安全验证|访问验证|验证码|访问受限|访问过于频繁/.test(document.title) ||
      visiblePrompt("iframe[src*='captcha'],.verify-wrap,.security-check"))
    return reply({blocked:true, diagnostic:{reason:"verify"}});
  if (m.renderedDetail) {
    const signal=detailLoginSignal();
    if (signal) return reply({blocked:true, diagnostic:{reason:"login",signal}});
  } else if (/登录/.test(document.title) || visiblePrompt(".login-dialog, .login-register-box"))
    return reply({blocked:true, diagnostic:{reason:"login"}});
  if (m.collectMessages) {
    if (!/^\/web\/geek\/chat\/?$/.test(location.pathname)) return reply({blocked:true});
    const jobs=[], unchanged=[], unread=[], times=[];
    const rows=mountedRows();
    if (visiblePrompt(".toast,.tip-text,[role=alert],.dialog-wrap") &&
        [...document.querySelectorAll(".toast,.tip-text,[role=alert],.dialog-wrap")].some(el=>el.getClientRects().length && /频繁|访问受限|请稍后再试|验证码/.test(el.innerText))) return reply({blocked:true});
    if(m.findMissing || m.clearLookup) {
      if(!m.ticket || chatIndex?.ticket!==m.ticket) return reply({jobs});
      const list=document.querySelector(".user-list-content,.user-list,.chat-list");
      let root=list, input;
      // Only use an empty search control within the conversation sidebar.
      for(let i=0;root && root!==document.body && i<5;i++,root=root.parentElement) {
        if(root.querySelector(".chat-record,.chat-input,[contenteditable=true]")) break;
        const fields=[...root.querySelectorAll('input[placeholder*="搜索"],input[placeholder*="查找"]')]
          .filter(el=>el.getClientRects().length && !el.disabled && !el.readOnly &&
            !el.closest("form,.chat-record,.chat-input") && ["text","search"].includes(el.type));
        if(fields.length===1) {input=fields[0];break;}
      }
      if(!input || input.value!==(chatIndex.query||"")) return reply({jobs});
      const query=m.clearLookup?"":m.findMissing;
      if(typeof query!=="string" || query.length>80) return reply({jobs});
      chatIndex.query=query;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,query);
      input.dispatchEvent(new Event("input",{bubbles:true}));
      return reply({jobs,lookup:true});
    }
    if(m.lookupRefs) {
      if(!m.ticket || chatIndex?.ticket!==m.ticket || !chatIndex.query) return reply({jobs});
      const wanted=new Set(m.lookupRefs);
      const hits=rows.map(row=>[row,listedThread(row)]).filter(([,t])=>t && wanted.has(t.ref) &&
        t.company===chatIndex.query && !t.unread && chatIndex.missing.has(t.ref));
      for(const [row,t] of hits) {
        if(hits.filter(([,h])=>h.ref===t.ref).length!==1) continue;
        const body=row.querySelector(".friend-content") || row;
        if(!row.isConnected || !row.contains(body) || body.closest("a,button,input,form,.job-card-wrapper,.job-op") ||
          row.querySelector(".btn-startchat,.op-btn-chat") || hasUnread(row) || listedThread(row)?.ref!==t.ref) continue;
        body.click();
        return reply({jobs,thread:t});
      }
      return reply({jobs});
    }
    if(m.openPosition) return reply({jobs,clicked:!!readListed(rows,m.openPosition,true)});
    if(m.thread) return reply({jobs,thread:readListed(rows,m.thread,false,m.historyHeight)});
    if(m.target) {
      const panel=currentConversation();
      const owner=panel && chatIdentity(panel);
      const candidates=m.target.choices || [m.target];
      const hits=[];
      for(const t of candidates) {
        const exact=owner?.key===t.key && owner.boss===t.boss;
        const opened=exact ? panel : openedFriend(rows,{...t,unique:true});
        if(opened) hits.push({opened,t});
      }
      const opened=hits.length===1 && hits[0].opened;
      if(opened) syncChat(opened,false,jobs,true,hits[0].t);
      if(!jobs[0]?.chat?.messages?.length && m.fallback) {
        // Preserve verified text under its conversation ref even without a position card.
        const thread=readListed(rows,m.fallback,false,m.historyHeight);
        if(thread?.chat?.messages?.length) return reply({jobs,thread});
      }
      return reply({jobs,rows:rows.length,panel:!!opened,
        historyHeight:opened ? olderMessages(opened,jobs[0]?.chat,m.historyHeight) : undefined});
    }
    let snapshots;
    if(!m.probe && !m.reset && (Array.isArray(m.targets) || (m.ticket && chatIndex?.ticket===m.ticket))) {
      if(chatIndex?.ticket!==m.ticket) {scanRows=new Map();indexChats(m.ticket,m.targets);}
      snapshots=changedRows(rows,scanRows);
      if(!m.listOnly && snapshots.length) return reply({jobs,snapshots,seen:scanRows.size});
    }
    // Save one newly discovered read chat per screen while indexing the list.
    const early=m.listOnly && m.sample && snapshots?.length
      ? new Set(snapshots.filter(v=>!v.chatRow.unread).map(v=>v.chatRow.ref)) : null;
    if(!m.probe && !m.reset && (!m.listOnly || early?.size) && m.ticket && chatIndex?.ticket===m.ticket) {
      const picks=matchRows(rows,indexChats(m.ticket,m.targets));
      const done=new Set(m.done);
      if(m.allThreads) {
        for(const row of rows) {
          const existing=picks.get(row);
          const thread=listedThread(row);
          if(!m.deep && existing && !existing.choices && !chatIndex.pending.has(thread?.ref)) continue;
          if(m.deep && !thread) picks.delete(row);
          if(thread) picks.set(row,{key:"list:"+thread.ref,thread});
        }
      }
      const priority=([,target])=>chatIndex.missing.has(target.thread?.ref) ? 0 : 1;
      const ordered=m.allThreads && chatIndex.missing.size
        ? [...picks].sort((a,b)=>priority(a)-priority(b)) : picks;
      for(const [row,target] of ordered) {
        if(done.has(target.key)) continue;
        if(early && (!early.has(listedThread(row)?.ref) || hasUnread(row))) continue;
        if(!target.thread && !target.choices) {
          const time=listTime(row);
          if(time) times.push({key:target.key,boss:target.boss,...time});
        }
        if(!m.deep && hasUnread(row)) {
          if(target.thread) return reply({jobs,unchanged,unread,times,selected:target.key,thread:{...target.thread,unread:true}});
          if(!target.choices) unread.push(target.key);
          continue;
        }
        if(!m.allThreads && samePreview(row,target.saved)) {
          unchanged.push(target.key);
          continue;
        }
        const body=row.querySelector(".friend-content") || row;
        if(row.matches("button,a,input") || row.closest(".job-card-wrapper,.job-op,form") ||
           row.querySelector(".btn-startchat,.op-btn-chat") || body.closest("button,a,input")) continue;
        const image=body.querySelector(".figure img.image-circle,.figure img,.avatar img,img.avatar");
        const avatar=image?.currentSrc || image?.src;
        if(!row.isConnected || !row.contains(body)) continue;
        if(!m.deep && hasUnread(row)) {
          if(target.thread) return reply({jobs,unchanged,unread,times,selected:target.key,thread:{...target.thread,unread:true}});
          if(!target.choices) unread.push(target.key);
          continue;
        }
        if(m.deep) {
          if(!m.allThreads || m.listOnly || !target.thread || listedThread(row)?.ref!==target.thread.ref) continue;
          // Read only once the page itself clears the badge and confirms the selected identity.
          target.thread={...target.thread,unread:false};
        }
        body.click();
        return reply({jobs,unchanged,unread,times,snapshots,seen:scanRows.size,rows:rows.length,selected:target.key,thread:target.thread,fallback:m.allThreads && !target.thread ? listedThread(row) : undefined,choices:target.choices?.map(t=>t.key),
          avatar:avatar?.startsWith("https://") && avatar.length<=2048 ? avatar : undefined});
      }
    }
    const last=rows.at(-1);
    const list=last?.closest(".user-list-content,.user-list,.chat-list") || last?.parentElement || document.querySelector(".user-list-content,.user-list,.chat-list");
    let pane=last?.parentElement || list;
    let fallback;
    while(pane && pane!==document.body) {
      if(pane.clientHeight>0 && pane.scrollHeight>pane.clientHeight && getComputedStyle(pane).overflowY==="hidden") fallback??=pane;
      if(pane.clientHeight>0 && pane.scrollHeight>pane.clientHeight &&
          /auto|scroll|overlay/.test(getComputedStyle(pane).overflowY)) break;
      pane=pane.parentElement;
    }
    if(!pane || pane===document.body) pane=fallback || list;
    if(!pane?.clientHeight) return reply({safeUnread:true,allThreads:true,twoPass:true,backfillUp:true,deepCapable:true,rescan:true,lookupCapable:true,jobs,unread,rows:0,loading:true,snapshots,seen:scanRows.size});
    const height=pane.scrollHeight;
    const position=pane.scrollTop;
    const end=!m.reset && !m.returning && chatListEnded(pane,list,last);
    const bottom=end || position+pane.clientHeight>=height-2;
    const top=position<=1;
    const label=last && (listedThread(last)?.ref || last.querySelector(".name-box,.title-box")?.innerText) || "";
    // Keep the last visible identity in this document, only report its revision.
    if(label!==chatTail.label) {
      chatTail.label=label;
      chatTail.revision++;
    }
    const loading=!end && !m.returning && !!list?.querySelector(".loading:not([hidden]),[aria-busy=true],.loading-more")?.getClientRects().length;
    const total=Number(list.getAttribute("aria-rowcount") || last?.getAttribute("aria-setsize") || list.dataset.total);
    // Never pull the last row into view. Its footer would disappear and trigger another scroll.
    if(m.probe) {
      if(!end && !loading && bottom && position>1 && chatIndex?.ticket===m.ticket)
        pane.scrollTop=Math.max(0,position-pane.clientHeight*0.8);
    } else if(m.reset) {
      if(position>0) pane.scrollTop=0;
    } else if(!m.hold && !loading) {
      const step=Math.max(1,pane.clientHeight*(m.rescan ? 0.45 : 0.8));
      if(m.returning) {
        if(!top) pane.scrollTop=Math.max(0,position-step);
      } else if(!bottom) {
        const dest=Math.min(height-pane.clientHeight,position+step);
        pane.scrollTop=dest;
      } else if(m.rescan && !end && last && pane.contains?.(last)) {
        // Only ask the contacts scroller to load more. Never click a conversation here.
        const more=pane.querySelector(".load-more,.btn-load-more,.more-friends,[data-load-more]");
        if(more && more.getClientRects().length && !more.closest("li,.friend-content,a,form,.chat-record") &&
           !more.matches(":disabled,[aria-disabled=true]") &&
           /^(?:点击)?(?:加载更多|查看更多)(?:联系人|会话|沟通记录)?$/.test(more.innerText.trim()) &&
           !chatIndex.requestedMore?.has(more)) {
          (chatIndex.requestedMore??=new WeakSet()).add(more);
          more.click();
        }
      }
    }
    return reply({safeUnread:true,allThreads:true,twoPass:true,backfillUp:true,deepCapable:true,rescan:true,lookupCapable:true,jobs,unchanged,unread,times,rows:rows.length,
      snapshots,seen:scanRows.size,total:total>0?total:undefined,end,top,position,height,viewport:pane.clientHeight,bottom,loading,tail:chatTail.revision});
  }
  if (m.scan) {
    if (!/^\/web\/geek\/jobs?\/?$/.test(location.pathname))
      return reply({blocked:true, diagnostic:{reason:"redirect"}});
    if (m.once) {
      scanPage(true);
      const jobs = [...found.values()].slice(0,100);
      if (!jobs.length && !document.querySelector(".job-list-empty,.job-empty,.search-job-result .empty")) return reply(null);
      return reply({scanned:true,jobs});
    }
    if (leftRecommendations || onSearchPage())
      return reply({blocked:true, diagnostic:{reason:"redirect"}});
    reply(scanIntent());
    return;
  }
  if (!key(location.href) || key(location.href) !== key(m.renderedDetail))
    return reply({blocked:true, diagnostic:{reason:"redirect"}});
  const result=mergeDetailRecruiter(detail(document, location.href), [...pendingPage].reverse());
  reply(result);
});
if (key(location.pathname)) {
  // A manual greeting may finish between polls, or after switching back to the app.
  function checkDetail() {
    const id = key(location.pathname);
    if (!id || !chrome.runtime?.id || exchanges.has(id)) return;
    syncContacts([{ key:id, ...contactFields(document, id) }]);
  }
  let scheduled = false;
  const observer = new MutationObserver(() => {
    if (scheduled || exchanges.has(key(location.pathname))) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      checkDetail();
    }, 60);
  });
  observer.observe(document, {
    subtree:true, childList:true, characterData:true, attributes:true,
    attributeFilter:["class","data-status","hidden"],
  });
  document.addEventListener("visibilitychange", checkDetail);
  window.addEventListener("pagehide", checkDetail);
}
// Mutation observers handle changes immediately. This sweep only re-reads local DOM.
let activeUntil=0;
let sweepTimer;
function scheduleSweep() {
  clearTimeout(sweepTimer);
  sweepTimer=setTimeout(()=>{
    if(!chrome.runtime?.id) return;
    if(location.pathname.startsWith("/web/geek/chat")) scheduleChatCheck();
    else if(document.visibilityState==="visible") visibleContacts();
    scheduleSweep();
  },activeUntil>Date.now()?5000:30000);
}
const scheduleChatCheck=listenForMessages();
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area!=="local" || !changes.deliveryActiveUntil) return;
  activeUntil=changes.deliveryActiveUntil.newValue || 0;
  scheduleSweep();
});
chrome.storage.local.get("deliveryActiveUntil").then(state=>{
  activeUntil=state.deliveryActiveUntil || 0;
  scheduleSweep();
});

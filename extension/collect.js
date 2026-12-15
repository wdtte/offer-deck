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
    if (typeof j.contacted === "boolean")
      item.contacted = item.contacted || j.contacted;
    if (Array.isArray(j.tags) && j.tags.length)
      item.tags = [...new Set([...(item.tags || []), ...j.tags])].slice(0,64);
    found.set(j.key, item);
    if (JSON.stringify(item) !== before) changed.push(item);
  }
  if (upload && changed.length) chrome.runtime.sendMessage({ jobs: changed });
}
const observed = new Map();
function syncContacts(jobs) {
  const changes = new Map();
  for (const {key, contacted} of jobs) {
    if (typeof key !== "string" || !/^[\w-]+$/.test(key) || typeof contacted !== "boolean") continue;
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
  return [...new Set(Array.from(nodes, node=>node.textContent.trim()).filter(Boolean))];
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
function communication(root) {
  const button = root.querySelector(".btn-startchat,.op-btn-chat,.btn-chat,.job-chat-btn,.chat-btn,.btn-container .btn");
  const label = button?.textContent.replace(/\s+/g,"");
  return /^(继续沟通|已沟通|继续聊天)$/.test(label) ? true :
    label === "立即沟通" ? false : undefined;
}
const observedChats = new Map();
function syncChat(root) {
  const boss = root.dataset.bossId || root.dataset.bossid;
  const ids = new Set([root.dataset.jobId, key(location.href),
    ...Array.from(root.querySelectorAll('.chat-info a[href*="job_detail/"],.job-card a[href*="job_detail/"],.chat-header a[href*="job_detail/"]'), a=>key(a.href))
  ].filter(Boolean));
  if (!boss || ids.size !== 1) return;
  const [id] = ids;
  if (!/^[\w-]+$/.test(id)) return;
  const mine = ".item-myself,.message-item.mine,.message-item-right";
  const messages = root.querySelectorAll(mine+",.item-friend,.message-item-left,.message-item.other");
  let signal;
  for (const node of messages) {
    if (node.matches(".sending,.failed,.send-fail,[data-status='failed']") ||
        node.querySelector(".send-fail,.send-error,.sending,.message-fail")) continue;
    signal = "contact";
    if (node.matches(mine) && (node.matches('[data-message-type="resume"][data-status="sent"]') ||
        node.querySelector('.resume-card[data-status="sent"],.resume-card .send-success,.resume-card .read-status'))) {
      signal = "resume";
      break;
    }
  }
  const identity = JSON.stringify([id,boss]);
  if (!signal || observedChats.get(identity) === signal || observedChats.get(identity) === "resume") return;
  observedChats.set(identity,signal);
  chrome.runtime.sendMessage({jobs:[{key:id,boss,activity:signal}]});
}
function visibleContacts() {
  const chats = [...document.querySelectorAll("#chat-input,.chat-input [contenteditable=true]")]
    .filter(input=>input.getClientRects().length);
  if (chats.length === 1) {
    const root = chats[0].closest("[data-boss-id],[data-bossid]");
    if (root) syncChat(root);
  }
  const contacts = [];
  for (const card of document.querySelectorAll(".job-card-wrapper,.job-card-wrap,.job-card-box,.job-card-container")) {
    const url = card.href || card.querySelector('a[href*="job_detail"]')?.href;
    contacts.push({key:key(url), contacted:communication(card)});
  }
  const panel = document.querySelector(".job-detail-container,.job-detail-box,.job-detail-wrap");
  const link = panel?.querySelector('.job-name[href*="job_detail"],.job-detail-header a[href*="job_detail"],h1 a[href*="job_detail"]');
  const id = key(location.href);
  if (id) contacts.push({key:id, contacted:communication(document.querySelector(".job-banner,.job-primary") || panel || document)});
  else if (link) contacts.push({key:key(link.href), contacted:communication(panel)});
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
      contacted: communication(c),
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
    contacted: communication(doc),
  };
}
function mergeDetailRecruiter(row, network) {
  if (!row?.key) return row;
  for (const item of network) {
    if (item.key !== row.key || (row.boss && item.boss && row.boss !== item.boss)) continue;
    if (row.recruiterName && item.recruiterName && row.recruiterName !== item.recruiterName) continue;
    for (const field of ["recruiterActivity", "recruiterName", "recruiterRole"]) {
      if (!row[field] && typeof item[field] === "string") row[field] = item[field].trim();
    }
  }
  return row;
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (!m.scan && !m.renderedDetail) return;
  if (/安全验证|访问验证|验证码|访问受限|访问过于频繁/.test(document.title) ||
      document.querySelector("iframe[src*='captcha'],.verify-wrap,.security-check"))
    return reply({blocked:true, diagnostic:{reason:"verify"}});
  if (/登录/.test(document.title) || document.querySelector(".login-dialog, .login-register-box"))
    return reply({blocked:true, diagnostic:{reason:"login"}});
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
  reply(mergeDetailRecruiter(detail(document, location.href), [...pendingPage].reverse()));
});
setInterval(() => {
  if (document.visibilityState === "visible" && chrome.runtime?.id)
    chrome.runtime.sendMessage({ op: "tick" }).catch(() => {});
  if (document.visibilityState === "visible" && chrome.runtime?.id) visibleContacts();
}, 2000);

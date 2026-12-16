import { imageKey } from "./boss-images.mjs";
import { chromium } from "playwright-core";
import { setTimeout as delay } from "node:timers/promises";

const origin = "https://www.zhipin.com";

const key = /^[\w-]{1,128}$/;
const clean = (s, max = 150) => (typeof s === "string" ? s.trim().slice(0, max) : "");
const yes = (x) => [true, 1, "1"].includes(x);

// Distinguish absent evidence from conflicting IDs across card and response.
function stableId(...values) {
  const ids = new Set(values.filter((v) => v !== undefined && v !== null && v !== ""));
  if (!ids.size) return;
  const [id] = ids;
  return ids.size === 1 && typeof id === "string" && key.test(id) && !["0", "null", "undefined"].includes(id)
    ? id
    : false;
}

// Only project fields needed for the library. Never persist raw responses or signed links.
function project(x) {
  const j = x?.jobInfo || x;
  if (!j) return;
  const id = j.encryptJobId || j.encryptId || x.encryptJobId;
  if (typeof id !== "string" || !key.test(id) || !clean(j.jobName)) return;
  const boss = x.bossInfo || {};
  const relations = [j, x, boss, x.relationInfo, j.relationInfo].filter(Boolean);
  const contacted = relations.some(
    (r) =>
      [r.isFriend, r.isChat, r.hasChat, r.isContacted, r.hasExchange, r.friendStatus].some(yes) ||
      [r.exchangeStatusDesc, r.relationDesc].includes("有交换"),
  );
  return {
    id,
    title: clean(j.jobName),
    companyId: stableId(
      x.encryptBrandId,
      j.encryptBrandId,
      x.brandInfo?.encryptBrandId,
      x.brandComInfo?.encryptBrandId,
      x.encryptCompanyId,
      j.encryptCompanyId,
    ),
    recruiterId: stableId(x.encryptBossId, j.encryptBossId, boss.encryptBossId),
    logoKey: imageKey(
      x.brandLogo ||
        x.brandComInfo?.brandLogo ||
        j.brandLogo ||
        x.brandInfo?.brandLogo ||
        x.brandLogoUrl ||
        x.companyLogo,
    ),
    avatarKey: imageKey(x.bossAvatar || x.bossAvatarUrl || boss.avatar || boss.bossAvatar),
    company: clean(x.brandName || x.brandComInfo?.brandName || j.brandName || x.brandInfo?.brandName),
    city: clean(j.cityName),
    salary: clean(j.salaryDesc || j.salaryName || j.salary),
    experience: clean(j.jobExperience || j.experienceName || j.experience),
    jd: clean(j.postDescription || j.jobDescription || j.jobDesc, 12000),
    contacted,
    activity:
      yes(x.bossOnline) || yes(boss.online)
        ? "在线"
        : clean(x.bossActiveTimeDesc || boss.activeTimeDesc || boss.activeTime || x.activeTimeDesc),
  };
}
function normalize(card, network) {
  const { id, title } = card;
  const field = (k) => network?.[k] || clean(card[k]);
  const sameCompany = !network?.company || !card.company || card.company === network.company;
  const companyId = (sameCompany && stableId(network?.companyId, card.companyId, card.brandId)) || undefined;
  const recruiterId = (sameCompany && stableId(network?.recruiterId, card.recruiterId)) || undefined;
  const logo = imageKey(card.logo),
    avatar = imageKey(card.avatar);
  const logoConflict = network?.logoKey && logo && logo !== network.logoKey;
  const avatarConflict = network?.avatarKey && avatar && avatar !== network.avatarKey;
  const salary = field("salary");
  const match = salary
    .replace(/\s/g, "")
    .match(/^(\d+(?:\.\d+)?)(?:[Kk千万元])?(?:[-~–至]\d+(?:\.\d+)?)?([Kk千万元])(?:\/月)?(?:[·•]\d+薪)?$/);
  const min = match ? Number(match[1]) * ({ 万: 10, 元: 0.001 }[match[2]] ?? 1) : null;
  const active = field("activity");
  const days = /^(刚刚|今天|今日|在线|当前在线|\d+(分钟|小时)前)/.test(active)
    ? 0
    : /^昨[日天]/.test(active)
      ? 1
      : /^\d+天前/.test(active)
        ? parseInt(active, 10)
        : null;
  return {
    id,
    title,
    company: field("company"),
    companyId,
    recruiterId,
    logoKey: companyId && !logoConflict ? network?.logoKey || logo : undefined,
    avatarKey: recruiterId ? (avatarConflict ? false : network?.avatarKey || avatar) : undefined,
    city: field("city").split(/[·•]/)[0],
    salary,
    min,
    days,
    experience: field("experience"),
    jd: network?.jd || clean(card.jd, 12000),
    contacted: !!(network?.contacted || card.contacted),
    url: origin + "/job_detail/" + id + ".html",
  };
}

// Executed in the managed tab. Only inspect rendered cards and scroll their own pane.
function inspect({ expected, advance }) {
  const visible = (e) => e.getClientRects().length && getComputedStyle(e).visibility === "visible";
  const shown = (q) => [...document.querySelectorAll(q)].filter(visible);
  if (
    /安全验证|访问验证|验证码|访问受限|访问过于频繁/.test(document.title) ||
    shown("iframe[src*='captcha'],.verify-wrap,.security-check").length
  )
    return { blocked: "verification" };
  if (
    /\/(login|passport)(\/|$)/.test(location.pathname) ||
    /^(BOSS直聘[-_ ]*)?(请先|扫码|用户|账号|手机)?登录/.test(document.title) ||
    shown(".login-dialog,.login-register-box input,.login-register-box canvas,.login-register-box .qrcode")
      .length
  )
    return { blocked: "login" };
  if (
    location.origin !== expected ||
    !/^\/web\/geek\/jobs?\/?$/.test(location.pathname) ||
    new URLSearchParams(location.search).getAll("query").some(Boolean)
  )
    return { blocked: "navigation" };
  const selector = ".job-card-wrapper,.job-card-wrap,.job-card-box,.job-card-container";
  const elements = shown(selector).filter((el) => !el.parentElement?.closest(selector));
  const active =
    '[aria-selected=true],[aria-current=page],.active,.selected,.current,.cur,.on,.is-active,[class$="-active"]';
  const labels = new Set();
  for (const anchor of shown("li,a,span,button,div,[role=tab]")) {
    if (
      anchor.closest(selector) ||
      anchor.childElementCount > 2 ||
      !/^推荐$|^推荐职位$|^职位推荐$/.test(anchor.textContent.trim())
    )
      continue;
    let group = anchor.parentElement;
    for (
      let depth = 0;
      depth < 4 && group && group !== document.body && !group.querySelector(selector);
      depth++, group = group.parentElement
    ) {
      for (const el of group.querySelectorAll(active)) {
        if (!visible(el)) continue;
        const label = el.textContent.trim().replace(/\s+/g, " ");
        if (/^(推荐|推荐职位|职位推荐|[^()（）]{1,48}[(（][^()（）]{1,24}[)）])$/.test(label))
          labels.add(label);
      }
      if (labels.size) break;
    }
  }
  const intent = labels.size === 1 ? [...labels][0] : null;
  const cards = elements.map((el) => {
    const text = (q) => el.querySelector(q)?.textContent.trim().slice(0, 150) || "";
    const companyLink = el.querySelector("a[href*='/gongsi/']");
    const companyId =
      companyLink?.origin === expected
        ? companyLink.pathname.match(/^\/gongsi\/([\w-]{1,128})\.html$/)?.[1]
        : undefined;
    const link = el.matches("a[href*='job_detail']") ? el : el.querySelector("a[href*='job_detail']");
    const id =
      link?.origin === expected ? link.pathname.match(/^\/job_detail\/([\w-]{1,128})\.html$/)?.[1] : null;
    return {
      id,
      title: text(".job-name,.job-title"),
      companyId,
      brandId: el.dataset.encryptBrandId,
      recruiterId:
        el.dataset.encryptBossId || el.querySelector("[data-encrypt-boss-id]")?.dataset.encryptBossId,
      logo: el
        .querySelector(".company-logo img,.company-info img,img.company-logo,.brand-logo img")
        ?.getAttribute("src"),
      avatar: el.querySelector(".boss-avatar img,.boss-info img,img.boss-avatar")?.getAttribute("src"),
      company: text(".company-name,.brand-name,.company-info h3"),
      city: text(".job-area,.job-city"),
      salary: text(".job-salary,.salary,.salary-text"),
      experience: text(".job-experience,.job-exp,.text-exper,.tag-list li"),
      activity: text(".boss-active-time,.boss-active,.active-time"),
      jd: el.querySelector(".job-description,.job-desc")?.innerText?.slice(0, 12000),
      contacted: [
        ...el.querySelectorAll(
          ".btn-startchat,.op-btn-chat,.btn-chat,.job-chat-status,.chat-status,.exchange-status",
        ),
      ].some((b) => visible(b) && /^(已沟通|继续沟通|有交换|继续聊天|已聊过)$/.test(b.innerText.trim())),
    };
  });
  const empty = !!shown(".job-list-empty,.job-empty,.search-job-result .empty").length;
  const end = shown(".job-list-end,.no-more,.load-more,.job-list-more,.loadmore").some((el) =>
    /^(没有更多(职位|岗位)?了?|已到底|到底了|没有更多数据)$/.test(el.innerText.trim()),
  );
  const signature = JSON.stringify(cards.map((c) => [c.id, c.title]));
  let canScroll = false;
  if (elements.length) {
    const root = document.scrollingElement;
    let pane = elements.at(-1).parentElement;
    while (
      pane &&
      pane !== root &&
      !(
        pane.scrollHeight > pane.clientHeight &&
        /^(auto|scroll|overlay)$/.test(getComputedStyle(pane).overflowY)
      )
    )
      pane = pane.parentElement;
    const target = pane || root;
    canScroll = target && target.scrollHeight > target.scrollTop + target.clientHeight + 1;
    if (canScroll && advance?.intent === intent && advance.signature === signature)
      target.scrollBy({ top: Math.max(1, target.clientHeight * 0.8), behavior: "instant" });
  }
  return { intent, cards, signature, end, empty, canScroll };
}

export function managedChrome(profile) {
  let context, page;
  return {
    async page() {
      if (!context) {
        context = await chromium.launchPersistentContext(profile, {
          channel: "chrome",
          headless: false,
          acceptDownloads: false,
          serviceWorkers: "block",
          timeout: 20000,
        });
        context.on("close", () => {
          context = undefined;
          page = undefined;
        });
        page = context.pages()[0];
      }
      if (!page || page.isClosed()) page = await context.newPage();
      return page;
    },
    async close() {
      await context?.close();
    },
  };
}

export async function scanRecommendations(
  page,
  { maxWindows = 12, intent, signal, commit, interval = 15000, waitMs = 12000, site = origin },
) {
  signal.throwIfAborted();
  const cdp = await page.context().newCDPSession(page);
  const network = new Map(),
    pending = new Set(),
    batches = [];
  let denied,
    frame,
    loader,
    incomplete = false;
  try {
    await cdp.send("Network.enable");
    frame = (await cdp.send("Page.getFrameTree")).frameTree.frame.id;
    cdp.on("Network.responseReceived", ({ frameId, loaderId, requestId, type, response }) => {
      if (frameId !== frame) return;
      const url = new URL(response.url);
      if (type === "Document" && url.origin === site) {
        if (loader && loader !== loaderId) denied = "navigation";
        loader = loaderId;
      }
      if (url.origin !== site || loaderId !== loader) return;
      if (type !== "Document" && !/^\/wapi\/zpgeek\/(?:job|recommend|search)(?:[./]|$)/.test(url.pathname))
        return;
      if ([401, 403, 429].includes(response.status)) {
        denied = response.status === 401 ? "login" : "restricted";
        return;
      }
      if (type !== "Document" && ["Fetch", "XHR"].includes(type)) {
        if (response.status === 200) pending.add(requestId);
        else if (response.status >= 400) incomplete = true;
      }
    });
    cdp.on("Network.loadingFailed", ({ requestId }) => {
      if (pending.delete(requestId)) incomplete = true;
    });
    cdp.on("Network.loadingFinished", async ({ requestId, encodedDataLength }) => {
      if (!pending.has(requestId)) return;
      try {
        if (encodedDataLength > 5000000) {
          incomplete = true;
          return;
        }
        const { body, base64Encoded } = await cdp.send("Network.getResponseBody", { requestId });
        const v = JSON.parse(base64Encoded ? Buffer.from(body, "base64").toString() : body);
        const data = v?.zpData;
        if (Number(v?.code ?? 0) !== 0) {
          denied = "restricted";
          return;
        }
        if (!Array.isArray(data?.jobList)) return;
        if (data.jobList.length > 500) {
          incomplete = true;
          return;
        }
        const jobs = data.jobList.map(project).filter(Boolean);
        for (const j of jobs) network.set(j.id, j);
        batches.push({ jobs, invalid: jobs.length !== data.jobList.length, more: data.hasMore ?? data.more });
      } catch {
        incomplete = true;
      } finally {
        pending.delete(requestId);
      }
    });
    signal.throwIfAborted();
    await page.goto(site + "/web/geek/job", { waitUntil: "domcontentloaded", timeout: 20000 });
    const documentLoader = (await cdp.send("Page.getFrameTree")).frameTree.frame.loaderId;
    let previous, selected, advance;
    const seen = new Set();
    let gaps = false;
    for (let i = 0; i < maxWindows; i++) {
      signal.throwIfAborted();
      if (advance) {
        await delay(interval, undefined, { signal });
        if (denied) return denied;
        if ((await cdp.send("Page.getFrameTree")).frameTree.frame.loaderId !== documentLoader)
          return "navigation";
        const ready = await page.evaluate(inspect, { expected: site });
        if (ready.blocked) return ready.blocked;
        if (ready.intent !== selected) return "intent_changed";
        if (ready.signature === previous && !ready.end)
          await page.evaluate(inspect, { expected: site, advance });
      }
      const deadline = Date.now() + waitMs;
      let snap;
      while (true) {
        signal.throwIfAborted();
        snap = await page.evaluate(inspect, { expected: site });
        if (denied || snap.blocked) return denied || snap.blocked;
        if (selected && snap.intent && snap.intent !== selected) return "intent_changed";
        if (
          snap.intent &&
          (!intent || intent === snap.intent) &&
          (snap.cards.length || snap.empty) &&
          (snap.signature !== previous || snap.end)
        )
          break;
        if (Date.now() >= deadline)
          return intent && intent !== snap.intent
            ? "intent_changed"
            : !snap.intent
              ? "intent_missing"
              : previous
                ? "stalled"
                : "no_cards";
        if (
          advance &&
          snap.intent === selected &&
          snap.signature === previous &&
          !pending.size &&
          snap.canScroll
        )
          await page.evaluate(inspect, { expected: site, advance });
        await delay(200, undefined, { signal });
      }
      await delay(Math.min(400, waitMs), undefined, { signal });
      while (pending.size && Date.now() < deadline && !denied) await delay(50, undefined, { signal });
      if (pending.size) incomplete = true;
      const stable = await page.evaluate(inspect, { expected: site });
      if (denied || stable.blocked) return denied || stable.blocked;
      if (stable.intent !== snap.intent) return "intent_changed";
      if ((await cdp.send("Page.getFrameTree")).frameTree.frame.loaderId !== documentLoader)
        return "navigation";
      if (stable.signature !== snap.signature) return "list_changed";
      selected = stable.intent;
      const jobs = [],
        ids = new Set();
      let missing = 0;
      for (const card of stable.cards) {
        const j = network.get(card.id);
        if (!card.id || !card.title || (j && j.title !== card.title)) {
          missing++;
          continue;
        }
        if (ids.has(card.id)) continue;
        ids.add(card.id);
        seen.add(card.id);
        jobs.push(normalize(card, j));
      }
      const unmatched = batches.some((b) => b.invalid || b.jobs.some((j) => !seen.has(j.id)));
      const last = batches.at(-1);
      const verified =
        last?.jobs.length > 0 &&
        last.jobs.some((j) => stable.cards.some((c) => c.id === j.id)) &&
        last.more === false;
      if (missing) gaps = true;
      signal.throwIfAborted();
      commit({ intent: selected, jobs, missing, observed: stable.cards.length });
      if (stable.empty || stable.end || verified) {
        if (
          gaps ||
          unmatched ||
          incomplete ||
          pending.size ||
          last?.more === true ||
          (stable.empty && stable.cards.length) ||
          (!jobs.length && !stable.empty)
        )
          return "coverage_gap";
        return "end";
      }
      previous = stable.signature;
      advance = { signature: previous, intent: selected };
    }
    return "window_limit";
  } finally {
    await cdp.detach().catch(() => {});
  }
}

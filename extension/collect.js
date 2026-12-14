const found = new Map();
function record(jobs) {
  const changed = [];
  for (const j of jobs) {
    if (!j.title || !j.key) continue;
    const item = found.get(j.key) || {},
      before = JSON.stringify(item);
    for (const k of [
      "key",
      "title",
      "company",
      "salary",
      "location",
      "experience",
      "description",
      "boss",
    ])
      if (typeof j[k] === "string" && j[k]) item[k] = j[k];
    if (typeof j.contacted === "boolean")
      item.contacted = item.contacted || j.contacted;
    found.set(j.key, item);
    if (JSON.stringify(item) !== before) changed.push(item);
  }
  if (changed.length) chrome.runtime.sendMessage({ jobs: changed });
}
window.addEventListener("message", (e) => {
  if (
    e.source === window &&
    e.data?.type === "jobdesk" &&
    Array.isArray(e.data.jobs)
  )
    record(e.data.jobs);
});
const key = (url) => url?.match(/job_detail\/([\w-]+)\.html/)?.[1];
const experience = (root) =>
  [
    ...root.querySelectorAll(
      ".job-info .tag-list li,.job-card-left .tag-list li,.job-banner .tag-list li,.job-primary .tag-list li",
    ),
  ]
    .map((node) => node.textContent.trim())
    .find((text) =>
      /(?:经验|不限|应届|在校|\d+\s*(?:-|–|—|至)\s*\d+年|\d+年以上)/.test(text),
    );
setInterval(() => {
  const jobs = [];
  for (const c of document.querySelectorAll(
    ".job-card-wrapper,.job-card-wrap",
  )) {
    const text = (q) => c.querySelector(q)?.textContent.trim();
    jobs.push({
      key: key(c.querySelector('a[href*="job_detail"]')?.href),
      title: text(".job-name"),
      contacted: /^(继续沟通|已沟通)$/.test(text(".op-btn-chat,.btn-startchat"))
        ? true
        : undefined,
      salary: text(".job-salary,.salary"),
      company: text(".company-name,.boss-name .company"),
      location: text(".job-area"),
      experience: experience(c),
    });
  }
  const job = detail(document, location.href);
  if (job) jobs.push(job);
  record(jobs);
}, 1800);
function detail(doc, url) {
  const title = doc
    .querySelector(".job-banner h1,.job-primary h1")
    ?.textContent.trim();
  if (!key(url) || !title) return null;
  const btn = doc.querySelector(".btn-startchat,.op-btn-chat");
  const label = btn?.textContent.trim();
  const desc = doc.querySelector(
    ".job-sec-text,.job-detail-section .job-detail-body,.job-detail .text",
  );
  desc?.querySelectorAll("br").forEach((br) => {
    if (doc !== document) br.replaceWith("\n");
  });
  return {
    key: key(url),
    title,
    experience: experience(doc),
    description: (desc?.innerText || desc?.textContent)?.trim(),
    boss:
      btn?.dataset.bossid ||
      btn?.dataset.bossId ||
      doc.querySelector(".job-boss-info [data-boss-id]")?.dataset.bossId,
    contacted:
      label === "继续沟通" ? true : label === "立即沟通" ? false : undefined,
  };
}
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (
    !m.detail ||
    !/^https:\/\/www\.zhipin\.com\/job_detail\/[\w-]+\.html$/.test(m.detail)
  )
    return;
  fetch(m.detail, {
    credentials: "include",
    signal: AbortSignal.timeout(12000),
  })
    .then(async (res) => {
      if (!res.ok || key(res.url) !== key(m.detail)) return reply(null);
      const doc = new DOMParser().parseFromString(
        await res.text(),
        "text/html",
      );
      reply(detail(doc, res.url));
    })
    .catch(() => reply(null));
  return true;
});
setInterval(() => {
  if (document.visibilityState === "visible" && chrome.runtime?.id)
    chrome.runtime.sendMessage({ op: "tick" }).catch(() => {});
}, 6000);

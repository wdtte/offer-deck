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
      "description",
      "boss",
    ])
      if (typeof j[k] === "string" && j[k]) item[k] = j[k];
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
setInterval(() => {
  const jobs = [];
  for (const c of document.querySelectorAll(
    ".job-card-wrapper,.job-card-wrap",
  )) {
    const text = (q) => c.querySelector(q)?.textContent.trim();
    jobs.push({
      key: key(c.querySelector('a[href*="job_detail"]')?.href),
      title: text(".job-name"),
      salary: text(".job-salary,.salary"),
      company: text(".company-name,.boss-name .company"),
      location: text(".job-area"),
    });
  }
  const title = document
    .querySelector(".job-banner h1,.job-primary h1")
    ?.textContent.trim();
  if (title)
    jobs.push({
      key: key(location.href),
      title,
      description: document.querySelector(".job-sec-text")?.innerText,
    });
  record(jobs);
}, 1800);

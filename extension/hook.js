function contactStatus(...sources) {
  let negative = false;
  for (const source of sources) {
    if (!source) continue;
    if ([1, "1"].includes(source.friendStatus) ||
        [source.isFriend, source.isChat, source.hasChat, source.isContacted]
          .some(value => value === true || value === 1 || value === "1")) return true;
    // A missing friendship alone says nothing about a prior conversation.
    if (source.hasChat === false || source.isContacted === false) negative = true;
  }
  return negative ? false : undefined;
}

function capture(v) {
  const data = v?.zpData?.jobDetail || v?.zpData;
  if (!data) return;
  const jobs = (
    Array.isArray(data.jobList) ? data.jobList : data.jobInfo || data.jobName || data.encryptJobId ? [data] : []
  )
    .map((x) => {
      const j = x.jobInfo || x;
      const relations = [x, j, x.bossInfo, x.relationInfo, j.relationInfo,
        x === data ? v.zpData.relationInfo : undefined];
      const exchanged = relations.some(r => r?.hasExchange === true ||
        r?.exchangeStatusDesc === "有交换" || r?.relationDesc === "有交换");
      return {
        key: j.encryptJobId || j.encryptId || x.encryptJobId,
        tags: [j.skills,j.jobSkills,j.jobLabels,j.jobKeywords,j.jobKeywordList,x.skills]
          .filter(Array.isArray).flat().map(t=>typeof t === "string" ? t : t?.name || t?.label)
          .filter(t=>typeof t === "string" && t.trim()).map(t=>t.trim()),
        title: j.jobName,
        company: x.brandName || x.brandComInfo?.brandName || j.brandName || x.brandInfo?.brandName,
        logo: x.brandLogo || x.brandComInfo?.brandLogo || j.brandLogo ||
          x.brandComInfo?.logo || x.brandInfo?.brandLogo || x.brandLogoUrl || x.companyLogo,
        salary: [j.salaryDesc, j.salary, j.salaryName].find(s => typeof s === "string" && /[万千元kK面议]/.test(s)),
        location: j.cityName,
        experience: [j.jobExperience, j.experienceName, j.experience, j.jobExperienceName, j.experienceDesc]
          .find(s => typeof s === "string" && /年|应届|在校|不限|经验/.test(s) && !s.includes("学历")),
        description: j.postDescription || j.jobDescription || j.jobDesc,
        exchanged: exchanged || undefined,
        contacted: exchanged || contactStatus(...relations),
        boss: x.encryptBossId || x.bossInfo?.encryptBossId,
        recruiterName: x.bossName || x.bossInfo?.name || x.bossInfo?.bossName,
        recruiterRole: x.bossTitle || x.bossInfo?.title || x.bossInfo?.bossTitle,
        recruiterActivity: [x.bossOnline, x.bossInfo?.online, x.bossInfo?.bossOnline]
          .some(value => value === true || value === 1 || value === "1")
          ? "在线" : [x.bossActiveTimeDesc, x.bossInfo?.activeTimeDesc,
            x.bossInfo?.activeTime, x.bossActiveTime, x.activeTimeDesc,
            x.bossInfo?.bossActiveTimeDesc, j.bossActiveTimeDesc, x.bossInfo?.activeDesc]
            .find(value => typeof value === "string" && /活跃|在线|前$/.test(value.trim())),
      };
    })
    .filter((j) => (j.key && (j.title || typeof j.contacted === "boolean")) || (j.company && j.logo));
  if (jobs.length)
    window.postMessage({ type: "jobdesk", jobs }, location.origin);
}
const send = XMLHttpRequest.prototype.send;
XMLHttpRequest.prototype.send = function (...args) {
  this.addEventListener(
    "load",
    () => {
      try {
        if (this.responseURL.includes("/wapi/zpgeek/"))
          capture(
            this.responseType === "json"
              ? this.response
              : JSON.parse(this.responseText),
          );
      } catch {}
    },
    { once: true },
  );
  return send.apply(this, args);
};
const nativeFetch = window.fetch;
window.fetch = async function (...args) {
  const response = await nativeFetch.apply(this, args);
  if (response.url.includes("/wapi/zpgeek/"))
    response
      .clone()
      .json()
      .then(capture)
      .catch(() => {});
  return response;
};

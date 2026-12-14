function capture(v) {
  const data = v?.zpData;
  if (!data) return;
  const jobs = (
    Array.isArray(data.jobList) ? data.jobList : data.jobInfo ? [data] : []
  )
    .map((x) => {
      const j = x.jobInfo || x;
      return {
        key: j.encryptJobId || j.encryptId,
        title: j.jobName,
        company: x.brandName || x.brandComInfo?.brandName,
        salary: j.salaryDesc,
        location: j.cityName,
        experience: j.jobExperience || j.experienceName || j.experience,
        description: j.postDescription,
        contacted: [x, j, x.bossInfo].some(
          (v) =>
            v?.friendStatus === 1 || v?.isFriend === true || v?.isChat === true,
        )
          ? true
          : undefined,
        boss: x.encryptBossId || x.bossInfo?.encryptBossId,
      };
    })
    .filter((j) => j.key && j.title);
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

const store = chrome.storage.local;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(op, data = {}, token) {
  const r = await fetch("http://127.0.0.1:17639/" + op, {
    method: "POST",
    headers: { "X-Token": token || (await store.get("token")).token },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(7000),
  });
  if (!r.ok) throw Error("连接失败，请检查配对码和应用状态");
  return r.json();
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
    .catch(() => store.set({ status: "待同步，请打开 Offer Deck 并检查配对" }));
  return syncing;
}
chrome.alarms.create("sync", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(() => {
  sync();
  poll();
});
chrome.runtime.onMessage.addListener((m, s, reply) => {
  (async () => {
    if (m.jobs && s.tab) {
      if (!(await store.get("token")).token) return;
      await store.set({ ["pending-" + crypto.randomUUID()]: m.jobs });
      return sync();
    }
    if (s.tab && m.op === "tick") return poll(s.tab.id);
    if (s.tab) return;
    if (m.op === "pair") {
      await api("ping", {}, m.token);
      await store.set({ token: m.token, status: "已连接，请刷新职位页" });
      await sync();
    }
  })()
    .catch((e) => store.set({ status: String(e) }))
    .finally(() => reply(true));
  return true;
});
let busy = false,
  nextDetail = 0;
async function poll(tabId) {
  if (busy) return;
  busy = true;
  try {
    if (!(await store.get("token")).token) return;
    const job = await api("claim_v2");
    if (!job) {
      if (tabId && Date.now() > nextDetail) {
        nextDetail = Date.now() + 12000;
        const url = await api("detail");
        if (url) {
          const item = await chrome.tabs
            .sendMessage(tabId, { detail: url })
            .catch(() => null);
          if (item?.title && url.endsWith("/" + item.key + ".html"))
            await api("jobs", [item]);
          if(item?.description)await store.set({status:"已补充岗位详情 · "+new Date().toLocaleTimeString()});else {
            nextDetail = Date.now() + 60000;
            await store.set({
              status: "详情暂不可读，已放慢采集。可在原网页浏览详情。",
            });
          }
        }
      }
      return;
    }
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

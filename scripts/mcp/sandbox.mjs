// No user-supplied URLs, profiles, account data, or external traffic.
import { chromium } from "playwright-core";

const jobs = [
  [
    "Go 可观测性工程师",
    "松岚云",
    "杭州",
    32,
    "陆女士",
    1,
    "负责 OpenTelemetry 链路追踪平台。使用 Go 优化海量日志采集与存储，参与轮值。",
  ],
  [
    "平台研发工程师",
    "青屿数据",
    "上海",
    29,
    "郑先生",
    3,
    "基于 Go 和 Kubernetes 建设多租户平台。负责集群调度及资源隔离。",
  ],
  [
    "后端开发工程师",
    "澄川科技",
    "杭州",
    28,
    "白女士",
    5,
    "负责 Go 订单服务和消息队列。需要有跨团队协作经验。",
  ],
  ["后端工程师（驻场）", "晨桥技术", "南京", 18, "林先生", 15, "客户现场驻场，维护 Java 服务。"],
  [
    "数据基础架构工程师",
    "千屿计算",
    "上海",
    35,
    "沈女士",
    2,
    "开发实时计算引擎。使用 Rust 和 Flink 处理流式数据。",
  ],
  [
    "Go 开发工程师",
    "松岚云",
    "杭州",
    30,
    "陆女士",
    1,
    "使用 Go 维护指标查询服务。负责 Prometheus 数据接入。",
  ],
  ["前端工程师", "白帆网络", "杭州", 26, "杨先生", 4, "使用 React 维护管理平台，参与交互设计。"],
  ["高级后端工程师", "栖原网络", "上海", 0, "许女士", null, ""],
  ["后端平台工程师", "野渡智能", "杭州", 33, "李先生", 1, "维护 Go 推理网关。平台涉及模型服务与限流。"],
  ["服务端开发", "溪谷互动", "上海", 22, "彭先生", 9, "外包项目交付，维护 Node.js 服务。"],
  ["分布式存储工程师", "雾岛系统", "杭州", 36, "林女士", 2, "负责 Go 分布式存储。优化写放大和故障恢复。"],
  ["后端架构师", "微岸软件", "深圳", 40, "叶先生", 4, "负责 Java 跨地域架构和交易一致性。"],
].map(([title, company, city, min, recruiter, days, jd], i) => ({
  id: "J" + (101 + i),
  title,
  company,
  city,
  min: min || null,
  salary: min ? min + "–" + (min + 12) + "K" : "面议",
  recruiter,
  boss: "R" + (i === 5 ? 0 : i),
  days,
  jd,
  experience: i % 2 ? "5–10 年" : "3–5 年",
  contacted: i === 8,
  scenario: i === 2 ? "uncertain" : i === 10 ? "mismatch" : "ok",
}));

async function sandbox() {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    page.setDefaultTimeout(5000);
    await page.route("**/*", (route) => route.abort());
    return { browser, page };
  } catch (e) {
    await browser.close();
    throw e;
  }
}

// Serve overlapping virtual windows to a disposable Chrome page, never the live site.
export async function collect(onProgress = () => {}) {
  const { browser, page } = await sandbox();
  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    const pending = new Map(),
      metadata = new Map();
    cdp.on("Network.responseReceived", ({ requestId, response }) => {
      if (response.url.startsWith("https://fixture.invalid/list/")) pending.set(response.url, requestId);
    });
    await page.route("https://fixture.invalid/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/")
        return route.fulfill({
          contentType: "text/html",
          body: '<main style="height:200px;overflow:auto"></main>',
        });
      const offset = Number(path.split("/").pop());
      return route.fulfill({
        json: { list: jobs.slice(offset, offset + 5), more: offset + 5 < jobs.length },
      });
    });
    await page.goto("https://fixture.invalid/");
    await page.evaluate(() => {
      const pane = document.querySelector("main");
      let offset = 0,
        loading = false;
      async function load() {
        if (loading || pane.dataset.end === "true") return;
        loading = true;
        const batch = offset;
        const { list, more } = await fetch("/list/" + batch).then((r) => r.json());
        pane.replaceChildren(
          ...list.map((j) => {
            const card = document.createElement("article");
            card.dataset.id = j.id;
            card.textContent = j.title;
            card.style.height = "90px";
            return card;
          }),
        );
        pane.scrollTop = 0;
        pane.dataset.end = String(!more);
        pane.dataset.batch = String(batch);
        offset += list.length - 1;
        loading = false;
      }
      pane.onscroll = () => {
        if (pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1) void load();
      };
      void load();
    });
    const rows = new Map(),
      windows = [];
    let prev = "",
      complete = false,
      seen = 0;
    for (let round = 0; round < 20; round++) {
      await page.waitForFunction((old) => {
        const batch = document.querySelector("main").dataset.batch;
        return batch && batch !== old;
      }, prev);
      const { batch, end, cards } = await page.locator("main").evaluate((pane) => ({
        ...pane.dataset,
        cards: [...pane.children].map((c) => [c.dataset.id, c.textContent]),
      }));
      const requestId = pending.get("https://fixture.invalid/list/" + batch);
      if (!requestId) throw Error("没有收到当前列表的 CDP 响应");
      const response = await cdp.send("Network.getResponseBody", { requestId });
      const payload = JSON.parse(
        response.base64Encoded ? Buffer.from(response.body, "base64").toString() : response.body,
      );
      metadata.clear();
      for (const j of payload.list) metadata.set(j.id, j);
      const before = rows.size;
      for (const [id, title] of cards) {
        if (!id || metadata.get(id)?.title !== title) throw Error("岗位卡片和网络记录不一致");
        rows.set(id, metadata.get(id));
        seen++;
      }
      windows.push({ batch, ids: cards.map((c) => c[0]), added: rows.size - before });
      onProgress({ windows: windows.length, seen, duplicates: seen - rows.size });
      if (end === "true" && !payload.more) {
        complete = true;
        break;
      }
      prev = batch;
      await page.locator("main").evaluate(async (pane) => {
        while (pane.scrollTop + pane.clientHeight < pane.scrollHeight - 1) {
          pane.scrollBy(0, pane.clientHeight * 0.8);
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
      });
    }
    return {
      jobs: [...rows.values()],
      windows,
      scan: { seen, duplicates: seen - rows.size, windows: windows.length, complete },
    };
  } finally {
    await browser.close();
  }
}

// Fixture-only chat. No arbitrary navigation or network operations.
export async function chatWindow() {
  const { browser, page } = await sandbox();
  return {
    close: () => browser.close(),
    async locate(job) {
      const live = jobs.find((j) => j.id === job.id);
      if (!live) return "岗位已下架";
      await page.setContent(
        "<main><h1></h1><button>开始模拟沟通</button><section hidden><textarea></textarea><button>发送文字</button><input type=file><ol></ol></section></main>",
      );
      await page.evaluate((j) => {
        const title = document.querySelector("h1"),
          chat = document.querySelector("section"),
          list = document.querySelector("ol");
        title.textContent = j.title;
        title.dataset.boss = j.scenario === "mismatch" ? "changed" : j.boss;
        document.querySelector("button").onclick = () => {
          chat.hidden = false;
        };
        function append(value) {
          const li = document.createElement("li");
          li.textContent = value;
          list.append(li);
        }
        chat.querySelector("button").onclick = () => {
          if (j.scenario !== "uncertain") append(chat.querySelector("textarea").value);
        };
        chat.querySelector("input").onchange = (e) => append(e.target.files[0].name);
      }, live);
      if (
        (await page.locator("h1").textContent()) !== job.title ||
        (await page.locator("h1").getAttribute("data-boss")) !== job.boss
      )
        return "招聘者或岗位已变更";
      return live.contacted ? "已沟通" : "";
    },
    async open() {
      await page.locator("main > button").click();
      return page.locator("section").isVisible();
    },
    async text(body) {
      await page.locator("textarea").fill(body);
      await page.locator("section button").click();
      return (await page.locator("li").allTextContents()).includes(body);
    },
    async attach(name) {
      await page
        .locator("input")
        .setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from("SYNTHETIC") });
      return (await page.locator("li").allTextContents()).includes(name);
    },
  };
}

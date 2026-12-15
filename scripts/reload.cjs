const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const {randomUUID} = require("node:crypto");
const {join} = require("node:path");
const {setTimeout: wait} = require("node:timers/promises");
process.chdir(join(__dirname, ".."));
const dir = join(require("node:os").homedir(), "Library/Application Support/local.jobdesk.app");

function checkIdle(root = dir) {
  const current = fs.existsSync(join(root, "applyst.db"));
  const file = join(root, current ? "applyst.db" : "data.db");
  if (!fs.existsSync(file)) return;
  const db = new (require("node:sqlite").DatabaseSync)(file, {readOnly:true});
  try {
    const batches = current && db.prepare(`SELECT count(*) AS n FROM sqlite_master
      WHERE type='table' AND name IN ('batch_tasks','delivery_days')`).get().n === 2;
    const unpaused = batches ? `AND NOT EXISTS (
      SELECT 1 FROM batch_tasks b JOIN delivery_days d ON d.day=b.day
      WHERE b.task=q.id AND d.paused=1)` : "";
    const active = db.prepare(current ? `SELECT q.state FROM delivery_queue q
      WHERE q.state='sending' OR (q.state='queued' AND q.authorized_until>unixepoch() ${unpaused})
      ORDER BY q.state='sending' DESC LIMIT 1` : `SELECT d.state FROM deliveries d LEFT JOIN dispatch s ON s.task=d.id
      WHERE d.state='sending' OR (d.state='queued' AND s.authorized_until>unixepoch())
      ORDER BY d.state='sending' DESC LIMIT 1`).get();
    if (active?.state === "sending") throw Error("投递正在执行，请等待回执后再重载");
    if (active) throw Error(batches ? "仍有未暂停的授权投递，请暂停执行或撤销授权后再重载" : "仍有授权投递，请撤销授权后再重载");
  } finally { db.close(); }
}

async function app() {
  execFileSync("cargo", ["build","--locked"], {stdio:"inherit"});
  checkIdle();
  const running = () => execFileSync("osascript", ["-e",
    'application id "local.jobdesk.app" is running'], {encoding:"utf8"}).trim() === "true";
  if (running()) {
    execFileSync("osascript", ["-e",'tell application id "local.jobdesk.app" to quit']);
    for (let i=0; i<40 && running(); i++) await wait(200);
    if (running()) throw Error("旧应用未退出，已停止打包");
  }
  execFileSync("sh", ["package-mac.sh"], {stdio:"inherit"});
  execFileSync("open", [join(process.cwd(),"Applyst.app")]);
  for (let i=0; i<50; i++) {
    await wait(200);
    try {
      const res = await fetch("http://127.0.0.1:17639/ping", {
        method:"POST", headers:{"X-Token":fs.readFileSync(join(dir,"token"),"utf8").trim()},
        body:"{}", signal:AbortSignal.timeout(500),redirect:"error"
      });
      if (res.ok && await res.json() === true) return console.log("Applyst 已启动");
    } catch {}
  }
  throw Error("应用启动超时，请检查 17639 端口");
}

async function requestReloadCheck() {
  try {
    const res = await fetch("http://127.0.0.1:17639/reload_check", {
      method:"POST", headers:{"X-Token":fs.readFileSync(join(dir,"token"),"utf8").trim()},
      redirect:"error", signal:AbortSignal.timeout(1500)
    });
    return res.ok && await res.json() === true;
  } catch {
    return false;
  }
}

function reloadTargets(mode, root = dir) {
  const targets = [];
  if (mode !== "connector") targets.push("extension");
  if (mode === "connector" || (mode === "auto" && hasConnector(root))) {
    targets.push(join(root, "Applyst-extension"));
  }
  return targets;
}

function extension(mode) {
  checkIdle();
  const targets = reloadTargets(mode);
  const root = join(dir, "Applyst-extension");
  if (targets.includes(root)) {
    if (!fs.existsSync(join(root, "manifest.json"))) {
      throw Error("请先在 Connector 安装扩展，或用 make reload-extension 重载仓库目录");
    }
    // Only update the bundled files. Leave pairing data and browser storage alone.
    const manifest = JSON.parse(fs.readFileSync("extension/manifest.json", "utf8"));
    const files = ["worker.js", "hook.js", "collect.js", "popup.js", "popup.html",
      ...Object.values(manifest.icons), "manifest.json"];
    fs.mkdirSync(join(root, "icons"), {recursive:true});
    for (const name of files) fs.copyFileSync(join("extension", name), join(root, name));
  }
  const markers = targets.map(target => ({
    file:join(target, "dev-reload.json"), id:randomUUID(),
    label:target === root ? "Connector" : "仓库 extension"
  }));
  const server = http.createServer((req,res) => {
    const source = markers.find(marker => req.url === "/" + marker.id);
    if (req.method !== "POST" || !source) return res.writeHead(404).end();
    res.writeHead(204, {Connection:"close"}).end();
    if (!server.listening) return;
    console.log("Chrome 扩展已重载（" + source.label + "）");
    clearTimeout(timer);
    server.close();
  });
  const timer = setTimeout(() => {
    console.error("未收到扩展回执。请在 chrome://extensions 重新加载 Applyst 扩展。");
    process.exitCode = 1;
    server.close();
  }, 80000);
  server.listen(0,"127.0.0.1",()=>{
    process.on("exit",()=>{
      for (const {file,id} of markers) {
        if (fs.existsSync(file) && fs.readFileSync(file,"utf8").includes(id)) fs.unlinkSync(file);
      }
    });
    for (const {file,id} of markers) {
      fs.writeFileSync(file, JSON.stringify({id,port:server.address().port,expires:Date.now()+80000}));
    }
    console.log("已写入重载标记（" + markers.map(m=>m.label).join("、") + "），正在通知桌面端唤醒扩展");
    requestReloadCheck().then(ok => {
      if (server.listening) console.log(ok
        ? "桌面端已接受检查请求，等待 Chrome 扩展回执（最多 80 秒）"
        : "桌面端未响应主动检查，等待扩展定时检查（最多 80 秒）");
    });
    const hint = setTimeout(() => {
      console.log("仍未收到回执。首次升级可在 chrome://extensions 重新加载 Applyst，确认加载目录与本次更新目标一致。");
    }, 8000);
    server.once("close", () => clearTimeout(hint));
  });
}
function hasConnector(root = dir) {
  return fs.existsSync(join(root, "Applyst-extension", "manifest.json"));
}

if (require.main !== module) module.exports = {checkIdle, reloadTargets};
else if (process.argv[2] === "app") app().catch(e=>{ console.error(e.message); process.exitCode=1; });
else if (["auto","extension","connector"].includes(process.argv[2])) extension(process.argv[2]);

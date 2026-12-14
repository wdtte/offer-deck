const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const {randomUUID} = require("node:crypto");
const {join} = require("node:path");
const {setTimeout: wait} = require("node:timers/promises");
process.chdir(join(__dirname, ".."));
const dir = join(require("node:os").homedir(), "Library/Application Support/local.jobdesk.app");

function checkIdle() {
  const current = fs.existsSync(join(dir, "applyst.db"));
  const file = join(dir, current ? "applyst.db" : "data.db");
  if (!fs.existsSync(file)) return;
  const db = new (require("node:sqlite").DatabaseSync)(file, {readOnly:true});
  try {
    const active = db.prepare(current ? `SELECT 1 FROM delivery_queue WHERE state='sending' OR (state='queued' AND authorized_until>unixepoch()) LIMIT 1` : `SELECT 1 FROM deliveries d LEFT JOIN dispatch s ON s.task=d.id
      WHERE d.state='sending' OR (d.state='queued' AND s.authorized_until>unixepoch()) LIMIT 1`).get();
    if (active) throw Error("投递已授权或正在执行，已停止重载");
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

function extension(connector = false) {
  checkIdle();
  const root = connector ? join(dir, "Applyst-extension") : "extension";
  if (connector) {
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
  const file = join(root, "dev-reload.json");
  const id = randomUUID();
  const server = http.createServer((req,res) => {
    if (req.method !== "POST" || req.url !== "/" + id) return res.writeHead(404).end();
    res.writeHead(204, {Connection:"close"}).end();
    console.log("Chrome 扩展已重载");
    clearTimeout(timer);
    server.close();
  });
  const timer = setTimeout(() => {
    console.error("未收到扩展回执。请在 chrome://extensions 重新加载 Applyst 扩展。");
    process.exitCode = 1;
    server.close();
  }, 80000);
  server.listen(0,"127.0.0.1",()=>{
    fs.writeFileSync(file, JSON.stringify({id,port:server.address().port,expires:Date.now()+80000}));
    console.log("等待 Chrome 扩展重载，通常在下一次定时检查时完成");
    process.on("exit",()=>{
      if (fs.existsSync(file) && fs.readFileSync(file,"utf8").includes(id)) fs.unlinkSync(file);
    });
  });
}
if (process.argv[2] === "app") app().catch(e=>{ console.error(e.message); process.exitCode=1; });
else if (process.argv[2] === "extension") extension();
else if (process.argv[2] === "connector") extension(true);

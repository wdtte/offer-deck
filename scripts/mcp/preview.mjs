import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const client = new Client({ name: "Applyst-Sandbox-Host", version: "0.1.0" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("./server.mjs", import.meta.url))],
  }),
);
const jobs = (await client.readResource({ uri: "ui://applyst/jobs.html" })).contents[0].text;
const widget = (await client.readResource({ uri: "ui://applyst/candidates.html" })).contents[0].text;
const log = (await client.readResource({ uri: "ui://applyst/log.html" })).contents[0].text;
const host = await readFile(new URL("../../gen/mcp/host.js", import.meta.url));
const origin = "127.0.0.1:" + (Number(process.env.PORT) || 4175);
const server = createServer(async (req, res) => {
  const url = req.url.split("?")[0];
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; connect-src 'self'; frame-ancestors 'self'; frame-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:",
  );
  if (req.headers.host !== origin) return res.writeHead(403).end();
  if (
    url === "/tool" &&
    req.method === "POST" &&
    req.headers.origin === "http://" + origin &&
    req.headers["content-type"] === "application/json"
  ) {
    try {
      let text = "";
      for await (const chunk of req.setEncoding("utf8")) {
        text += chunk;
        if (text.length > 65536) throw Error("请求过长");
      }
      const { name, arguments: args } = JSON.parse(text);
      const result = await client.callTool({ name, arguments: args });
      return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
    } catch (e) {
      return res.writeHead(400).end(String(e));
    }
  }
  if (url === "/host.js") return res.writeHead(200, { "Content-Type": "text/javascript" }).end(host);
  if (url === "/jobs" || url === "/widget" || url === "/log")
    return res
      .writeHead(200, { "Content-Type": "text/html;charset=UTF-8" })
      .end(url === "/log" ? log : url === "/jobs" ? jobs : widget);
  if (url !== "/") return res.writeHead(404).end();
  res
    .writeHead(200, { "Content-Type": "text/html;charset=UTF-8" })
    .end(
      `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Applyst · MCP 模拟投递</title><style>body{margin:0}p{text-align:center;font:16px system-ui;margin:15vh auto}iframe{border:0;width:100%;height:100dvh;vertical-align:top}</style><p>正在打开本地工作台…</p><iframe hidden title="Applyst" sandbox="allow-scripts"></iframe><script src="/host.js"></script>`,
    );
});
server.listen(Number(origin.split(":")[1]), "127.0.0.1", () => console.log("http://" + origin + "/"));

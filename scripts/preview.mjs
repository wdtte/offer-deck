import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const assets = {
  "/": ["../ui/index.html", "text/html; charset=utf-8"],
  "/assistant.css": ["../ui/assistant.css", "text/css"],
  "/inbox.js": ["../ui/inbox.js", "text/javascript"],
  "/icon.png": ["../ui/icon.png", "image/png"],
  "/agent.png": ["../ui/agent.png", "image/png"],
  "/agent.gif": ["../ui/agent.gif", "image/gif"],
  "/Geist.woff2": ["../ui/Geist.woff2", "font/woff2"],
  "/preview.js": ["./preview-data.js", "text/javascript"],
};
const server = createServer(async (req, res) => {
  const path = req.url.split("?")[0];
  if (!Object.hasOwn(assets, path)) {
    res.writeHead(404).end();
    return;
  }
  const [file, mime] = assets[path];
  try {
    let data = await readFile(new URL(file, import.meta.url));
    if (path === "/")
      data = data
        .toString()
        .replace("<script", '<script src="preview.js"></script><script')
        .replace("<title>", "<title>模拟预览 · ");
    res
      .writeHead(200, {
        "Content-Type": mime,
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'self'; connect-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
      })
      .end(data);
  } catch {
    res.writeHead(500).end();
  }
});
server.listen(Number(process.env.PORT || 4173), "127.0.0.1", () =>
  console.log("http://127.0.0.1:" + server.address().port + "/"),
);

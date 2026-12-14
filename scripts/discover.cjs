const {readFile} = require("node:fs/promises");
const {homedir} = require("node:os");
const {join} = require("node:path");

async function main(action) {
  if (!["start", "status", "stop"].includes(action))
    throw Error("Usage: node scripts/discover.cjs start|status|stop");
  const token = await readFile(join(homedir(), "Library/Application Support/local.jobdesk.app/token"), "utf8");
  const response = await fetch("http://127.0.0.1:17639/discovery", {
    method: "POST",
    redirect: "error",
    headers: {"Content-Type":"application/json", "X-Token":token.trim()},
    body: JSON.stringify(action === "status" ? {} : {enabled:action === "start"}),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Error("Discovery HTTP " + response.status + ". Check app version and pairing.");
  const active = await response.json();
  if (typeof active !== "boolean") throw Error("Unexpected discovery response");
  console.log(JSON.stringify({active}));
}

main(process.argv[2]).catch(error => {
  console.error(JSON.stringify({error:error.message === "fetch failed" ? "Start Offer Deck first" : error.message}));
  process.exitCode = 1;
});

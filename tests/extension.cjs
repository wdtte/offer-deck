const vm = require("node:vm"),
  fs = require("node:fs"),
  assert = require("node:assert/strict");
const source = fs.readFileSync("extension/worker.js", "utf8");
const job = {
  url: "https://www.zhipin.com/job_detail/j.html",
  title: "工程师",
  boss: "abc",
  body: "你好",
};
async function simulate(boss, prior, image) {
  let clicks = 0,
    sends = 0;
  const messages = [];
  const photos=[]
  const upload={accept:"image/jpeg",dispatchEvent(){
    assert.equal(this.files.length,1)
    assert.equal(this.files[0].type,"image/jpeg")
    photos.push({naturalWidth:1440,closest:()=>null})
  }}
  const root = {
    dataset: { bossId: boss },
    isConnected: true,
    querySelectorAll: q=>q.includes("file")?[upload]:messages,
    querySelector: () => ({
      click() {
        sends++;
        messages.push({ innerText: job.body,querySelectorAll:()=>photos, querySelector: () => null });
      },
    }),
  };
  const button = {
    innerText: prior ? "继续沟通" : "立即沟通",
    dataset: { bossId: boss },
    getClientRects: () => [1],
    click() {
      clicks++;
    },
  };
  const input = {
    getClientRects: () => [1],
    closest: () => root,
    focus() {},
    isContentEditable: true,
  };
  const document = {
    querySelector: () => ({ textContent: job.title }),
    querySelectorAll: (q) => (q.includes("#chat-input") ? [input] : [button]),
    execCommand: (_, __, body) => (input.innerText = body),
  };
  const deliver = vm.runInNewContext(
    "(" + source.slice(source.indexOf("async function deliver(")) + ")",
    {DataTransfer:class {files=[];items={add:f=>this.files.push(f)}},Event,File,atob, document, location: { href: job.url }, setTimeout: (f) => f() },
  );
  const result=await deliver({...job,image})
  if(image)assert.equal(photos.length,1)
  return [result.state, clicks, sends];
}
(async () => {
  assert.deepEqual(await simulate("bad"), ["review", 0, 0]);
  assert.deepEqual(await simulate("abc", true), ["skipped", 0, 0]);
  assert.deepEqual(await simulate("abc"), ["sent", 1, 1]);
  assert.deepEqual(await simulate("abc",false,"YWJj"),["sent",1,1]);
  console.log("extension checks passed");
})();

const collect=fs.readFileSync("extension/collect.js","utf8")
const parser=vm.runInNewContext(collect.slice(collect.indexOf("const key ="),collect.indexOf("setInterval"))+collect.slice(collect.indexOf("function detail("),collect.indexOf("chrome.runtime.onMessage"))+";detail",{document:{}})
const detailDoc=label=>({querySelectorAll:()=>[],querySelector:q=>q.includes("h1")?{textContent:"开发"}:q.includes("btn-startchat")?{textContent:label,dataset:{bossId:"abc"}}:q.includes("job-sec-text")?{textContent:"完整 JD",querySelectorAll:()=>[]}:null})
assert.equal(parser(detailDoc("继续沟通"),job.url).contacted,true)
assert.equal(parser(detailDoc("立即沟通"),job.url).contacted,false)
assert.equal(parser(detailDoc("未知"),job.url).contacted,undefined)
assert.equal(parser(detailDoc("未知"),job.url).description,"完整 JD")

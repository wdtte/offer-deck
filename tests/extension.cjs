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
{
  const root = {clientHeight:600,scrollHeight:1800,scrollTo({top}) {this.top=top}};
  const pane = {parentElement:root,clientHeight:400,scrollHeight:1200,overflowY:"auto",
    scrollTo({top}) {this.top=top}};
  const card = {parentElement:pane,getClientRects:()=>[{}]};
  const advance = vm.runInNewContext(collect.slice(collect.indexOf("function advanceRecommendations"),
    collect.indexOf("function scanPage"))+";advanceRecommendations",
    {document:{scrollingElement:root},getComputedStyle:node=>node});
  advance([card,{getClientRects:()=>[]}]);
  assert.equal(pane.top,800);
  assert.equal(root.top,undefined);
  pane.scrollHeight+=600;
  advance([card]);
  assert.equal(pane.top,1400);
  pane.overflowY="visible";
  advance([card]);
  assert.equal(root.top,1200);
  advance([]);
}
{
  const fields = vm.runInNewContext(collect.slice(collect.indexOf("function recruiterFields"),collect.indexOf("function scanPage"))+";recruiterFields");
  const result = fields({querySelector:q=>q.startsWith(".boss-name,")?{textContent:"林女士·技术总监"}:q.includes(".boss-active-time")?{textContent:"今日活跃"}:null});
  assert.equal(result.recruiterName,"林女士");
  assert.equal(result.recruiterRole,"技术总监");
  assert.equal(result.recruiterActivity,"今日活跃");
  const merge = vm.runInNewContext(collect.slice(collect.indexOf("function mergeDetailRecruiter"),collect.indexOf("chrome.runtime.onMessage"))+";mergeDetailRecruiter");
  const row = merge({key:"a",boss:"b"},[
    {key:"c",boss:"b",recruiterActivity:"在线"},
    {key:"a",boss:"d",recruiterActivity:"在线"},
    {key:"a",boss:"b",recruiterActivity:"3日内活跃"}
  ]);
  assert.equal(row.recruiterActivity,"3日内活跃");
  assert.equal(fields({querySelector:()=>({textContent:"不在线"})}).recruiterActivity,undefined);
}
const parser=vm.runInNewContext(collect.slice(collect.indexOf("const key ="),collect.indexOf("function scanPage"))+collect.slice(collect.indexOf("function detail("),collect.indexOf("chrome.runtime.onMessage"))+";detail",{document:{}})
const updates = [];
const syncContacts = vm.runInNewContext(collect.slice(collect.indexOf("const observed"), collect.indexOf("let pendingPage"))+";syncContacts",
  {chrome:{runtime:{sendMessage:m=>updates.push(JSON.parse(JSON.stringify(m.jobs)))}}});
for (const contacted of [undefined,false,false,true,false,true])
  syncContacts([{key:"j",title:"ignored",contacted}]);
assert.deepEqual(updates,[[{key:"j",contacted:false}],[{key:"j",contacted:true}]]);
const events = [];
const syncChat = vm.runInNewContext(collect.slice(collect.indexOf("const observedChats"),collect.indexOf("function visibleContacts"))+";syncChat",
  {location:{href:""},key:()=>undefined,chrome:{runtime:{sendMessage:m=>events.push(m.jobs[0])}}});
const message = {matches:()=>false,querySelector:()=>null};
const conversation = {dataset:{bossId:"abc"},querySelectorAll:q=>q.includes("job_detail")?[]:[message]};
syncChat(conversation);
assert.equal(events.length,0);
conversation.dataset.jobId="j";
syncChat(conversation);
message.matches=q=>q.includes("item-myself") || q.includes("failed");
syncChat(conversation);
assert.equal(events.length,1);
message.matches=q=>q.includes("item-myself") || q.includes("data-message-type");
syncChat(conversation);
syncChat(conversation);
assert.deepEqual(events.map(x=>x.activity),["contact","resume"]);
const detailDoc=label=>({querySelectorAll:()=>[],querySelector:q=>q.includes("h1")?{textContent:"开发"}:q.includes("btn-startchat")?{textContent:label,dataset:{bossId:"abc"}}:q.includes("job-sec-text")?{textContent:"完整 JD",querySelectorAll:()=>[]}:null})
assert.equal(parser(detailDoc("继续沟通"),job.url).contacted,true)
assert.equal(parser(detailDoc("立即沟通"),job.url).contacted,false)
assert.equal(parser(detailDoc("未知"),job.url).contacted,undefined)
assert.equal(parser(detailDoc("未知"),job.url).description,"完整 JD")
const skillDoc = detailDoc("未知")
skillDoc.querySelectorAll=q=>q.includes("job-keyword-list")?["C++"," SQL Server ","C++"].map(textContent=>({textContent})):[]
assert.deepEqual(Array.from(parser(skillDoc,job.url).tags),["C++","SQL Server"])
const page = detailDoc("已沟通")
page.querySelectorAll = () => ["学历不限","3-5年"].map(textContent => ({textContent}))
const query = page.querySelector
page.querySelector = q => q.includes(".job-salary") ? {textContent:"20-30K · 14薪"} : query(q)
const parsed = parser(page,job.url)
assert.equal(parsed.salary,"20-30K·14薪")
assert.equal(parsed.experience,"3-5年")
assert.equal(parsed.contacted,true)
const hook = fs.readFileSync("extension/hook.js","utf8")
{
  let selected = -1, keys = ["general"];
  const clicks = [], batches = [];
  const scan = vm.runInNewContext(collect.slice(collect.indexOf("let feed ="),collect.indexOf("function intentTabs")) +
    collect.slice(collect.indexOf("function scanIntent"),collect.indexOf("function scanPage")) + ";scanIntent", {
    cardSelector:"cards", cardKey:c=>c.id, pendingPage:[],
    document:{querySelectorAll:()=>keys.map(id=>({id,getClientRects:()=>[1]}))},
    intentTabs:()=>["Go","全栈","Java"].map((label,i)=>({label,selected:selected===i,
      el:{click(){clicks.push(label);selected=i}}})),
    advanceRecommendations(){}, scanPage:(_,ids)=>batches.push([...ids])
  });
  for (const label of ["Go","全栈","Java","Go"]) {
    assert.equal(scan(),null);
    assert.equal(scan(),null);
    keys=[label];
    assert.ok(scan().scanned);
  }
  assert.deepEqual(clicks,["Go","全栈","Java","Go"]);
  assert.deepEqual(batches,clicks.map(label=>[label]));
}
let captured
vm.runInNewContext(hook.slice(0,hook.indexOf("const send =")) +
  "capture(payload)", {window:{postMessage:m=>captured=m.jobs[0]},location:{},
  payload:{zpData:{jobDetail:{brandComInfo:{brandLogo:"//img.bosszhipin.com/acme.png"},jobInfo:{encryptId:"j",jobName:"开发",experience:103,
    skills:["Golang","Redis"],experienceDesc:"5年以上",salary:"30-40K",jobDescription:"岗位说明"},bossInfo:{hasChat:true,activeTimeDesc:"今日活跃"}}}}})
assert.equal(captured.recruiterActivity,"今日活跃")
assert.equal(captured.description,"岗位说明")
assert.deepEqual(Array.from(captured.tags),["Golang","Redis"])
assert.equal(captured.logo,"//img.bosszhipin.com/acme.png")
assert.equal(captured.salary,"30-40K")
assert.equal(captured.experience,"5年以上")
assert.equal(captured.contacted,true)

async function checkDiagnostics() {
  let waits=0, company="A", responseCode=200;
  let tab, headers, created = 0, removed = 0, mismatch = false;
  const chrome = {
    windows:{create:async()=>{created++; return {id:7,tabs:[{id:10}]}}},
    tabs:{
      update:async(id,{url})=>{tab={id,url,status:"complete",windowId:7};headers({tabId:id,type:"main_frame",statusCode:responseCode})},
      get:async()=>tab,
      remove:async()=>{removed++},
      sendMessage:async(id,m)=>m.once ? {scanned:true,jobs:[{key:"fresh",title:"C++"}]} :
        m.scan ? {scanned:true} : {key:mismatch?"wrong":"j",title:"title",description:"JD",company,location:"B",experience:"C",salary:"D"}
    },
    webRequest:{onHeadersReceived:{addListener:fn=>headers=fn}}
  };
  const workspace = vm.runInNewContext(source.slice(source.indexOf("const listUrl ="),source.indexOf("async function halt("))+
    ";({rendered,release,listUrl,lookupUrl,sameSearch})",{chrome,URL,sleep:async()=>{waits++}});
  assert.equal(workspace.lookupUrl({query:""}),workspace.listUrl);
  const query="C++ &city=123";
  const url=workspace.lookupUrl({query,city:"上海市"});
  assert.equal(new URL(url).searchParams.get("query"),query);
  assert.equal(new URL(url).searchParams.get("city"),"101020100");
  assert.equal(workspace.sameSearch(workspace.listUrl,url),false);
  assert.equal(workspace.sameSearch(url,workspace.listUrl),false);
  assert.equal(workspace.sameSearch(url.replace("101020100","101010100"),url),false);
  assert.equal((await workspace.rendered("lookup",url)).jobs[0].key,"fresh");
  await workspace.release("lookup");
  assert.equal(removed,1);
  created=removed=0;
  await workspace.rendered("list",workspace.listUrl);
  tab.url=url;
  assert.equal((await workspace.rendered("list",workspace.listUrl)).diagnostic.reason,"redirect");
  await workspace.release("list");
  assert.equal(removed,0);
  created=0;
  const read=()=>workspace.rendered("detail",job.url);
  assert.equal((await read()).diagnostic.reason,"read");
  assert.equal((await read()).key,"j");
  company="";
  waits=0;
  assert.equal((await workspace.rendered("detail",job.url)).key,"j");
  assert.equal(waits,1);
  waits=0;
  await read();
  assert.equal(waits,1);
  assert.equal(created,1);
  for (responseCode of [404,410]) {
    assert.equal((await read()).unavailable,true);
  }
  responseCode=200;
  assert.equal((await read()).key,"j");
  mismatch=true;
  assert.equal((await read()).blocked,true);
  await workspace.release("detail");
  assert.equal(removed,1);
  assert.equal((await workspace.rendered("list",workspace.listUrl)).scanned,true);
  tab.windowId=8;
  await workspace.release("list");
  assert.equal(removed,1);
  const storage = {detailLog:Array(100).fill({})};
  const log = vm.runInNewContext(source.slice(source.indexOf("async function logDetail"),source.indexOf("const listUrl ="))+";logDetail", {
    store:{get:async()=>storage,set:async data=>Object.assign(storage,data)}
  });
  for (const status of [403,429]) {
    await workspace.rendered("list",workspace.listUrl);
    headers({tabId:10,type:"main_frame",statusCode:status});
    const result=await workspace.rendered("list",workspace.listUrl);
    assert.equal(result.blocked,true);
    assert.equal(result.diagnostic.http,status);
    await workspace.release("list");
    assert.equal(removed,1);
    await log(Date.now(),true,result.diagnostic,null,"");
    assert.equal(storage.detailLog[0].result,status===429?"请求限流":"拒绝访问");
  }
  await log(Date.now(),false,{reason:"read"},{company:"private",url:job.url},"回执失败");
  assert.equal(storage.detailLog.length,100);
  assert.ok(storage.detailLog[0].missing.includes("JD"));
  assert.ok(!JSON.stringify(storage).includes("private"));
  assert.ok(!JSON.stringify(storage).includes(job.url));
}
checkDiagnostics().catch(error=>{console.error(error);process.exitCode=1});

async function checkPairing() {
  const saved = {};
  const requests = [];
  let valid = false;
  let ticket;
  const pair = vm.runInNewContext(source.slice(0,source.indexOf("async function flush()")) + ";autoPair", {
    chrome: {
      runtime: {getManifest: () => ({version: "0.3.0"}), getURL: file => file},
      storage: {local: {set: async values => Object.assign(saved, values)}},
    },
    AbortSignal, sync: async () => {}, listenDetails: () => {},
    fetch: async (url, options) => {
      if (url === "pair.json") return {ok: !!ticket, json: async () => ({ticket})};
      assert.equal(options.redirect, "error");
      assert.equal(options.headers["X-Applyst-Version"], "0.3.0");
      const op = url.split("/").pop();
      requests.push(op);
      assert.equal(options.headers["X-Token"], op === "pair" ? ticket : "mock-token");
      return {ok: true, json: async () => op === "pair" ? {token: "mock-token"} : valid};
    },
  });
  await pair();
  assert.deepEqual(requests, []);
  ticket = "one-use";
  await pair();
  assert.equal(saved.token, undefined);
  assert.ok(!saved.status.includes(ticket));
  valid = true;
  await pair();
  assert.deepEqual(requests, ["pair","ping","pair","ping"]);
  assert.equal(saved.token, "mock-token");
}
checkPairing().catch(error => { console.error(error); process.exitCode=1; });

const vm = require("node:vm"),
  fs = require("node:fs"),
  assert = require("node:assert/strict");
const source = fs.readFileSync("extension/worker.js", "utf8");
async function verifyPopup() {
  const fields = {};
  const $ = selector => fields[selector] ??= {replaceChildren() {}};
  const calls = [];
  let copied, changed;
  const state = {token: "test"};
  const job = {title:"后端开发", company:"测试公司", description:"负责服务端开发"};
  const detail = {...job, key:"a_b-123", boss:"private"};
  const tab = {id:1, url:"https://www.zhipin.com/job_detail/a_b-123.html?from=test"};
  const context = {
    document: {querySelector: $},
    navigator: {clipboard: {writeText: async text => { copied = text; }}},
    chrome: {
      tabs: {query:async () => [tab], sendMessage:async () => detail},
      runtime: {getManifest: () => ({version: "mock"})},
      storage: {local: {get: async () => state}, onChanged: {addListener(fn) { changed = fn; }}},
    },
    AbortSignal, URL, setTimeout, clearTimeout, setInterval, clearInterval,
    async fetch(url, options) {
      assert.equal(options.headers["X-Token"], "test");
      calls.push([url.split("/").pop(), JSON.parse(options.body)]);
      return {ok:true, json:async () => url.endsWith("_prompt") ? {prompt:"预设",requiresJob:true} : {text:"您好"}};
    },
  };
  await vm.runInNewContext(fs.readFileSync("extension/popup.js", "utf8"), context);
  assert.deepEqual(calls, [["greeting_prompt", {}]]);
  assert.equal($("#prompt").value, "预设");
  $("#prompt").value = " ";
  $("#prompt").oninput();
  assert.equal($("#generate").disabled, true);
  $("#reset").onclick();
  assert.equal($("#prompt").value, "预设");
  $("#prompt").value = "简短";
  $("#prompt").oninput();
  await changed();
  const pending = $("#generate").onclick();
  assert.equal($("#generate").disabled, true);
  await $("#generate").onclick();
  await pending;
  assert.deepEqual(calls.slice(1), [["greeting", {prompt:"简短",job}]]);
  assert.equal($("#draft").hidden, false);
  await $("#copy").onclick();
  assert.equal(copied, "您好");
  context.navigator.clipboard = null;
  let selected = false;
  $("#result").select = () => { selected = true; };
  await $("#copy").onclick();
  assert.ok(selected);
  detail.description = "";
  await $("#generate").onclick();
  assert.match($("#notice").textContent, /完整岗位/);
  detail.description = job.description;
  const original = tab.url;
  tab.url = "https://www.zhipin.com/web/geek/job";
  await $("#generate").onclick();
  assert.match($("#notice").textContent, /详情页/);
  tab.url = original;
  tab.id++;
  await $("#generate").onclick();
  assert.match($("#notice").textContent, /变化/);
  assert.equal(calls.length, 2);
  tab.id--;
  context.fetch = async () => { throw new DOMException("timeout", "TimeoutError"); };
  await $("#generate").onclick();
  assert.match($("#notice").textContent, /超时/);
  assert.equal($("#generate").disabled, false);
  context.fetch = async () => ({ok:false, json:async () => ({error:"请检查模型"})});
  await $("#generate").onclick();
  assert.equal($("#notice").textContent, "请检查模型");
  assert.equal($("#generate").disabled, false);
  assert.equal($("#result").value, "您好");
}
verifyPopup().catch(error => { console.error(error); process.exitCode = 1; });

async function verifyReloadSignal() {
  for (const signal of ["reload", true, false]) {
    const events = [];
    const context = {
        chrome:{storage:{session:{get:async()=>({})}}},
        inWorkspace:fn=>fn(), listening:false, reloading:false, connectionDelay:5000, scheduledContactCheck:async()=>{},scheduledRecommendations:async()=>{},
        store:{get:async () => ({token:"mock"})},
        release:async () => {}, setTimeout:()=>{},
        api:async function(op) {
          if (op !== "detail_wait") return null;
          events.push(op);
          context.reloading = true;
          return signal;
        },
        checkReload:async () => events.push("check"),
        poll:() => events.push("poll"),
    };
    const listen = vm.runInNewContext(
      source.slice(source.indexOf("async function listenDetails()"), source.indexOf("initialReload.then(")) + ";listenDetails",
      context,
    );
    await listen();
    assert.deepEqual(events, signal === "reload" ? ["poll","detail_wait","check"] : ["poll","detail_wait"]);
  }
}
const job = {
  url: "https://www.zhipin.com/job_detail/j.html",
  title: "工程师",
  boss: "abc",
  body: "你好",
};
async function simulate(boss, prior, image, mode) {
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
      if(mode==="receipt" || mode==="changedOnly") {
        button.innerText="继续沟通";
        if(mode==="receipt") messages.push({
          closest:()=>root, dataset:{}, matches:()=>false,getClientRects:()=>[1],
          querySelector:q=>q.includes("message-status")?{innerText:"已发送"}:q.startsWith(".text,")?{innerText:"你好"}:null
        });
      }
      if(mode==="default" || mode==="old") messages.push({dataset:{timestamp:String(mode==="old"?1:Date.now())},innerText:"平台招呼",querySelector:()=>null});
    },
  };
  if(mode==="quota") button.innerText="今日沟通次数已达上限";
  if(mode==="other") button.innerText="暂不可沟通";
  let checks = 0;
  if (mode === "parent" || mode === "delayed") button.dataset = {};
  if (mode === "parent") button.closest = q => q.includes("boss-id") ? {dataset:{encryptBossId:boss}} : null;
  if (mode === "card") button.closest = q => q.includes("job-card") ? {} : null;
  if (mode === "header") button.innerText = "立即\u200b 沟通";
  if (mode?.startsWith("dest")) {
    button.dataset = {};
    button.matches = selector => selector.includes("[redirect-url]");
    button.getAttribute = () => "/chat?id=" + (mode==="destConflict"?"other":"abc") +
      "&jobId=" + (mode==="destWrongJob"?"k":"j");
  }
  const input = {
    getClientRects: () => [1],
    closest: () => root,
    focus() {},
    isContentEditable: true,
  };
  const document = {
    querySelector: q => q.includes("h1") ? { textContent: job.title } : null,
    querySelectorAll(q) {
      if (q.includes("item-myself")) return messages;
      if (q.includes("#chat-input")) return [input];
      if (q.includes(".btn-startchat")) {
        if (mode === "header" && !q.includes(".job-detail-header")) return [];
        if (mode === "missing") return [];
        if (mode === "duplicate") return [button, {...button}];
        if (mode === "wrapped") return [
          {...button, matches: q => q === ".btn-startchat-wrap", click: () => assert.fail("wrapper clicked")},
          button
        ];
        if (mode === "delayed" && ++checks === 3) button.dataset.bossId = boss;
        return [button];
      }
      if (q.includes(".job-boss-info") && mode === "conflict")
        return [{dataset:{bossId:"other"}, getClientRects:()=>[1]}];
      return q.includes("alert") && mode === "quota" ? [button] : [];
    },
    execCommand: (_, __, body) => (input.innerText = body),
  };
  const deliver = vm.runInNewContext(
    "(" + source.slice(source.indexOf("async function deliver(")) + ")",
    {URL,DataTransfer:class {files=[];items={add:f=>this.files.push(f)}},Event,File,atob, document, location: { href: job.url }, setTimeout: (f) => f() },
  );
  const result=await deliver({...job,image,platformDefault:["default","old","unknown","receipt","changedOnly"].includes(mode),expires:mode==="expired"?1:undefined})
  if(mode==="quota") assert.equal(result.quota,true)
  if(mode==="default") assert.equal(result.text,"ok")
  if(image)assert.equal(photos.length,1)
  if (result.precheckFailed) {
    assert.equal(result.state,"review");
    assert.deepEqual([result.conversation,result.text,result.attachment],["none","none","none"]);
    assert.ok(result.detail);
  }
  return [result.precheckFailed ? "precheck" : result.state, clicks, sends];
}
(async () => {
  await verifyReloadSignal();
  assert.deepEqual(await simulate("bad"), ["precheck", 0, 0]);
  assert.deepEqual(await simulate(undefined), ["precheck", 0, 0]);
  for (const mode of ["parent","delayed","header","wrapped","dest"])
    assert.deepEqual(await simulate("abc", false, null, mode), ["sent", 1, 1]);
  for (const mode of ["missing","other","duplicate","conflict","card","destConflict","destWrongJob"])
    assert.deepEqual(await simulate("abc", false, null, mode), ["precheck", 0, 0]);
  assert.deepEqual(await simulate("abc", true), ["skipped", 0, 0]);
  assert.deepEqual(await simulate("abc"), ["sent", 1, 1]);
  assert.deepEqual(await simulate("abc",false,"YWJj"),["sent",1,1]);
  assert.deepEqual(await simulate("abc",false,null,"default"),["sent",1,0]);
  assert.deepEqual(await simulate("abc",false,null,"receipt"),["sent",1,0]);
  assert.deepEqual(await simulate("abc",false,null,"changedOnly"),["review",1,0]);
  assert.deepEqual(await simulate("abc",false,null,"old"),["review",1,0]);
  assert.deepEqual(await simulate("abc",false,null,"unknown"),["review",1,0]);
  assert.deepEqual(await simulate("abc",false,null,"expired"),["review",0,0]);
  assert.deepEqual(await simulate("abc",false,null,"quota"),["review",0,0]);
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
  const resolved=merge({key:"demo",title:"QA",company:"C",recruiterName:"C"},[
    {key:"demo",title:"QA",company:"D",description:"wrong"},
    {key:"demo",title:"QA",company:"C",recruiterName:"R",description:"correct"}
  ]);
  assert.equal(resolved.recruiterName,"R");
  assert.equal(resolved.description,"correct");
  const row = merge({key:"a",boss:"b"},[
    {key:"c",boss:"b",recruiterActivity:"在线"},
    {key:"a",boss:"d",recruiterActivity:"在线"},
    {key:"a",boss:"b",recruiterActivity:"3日内活跃"}
  ]);
  assert.equal(row.recruiterActivity,"3日内活跃");
  assert.equal(merge({key:"a",boss:"b",recruiterName:"李女士"},[
    {key:"other",contacted:true},{key:"a",boss:"other",contacted:true},
    {key:"a",recruiterName:"王女士",contacted:true}
  ]).contacted,undefined);
  assert.equal(merge({key:"a"},[{key:"a",contacted:false}]).contacted,false);
  assert.equal(merge({key:"a",contacted:false},[
    {key:"a",contacted:true},{key:"a",contacted:false}
  ]).contacted,true);
  assert.equal(fields({querySelector:()=>({textContent:"不在线"})}).recruiterActivity,undefined);
}
const parser=vm.runInNewContext(collect.slice(collect.indexOf("const key ="),collect.indexOf("function scanPage"))+collect.slice(collect.indexOf("function detail("),collect.indexOf("chrome.runtime.onMessage"))+";detail",{document:{}})
const updates = [];
const syncContacts = vm.runInNewContext(collect.slice(collect.indexOf("const observed"), collect.indexOf("let pendingPage"))+";syncContacts",
  {chrome:{runtime:{sendMessage:m=>updates.push(JSON.parse(JSON.stringify(m.jobs)))}}});
for (const contacted of [undefined,false,false,true,false,true])
  syncContacts([{key:"j",title:"ignored",contacted}]);
assert.deepEqual(updates,[[{key:"j",contacted:false}],[{key:"j",contacted:true}]]);
{
  const cache = vm.runInNewContext(collect.slice(0,collect.indexOf("let pendingPage"))+
    ";({found,record,syncContacts})",{chrome:{runtime:{sendMessage(){}}}});
  cache.syncContacts([{key:"a",contacted:true},{key:"b",contacted:false}]);
  cache.record([{key:"a",title:"A",contacted:false},{key:"b",title:"B"},{key:"c",title:"C"}],false);
  assert.equal(cache.found.get("a").contacted,true);
  assert.equal(cache.found.get("b").contacted,false);
  assert.equal(cache.found.get("c").contacted,undefined);
}
syncContacts([{key:"j",contacted:true,exchanged:true}]);
syncContacts([{key:"j",exchanged:true}]);
assert.deepEqual(updates.slice(2),[[{key:"j",contacted:true,exchanged:true}]]);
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
const detailDoc=label=>({querySelectorAll:q=>q.includes(".btn-startchat")?[{textContent:label}]:[],querySelector:q=>q.includes("h1")?{textContent:"开发"}:q.includes("btn-startchat")?{textContent:label,dataset:{bossId:"abc"}}:q.includes("job-sec-text")?{textContent:"完整 JD",querySelectorAll:()=>[]}:null})
assert.equal(parser(detailDoc("继续沟通"),job.url).contacted,true)
assert.equal(parser(detailDoc("立即沟通"),job.url).contacted,false)
assert.equal(parser(detailDoc("未知"),job.url).contacted,undefined)
{
  const doc=detailDoc("其他");
  doc.nodeType=9;
  doc.querySelectorAll=q=>q.includes(".btn-startchat")?[
    {textContent:"收藏",closest:()=>null},{textContent:"继续沟通",closest:()=>({})},
    {textContent:"立即 沟通",closest:()=>null}
  ]:[];
  assert.equal(parser(doc,job.url).contacted,false);
  doc.querySelectorAll=q=>q.includes(".btn-startchat")?["收藏","立即沟通","继续 沟通"].map(textContent=>({textContent,closest:()=>null})):[];
  assert.equal(parser(doc,job.url).contacted,true);
}
assert.equal(parser(detailDoc("未知"),job.url).description,"完整 JD")
{
  const doc = { nodeType:9, querySelector:()=>null };
  const receipt = { getClientRects:()=>[1], innerText:"发送中" };
  let failed = false;
  const row = {
    getClientRects:()=>[1], matches:q=>failed && q.includes(".failed"),
    querySelector:()=>null, querySelectorAll:()=>[receipt]
  };
  const box = {
    getClientRects:()=>[1], contains:()=>false, querySelector:()=>({}),
    closest:()=>null, querySelectorAll:q=>q.includes(".item-myself") ? [row] : []
  };
  let dialogs = [box];
  const action = {getClientRects:()=>[1], closest:()=>null, innerText:"感兴趣"};
  doc.querySelectorAll=q=>q.includes(".btn-startchat") ? [action] : dialogs;
  const read = vm.runInNewContext(collect.slice(collect.indexOf("const key ="),
    collect.indexOf("function scanPage"))+";()=>detailContact(document,'j')",{document:doc});
  assert.equal(read(),undefined);
  receipt.innerText="已发送";
  assert.equal(read(),true);
  failed=true;
  assert.equal(read(),undefined);
  failed=false;
  box.closest=q=>q.includes("job-id") ? {dataset:{jobId:"other"}} : null;
  assert.equal(read(),undefined);
  box.closest=()=>null;
  dialogs=[box,{...box}];
  assert.equal(read(),undefined);
  dialogs=[];
  action.innerText="继续 沟通";
  action.textContent="立即沟通继续沟通";
  assert.equal(read(),true);
  action.getClientRects=()=>[];
  assert.equal(read(),undefined);
}
{
  const doc=detailDoc("立即沟通");
  const tag={innerText:"有交换",getClientRects:()=>[1]};
  const query=doc.querySelectorAll;
  doc.querySelectorAll=q=>q.includes(".exchange-status")?[tag]:query(q);
  assert.equal(parser(doc,job.url).exchanged,true);
  assert.equal(parser(doc,job.url).contacted,true);
  tag.innerText="交换微信";
  assert.equal(parser(doc,job.url).exchanged,undefined);
}
const skillDoc = detailDoc("未知")
skillDoc.querySelectorAll=q=>q.includes("job-keyword-list")?["C++"," SQL Server ","C++"].map(textContent=>({textContent})):[]
assert.deepEqual(Array.from(parser(skillDoc,job.url).tags),["C++","SQL Server"])
skillDoc.querySelectorAll=q=>q.includes("job-keyword-list")?[
  {textContent:"风BOSS直聘险",innerText:"风险"},{textContent:"风boss险",innerText:"风险"},
  {textContent:"JBoss",innerText:"JBoss"},{textContent:"效直聘能",innerText:"效能"}
]:[]
assert.deepEqual(Array.from(parser(skillDoc,job.url).tags),["风险","JBoss","效能"])
const page = detailDoc("已沟通")
const all = page.querySelectorAll
page.querySelectorAll = q => q.includes(".text-exper") ? ["学历不限","3-5年"].map(textContent => ({textContent})) : all(q)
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
{
  let jobs;
  const capture = vm.runInNewContext(hook.slice(0,hook.indexOf("const send ="))+";capture",
    {window:{postMessage:m=>jobs=m.jobs},location:{}});
  capture({zpData:{jobList:[
    {encryptJobId:"a",jobName:"A",relationInfo:{hasChat:false}},
    {encryptJobId:"b",jobName:"B",isFriend:false},
    {encryptJobId:"c",jobName:"C",isContacted:false,bossInfo:{isChat:1}},
    {encryptJobId:"d",jobName:"D",isContacted:false},
    {encryptJobId:"e",jobName:"E"}
  ]}});
  assert.deepEqual(Array.from(jobs,j=>j.contacted),[false,undefined,true,false,undefined]);
  capture({zpData:{jobDetail:{jobInfo:{encryptId:"a",jobName:"A"}},relationInfo:{isContacted:true}}});
  assert.equal(jobs[0].contacted,true);
  capture({zpData:{encryptJobId:"a",relationInfo:{exchangeStatusDesc:"有交换"}}});
  assert.equal(jobs[0].exchanged,true);
  assert.equal(jobs[0].contacted,true);
  capture({zpData:{encryptJobId:"a",hasChat:true}});
  assert.equal(jobs[0].contacted,true);
}

async function checkDiagnostics() {
  const prompt = {getClientRects:()=>[], visibility:"visible"};
  const visiblePrompt = vm.runInNewContext(
    collect.slice(collect.indexOf("function visiblePrompt"), collect.indexOf("chrome.runtime.onMessage.addListener"))+";visiblePrompt",
    {document:{querySelectorAll:()=>[prompt]},getComputedStyle:el=>el});
  assert.equal(visiblePrompt(".login-dialog"),false);
  prompt.getClientRects = () => [1];
  prompt.visibility = "hidden";
  assert.equal(visiblePrompt(".login-dialog"),false);
  prompt.visibility = "visible";
  assert.equal(visiblePrompt(".login-dialog"),true);
  let onRemoved;
  let waits=0, company="A", responseCode=200, contact=()=>true, exchange=()=>true;
  let tab, headers, created = 0, removed = 0, mismatch = false;
  const chrome = {
    storage:{session:{data:{},async get(){return this.data},async set(value){Object.assign(this.data,value)}}},
    scripting:{executeScript:async()=>[{result:{}}]},
    windows:{onRemoved:{addListener:()=>{}},create:async({url})=>{created++;tab={id:10,windowId:7,url,status:"complete"};return {id:7,tabs:[tab]}}},
    tabs:{
      onRemoved:{addListener:fn=>onRemoved=fn},
      create:async({url,windowId})=>(tab={id:10,windowId,url,status:"complete"}),
      update:async(id,{url})=>{tab={id,url,status:"complete",windowId:7};headers({tabId:id,type:"main_frame",statusCode:responseCode})},
      get:async()=>tab,
      remove:async()=>{removed++},
      sendMessage:async(id,m)=>m.checkDetailLogin ? {checked:true} : m.once ? {scanned:true,jobs:[{key:"fresh",title:"C++"}]} :
        m.scan ? {scanned:true} : {key:mismatch?"wrong":"j",title:"title",contacted:contact(),exchanged:exchange(),description:"JD",company,location:"B",experience:"C",salary:"D"}
    },
    webRequest:{onHeadersReceived:{addListener:fn=>headers=fn}}
  };
  const workspace = vm.runInNewContext(source.slice(source.indexOf("const listUrl ="),source.indexOf("async function halt("))+
    ";({rendered,release,listUrl,lookupUrl,sameSearch})",{chrome,URL,reportEvent:()=>{},sleep:async()=>{waits++}});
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
  assert.equal(removed,0);
  created=removed=0;
  await workspace.rendered("list",workspace.listUrl);
  tab.url=url;
  assert.equal((await workspace.rendered("list",workspace.listUrl)).diagnostic.reason,"redirect");
  await workspace.release("list");
  assert.equal(removed,0);
  created=0;
  tab=undefined;
  const read=()=>workspace.rendered("detail",job.url);
  assert.equal((await read()).diagnostic.reason,"read");
  assert.equal((await read()).key,"j");
  const normal=chrome.tabs.sendMessage;
  let probes=0;
  const login={blocked:true,diagnostic:{reason:"login",signal:"dialog"}};
  chrome.tabs.sendMessage=async(id,m)=>m.renderedDetail && ++probes===1 ? login : normal(id,m);
  assert.equal((await read()).key,"j");
  assert.equal(probes,2);
  chrome.tabs.sendMessage=async(id,m)=>m.renderedDetail ? login : normal(id,m);
  const persistent=await read();
  assert.equal(persistent.diagnostic.reason,"login");
  assert.equal(persistent.diagnostic.signal,"dialog");
  chrome.tabs.sendMessage=async(id,m)=>m.checkDetailLogin ? {checked:true,signal:"form"} : normal(id,m);
  assert.equal((await read()).diagnostic.signal,"form");
  chrome.tabs.sendMessage=async(id,m)=>m.renderedDetail ? {blocked:true,diagnostic:{reason:"verify"}} : normal(id,m);
  waits=0;
  assert.equal((await read()).diagnostic.reason,"verify");
  assert.equal(waits,1);
  chrome.tabs.sendMessage=normal;
  company="";
  waits=0;
  assert.equal((await workspace.rendered("detail",job.url)).key,"j");
  assert.equal(waits,1);
  waits=0;
  await read();
  assert.equal(waits,1);
  assert.equal(created,1);
  onRemoved(10);
  tab=undefined;
  assert.equal((await read()).key,"j");
  assert.equal(created,2);
  waits=0;
  exchange=()=>waits===3 ? true : undefined;
  assert.equal((await read()).exchanged,true);
  assert.equal(waits,3);
  waits=0;
  exchange=()=>undefined;
  contact=()=>waits===3 ? true : false;
  assert.equal((await read()).contacted,true);
  assert.equal(waits,4);
  waits=0;
  contact=()=>undefined;
  assert.equal((await read()).contacted,undefined);
  assert.equal(waits,4);
  contact=()=>true;
  for (responseCode of [404,410]) {
    assert.equal((await read()).unavailable,true);
  }
  responseCode=200;
  assert.equal((await read()).key,"j");
  mismatch=true;
  assert.equal((await read()).blocked,true);
  await workspace.release("detail");
  assert.equal(removed,0);
  assert.equal((await workspace.rendered("list",workspace.listUrl)).scanned,true);
  tab.windowId=8;
  await workspace.release("list");
  assert.equal(removed,0);
  const storage = {detailLog:Array(100).fill({})};
  const log = vm.runInNewContext(source.slice(source.indexOf("async function logDetail"),source.indexOf("const listUrl ="))+";logDetail", {
    store:{get:async()=>storage,set:async data=>Object.assign(storage,data)}
  });
  for (const status of [403,429]) {
    onRemoved(10);
    tab=undefined;
    await workspace.rendered("list",workspace.listUrl);
    headers({tabId:10,type:"main_frame",statusCode:status});
    const result=await workspace.rendered("list",workspace.listUrl);
    assert.equal(result.blocked,true);
    assert.equal(result.diagnostic.http,status);
    await workspace.release("list");
    assert.equal(removed,0);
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

{
  const batch=[];
  const preview={dataset:{sender:"boss"},innerText:"方便发一份简历吗？",matches:()=>false,querySelector:()=>null};
  const row={dataset:{jobId:"demo",bossId:"abc"},querySelector:()=>preview,querySelectorAll:()=>[]};
  syncChat(row,true,batch);
  syncChat(row,true,batch);
  assert.equal(batch.length,1);
  assert.equal(batch[0].chat.intent,"invite");
  assert.ok(!JSON.stringify(batch).includes("简历"));
  preview.innerText="很抱歉，岗位不太合适";
  syncChat(row,true,batch);
  assert.equal(batch[1].chat.intent,"decline");
  preview.innerText="如果不合适可以再聊";
  syncChat(row,true,batch);
  assert.equal(batch[2].chat.intent,"unknown");
  preview.dataset.sender="";
  syncChat(row,true,batch);
  assert.equal(batch.length,3);
}

{
  const bubble=(sender,text)=>({dataset:{sender},matches:()=>false,
    querySelector:q=>q.startsWith(".text,")?{innerText:text}:null});
  const nodes=[bubble("me","您好"),bubble("boss","方便面试吗")];
  const panel={dataset:{bossId:"b",jobId:"j2"},querySelectorAll:q=>q.includes("job_detail")?[]:nodes};
  syncChat(panel);
  assert.deepEqual(Array.from(events.at(-1).chat.messages,m=>m.text),["您好","方便面试吗"]);
  const n=events.length;
  nodes[0].dataset.jobId="wrong";
  nodes.push(bubble("boss","其他岗位"));
  syncChat(panel);
  assert.equal(events.length,n);
}

{
  const {test}=require("node:test");
  test("one managed window survives restarts and preserves drafts, moved and closed tabs",async()=>{
    let saved={}, opened=0, draft=false, id=0;
    const tabs=new Map();
    const create=async({windowId,url,active})=>{
      const tab={id:++id,windowId,url,active};
      tabs.set(id,tab);
      return tab;
    };
    const chrome={
      storage:{session:{get:async()=>structuredClone(saved),set:async value=>{saved={...saved,...value}}}},
      tabs:{get:async id=>tabs.get(id),create,update:async(id,props)=>Object.assign(tabs.get(id),props)},
      windows:{onRemoved:{addListener:()=>{}},create:async({url})=>({tabs:[await create({windowId:++opened,url})]})},
      scripting:{executeScript:async()=>[{result:{draft}}]}
    };
    const code=source.slice(source.indexOf("let setupTail"),source.indexOf("const slots ="))+
      source.slice(source.indexOf("let workspaceTail"),source.indexOf("async function collectMessages("));
    const start=()=>vm.runInNewContext(code+";({workspaceTab,inWorkspace})",{chrome,URL,reportEvent:()=>{},deniedTabs:new Set(),responseStatus:new Map()});
    const job="https://www.zhipin.com/job_detail/a.html",chat="https://www.zhipin.com/web/geek/chat";
    const first=start();
    const [delivery,messages]=await Promise.all([first.workspaceTab(job),first.workspaceTab(chat,"chat")]);
    assert.equal(opened,1);
    assert.notEqual(delivery.id,messages.id);
    assert.equal(messages.active,false);
    const {workspaceTab,inWorkspace}=start();
    const order=[];
    await Promise.all([inWorkspace(async()=>{order.push("start");await workspaceTab(job);order.push("end")}),
      inWorkspace(async()=>{await workspaceTab(chat,"chat");order.push("chat")})]);
    assert.deepEqual(order,["start","end","chat"]);
    assert.equal(tabs.size,2);
    draft=true;
    await assert.rejects(workspaceTab(job),/草稿/);
    draft=false;
    delivery.windowId=20;
    await workspaceTab(job);
    assert.equal(opened,1);
    assert.equal(delivery.windowId,20);
    assert.equal(tabs.size,3);
    tabs.clear();
    assert.equal(await workspaceTab(chat,"chat",false,true),null);
    assert.equal(opened,1);
    await workspaceTab(chat,"chat");
    assert.equal(opened,2);
  });
}

{
  const {targetRows,chatIdentity}=vm.runInNewContext(collect.slice(collect.indexOf('function chatEvidence'),collect.indexOf('function syncChat('))+';({targetRows,chatIdentity})',{key:()=>undefined,location:{href:""}});
  const row=(bossId,jobId)=>({dataset:{bossId,jobId},querySelectorAll:()=>[],contains:()=>false});
  const t={boss:"b",key:"j"},onlyBoss=row("b"),exact=row("b","j");
  assert.equal(targetRows([onlyBoss,row("x")],t)[0],onlyBoss);
  assert.equal(chatIdentity(onlyBoss),undefined);
  assert.equal(targetRows([row("b","other")],t).length,0);
  assert.equal(targetRows([onlyBoss,row("b")],t).length,2);
  assert.equal(targetRows([onlyBoss,exact],t)[0],exact);
}

{
  const {targetRows}=vm.runInNewContext(collect.slice(collect.indexOf("function chatEvidence"),collect.indexOf("function syncChat("))+";({targetRows})",{location:{href:""},key:()=>undefined});
  const t={key:"a",boss:"b",name:"李女士",company:"模拟公司",unique:true};
  const row={dataset:{},matches:()=>true,contains:()=>false,querySelectorAll:()=>[],
    querySelector:()=>({querySelector:()=>({innerText:"李女士"}),querySelectorAll:()=>[{innerText:"模拟公司"},{innerText:"HR"}]})};
  assert.equal(targetRows([row],t).length,1);
  assert.equal(targetRows([row],{...t,unique:false}).length,0);
  assert.equal(targetRows([row],{...t,company:"其他"}).length,0);
  assert.equal(targetRows([row,{...row}],t).length,2);
  assert.equal(targetRows([{...row,dataset:{jobId:"wrong"}}],t).length,0);
}

require("node:test").test("batch chat waits between opens, saves incrementally and stops at a restriction", async()=>{
  const targets=["one","two","three"].map(key=>({key,boss:"b"+key}));
  let now=0, tabs=0, opened=[], saved=[], end, probes=0;
  const session={get:async()=>({}),set:async()=>{}};
  const url="https://www.zhipin.com/web/geek/chat";
  const chrome={storage:{session},tabs:{
    get:async()=>({url,status:"complete"}),
    sendMessage:async(id,m)=>{
      assert.equal(id,42);
      if(m.reset)return {jobs:[],safeUnread:true};
      if(m.target){
        if(m.target.key==="two" && ++probes===2) return {blocked:true};
        if(m.target.key==="two") return {jobs:[]};
        return {jobs:[{...m.target,chat:{messages:[{text:"模拟"}]}}]};
      }
      opened.push(now);
      return {jobs:[],rows:3,selected:targets[m.done.length].key};
    }
  }};
  const run=vm.runInNewContext(source.slice(source.indexOf("const CHAT_INTERVAL_MS"),source.indexOf("async function listenDetails()"))+";collectMessages",{deniedTabs:new Set(),
    chrome,Date:{now:()=>now},sleep:async ms=>{now+=ms},workspaceTab:async()=>{tabs++;return {id:42}},
    api:async(_,data)=>{if(data.partial) saved.push(...data.jobs.map(j=>j.key));else end=data}
  });
  await run("test",targets);
  assert.equal(tabs,1);
  assert.equal(opened.length,2);
  assert.equal(opened[1]-opened[0],500);
  assert.deepEqual(saved,["one"]);
  assert.equal(end.blocked,true);
});

require("node:test").test("chat traverses delayed virtual pages with only 40 mounted rows",async()=>{
  const targets=Array.from({length:203},(_,i)=>({key:"k"+i,boss:"b"+i}));
  let t=0, batch=0, idle=0, end, saved=0;
  const url="https://www.zhipin.com/web/geek/chat";
  const chrome={storage:{session:{get:async()=>({}),set:async()=>{}}},tabs:{
    get:async()=>({url,status:"complete"}),
    sendMessage:async(id,m)=>{
      if(m.reset)return {jobs:[],safeUnread:true};
      if(m.target)return {jobs:[{...m.target,chat:{messages:[{text:"模拟"}]}}]};
      const page=targets.slice(batch*40,batch*40+40);
      const hit=page.find(row=>!m.done.includes(row.key));
      if(hit)return {jobs:[],selected:hit.key};
      if(++idle===19 && batch<5){batch++;idle=0}
      return {jobs:[],rows:40,height:2000,position:1600,bottom:true,tail:batch};
    }
  }};
  const run=vm.runInNewContext(source.slice(source.indexOf("const CHAT_INTERVAL_MS"),source.indexOf("async function listenDetails()"))+";collectMessages",{deniedTabs:new Set(),
    chrome,Date:{now:()=>t},sleep:async ms=>{t+=ms;if(t>300000)throw Error("loop")},workspaceTab:async()=>({id:42}),
    api:async(_,data)=>{if(data.partial)saved+=data.jobs.length;else end=data}
  });
  let interruptions=0;
  await run("test",targets,false,async()=>{
    if(saved<40 || interruptions) return;
    interruptions++;
    t+=12000;
    return true;
  });
  assert.equal(interruptions,1);
  assert.equal(end.attempted,203);
  assert.equal(saved,203);
  assert.ok(idle>=12);
  assert.ok(!end.blocked);
});

{
  const read=vm.runInNewContext(collect.slice(collect.indexOf("const observedChats"),collect.indexOf("function currentConversation"))+";({openedFriend,syncChat})",
    {document:{querySelectorAll:()=>[root]},location:{href:""},key:()=>undefined});
  const target={key:"demo",boss:"b",name:"测试",company:"合成公司",unique:true,title:"工程师"};
  const row={dataset:{},matches:q=>q===".user-list-content li",contains:()=>false,querySelectorAll:()=>[],
    querySelector:q=>q.includes(".friend-content.selected")?{}:q.includes(".name-box")?{
      querySelector:()=>({innerText:"测试"}),querySelectorAll:()=>[{innerText:"合成公司"}]}:null};
  const message=(mine,text)=>({dataset:{},closest:()=>({}),matches:q=>q.includes(mine?"item-myself":"item-friend"),
    querySelector:q=>q.includes("p .text-content") && text ? {innerText:text}:null});
  const root={dataset:{},getClientRects:()=>[1],querySelectorAll:q=>q.includes("job_detail")?[]:
    [message(true,"您好"),message(false,"方便面试吗"),message(false,null)],
    querySelector:q=>q.includes(".item-myself")?{}:q.includes(".position-name")?{innerText:"工程师"}:
      q.includes(".name-content")?{innerText:"测试"}:null};
  const jobs=[];
  assert.equal(read.openedFriend([row],{...target,title:"不符"}),undefined);
  assert.equal(read.openedFriend([row],target),root);
  read.syncChat(root,false,jobs,true,target);
  assert.deepEqual(Array.from(jobs[0].chat.messages,m=>m.sender),["me","boss"]);
  assert.equal(jobs[0].chat.intent,"invite");
}

{
  const same=vm.runInNewContext(collect.slice(collect.indexOf("function samePreview"),collect.indexOf("let chatIndex"))+";samePreview",{TextEncoder});
  const saved={hash:"a430d84680aabd0b",side:"boss",read:false};
  const row=(text,unread=false)=>({querySelector:q=>q===".last-msg-text"?{innerText:text}:q.includes("unread")&&unread?{}:null});
  assert.ok(same(row("hello"),saved));
  assert.ok(!same(row("hello"),undefined));
  assert.ok(!same(row("hello",true),saved));
  assert.ok(!same(row("new reply"),saved));
  assert.ok(!same(row("hello"),{...saved,side:"me"}));
}

{
  const {hasUnread,bubbleText}=vm.runInNewContext(
    collect.slice(collect.indexOf("function bubbleText"),collect.indexOf("function syncChat("))+
    collect.slice(collect.indexOf("function hasUnread"),collect.indexOf("let chatIndex"))+
    ";({hasUnread,bubbleText})");
  assert.ok(hasUnread({matches:()=>false,querySelector:q=>q.includes(".red-dot")?{}:null}));
  assert.ok(hasUnread({matches:()=>true}));
  assert.equal(hasUnread({querySelectorAll:()=>[{closest:()=>({})}]}),false);
  let label="";
  const icon={alt:"😊",querySelector:()=>null,replaceWith:s=>label=s};
  const copy={querySelectorAll:q=>q==="br"?[]:[icon],get textContent(){return "早"+label+"！"}};
  const result=bubbleText({innerText:"早！",querySelector:()=>null,cloneNode:()=>copy});
  assert.equal(result.text,"早😊！");
  assert.equal(result.legacy,"早！");
}

{
  const parse=vm.runInNewContext(collect.slice(collect.indexOf("function chatTime"),collect.indexOf("function chatEvidence"))+
    collect.slice(collect.indexOf("function listTime"),collect.indexOf("function listedThread"))+";listTime");
  const now=new Date(2026,0,2,12,15);
  const read=innerText=>parse({querySelector:q=>q.includes(".time-box")?{innerText}:null},now);
  assert.equal(read("09:31").at,+new Date(2026,0,2,9,31));
  assert.equal(read("昨天 22:10").at,+new Date(2026,0,1,22,10));
  assert.equal(read("12月31日").at,+new Date(2025,11,31));
  assert.equal(read("昨天").dateOnly,true);
  assert.equal(read("02-30"),undefined);
  assert.equal(read("未读"),undefined);
}

require("node:test").test("unbound history commits before verified child detail and ignores conflicts",async()=>{
  for(const company of ["C","Other"]) {
    let listener, saved, position, now=0, closed=[], clicks=0, reads=0;
    const thread={ref:"r",company:"C",name:"N",title:"QA",chat:{last:"me",messages:[{sender:"me",text:"hi"}]}};
    const tab={id:42,windowId:1,status:"complete",url:"https://www.zhipin.com/web/geek/chat"};
    const child={...tab,id:43,openerTabId:42,url:"https://www.zhipin.com/job_detail/demo.html?tracking=1"};
    const chrome={storage:{session:{get:async()=>({}),set:async()=>{}}},tabs:{
      onCreated:{addListener:fn=>listener=fn,removeListener:fn=>{assert.equal(fn,listener);listener=null}},
      get:async id=>id===42?tab:child,remove:async id=>closed.push(id),
      sendMessage:async(id,m)=>{
        if(m.reset)return {jobs:[],safeUnread:true,allThreads:true};
        if(m.openPosition){assert.ok(saved);clicks++;listener(child);return {jobs:[],clicked:true}}
        if(m.renderedDetail)return {key:"demo",title:"QA",company,recruiterName:"N",description:"JD"};
        if(m.thread) {
          reads++;
          return {jobs:[],thread:reads===1?{...thread,title:undefined}:{...thread,chat:undefined}};
        }
        return m.done.length?{jobs:[],bottom:true,rows:1}:{jobs:[],selected:"list:r",thread:{...thread,title:undefined}};
      }
    }};
    const run=vm.runInNewContext(source.slice(source.indexOf("const CHAT_INTERVAL_MS"),source.indexOf("async function listenDetails()"))+";collectMessages",{deniedTabs:new Set(),
      chrome,Date:{now:()=>now},sleep:async ms=>{now+=ms},workspaceTab:async()=>tab,
      reportEvent:()=>{},api:async(_,data)=>{if(data.thread){saved=data.thread;return {needsPosition:true}}if(data.position)position=data.position}
    });
    await run("scan",[],true);
    assert.equal(clicks,1);
    assert.equal(listener,null);
    assert.equal(position?.detail.description,company==="C"?"JD":undefined);
    assert.equal(saved.jobKey,undefined);
    assert.equal(saved.detail,undefined);
    assert.equal(saved.chat.messages[0].text,"hi");
    assert.deepEqual(closed,company==="C"?[43]:[]);
  }
});

require("node:test")("contact list deduplicates pages and stops on stale or unrelated results",async()=>{
  async function scan(labels,dates={},summary="",automatic=false) {
    const tab={id:1,windowId:2,status:"complete"};
    let page=0,label;
    const submitted=[],usage=[],failures=[];
    const node=innerText=>({innerText,getClientRects:()=>[1]});
    const chrome={windows:{get:async()=>({id:2})},storage:{session:{get:async()=>({managedTabs:{}}),set:async()=>{}}},tabs:{
      create:async opts=>Object.assign(tab,opts),get:async()=>tab,
      update:async (_,opts)=>{page++;Object.assign(tab,opts)},
      remove:async()=>{tab.closed=true}
    },scripting:{executeScript:async({func,args})=>[{result:func(...args)}]}};
    const document={title:"",body:{innerText:summary},querySelector:()=>null,querySelectorAll:q=>{
      if(q.startsWith(".active")) return [node(labels[page])];
      if(!q.startsWith("a[")) return [];
      return (page?(dates.c?["c","d"]:["b","c"]):["a","b"]).map(id=>({...node(""),href:"https://www.zhipin.com/job_detail/"+id+".html",
        closest:s=>s.startsWith("aside")?null:{...node(dates[id]||"岗位"),querySelector:q=>q.includes(".job-name")?node("Dev"):null}}));
    }};
    const run=vm.runInNewContext(source.slice(source.indexOf("function contactListPage"),source.indexOf("chrome.runtime.onMessage.addListener"))+";checkContacts",{
      reportEvent:()=>{},deniedTabs:new Set(),workspaceTab:async url=>{if(tab.url)page++;return Object.assign(tab,{url})},
      chrome,document,location:{get href(){return tab.url}},sleep:async()=>{},
      api:async(op,jobs)=>op==="extension_event"?failures.push(jobs):op==="greeting_usage" ? !!usage.push(jobs.used) : op==="ping" || submitted.push(...jobs),
      store:{get:async()=>({token:"mock"}),set:async s=>{label=s.contactProgress.label}}
    });
    await run(automatic);
    return {submitted:JSON.parse(JSON.stringify(submitted)),label,closed:tab.closed,usage,failures};
  }
  const broken=await scan(["沟通过(3)","收藏"]);
  assert.equal(broken.failures[0].code,"structure");
  assert.equal(broken.failures[0].page,2);
  assert.equal(broken.failures[0].seen,2);
  const result=await scan(["沟通过(3)","沟通过(3)"]);
  assert.ok(result.submitted.every(j=>j.contactCard.title==="Dev"));
  assert.deepEqual(result.submitted.map(({key,contacted})=>({key,contacted})),["a","b","c"].map(key=>({key,contacted:true})));
  assert.equal(result.closed,undefined);
  assert.deepEqual(result.usage,[]);
  const interrupted=await scan(["沟通过(951)","收藏"],{a:"今天主动沟通",b:"昨天沟通过"});
  assert.equal(interrupted.failures[0].page,2);
  assert.deepEqual(interrupted.usage,[1]);
  assert.deepEqual((await scan(["沟通过(951)","收藏"],{b:"昨天沟通过"})).usage,[]);
  assert.deepEqual((await scan(["沟通过(951)","收藏"],{a:"昨天沟通过",b:"昨天沟通过"})).usage,[0]);
  const dated={a:"今天 10:13 沟通过",b:"今天主动沟通",c:"对方今天发起沟通",d:"昨天沟通过"};
  assert.deepEqual((await scan(["沟通过(4)","沟通过(4)"],dated,"",true)).usage,[2]);
  assert.deepEqual((await scan(["沟通过(4)","沟通过(4)"],{...dated,c:"今天收到回复"})).usage,[]);
  assert.deepEqual((await scan(["沟通过(345)"],{},"今日已打招呼 32 次",true)).usage,[32]);
  assert.match((await scan(Array(3).fill("已沟通(4)"))).label,/分页重复/);
  assert.equal((await scan(["推荐(3)"])).submitted.length,0);
});

require("node:test")("live rows publish changed previews and unread state only once",()=>{
  const changes=vm.runInNewContext(collect.slice(collect.indexOf("function changedRows"),collect.indexOf("function listenForMessages"))+";changedRows",{listedThread:r=>r});
  const cache=new Map();
  const row={ref:"a",name:"N",preview:"old",unread:false};
  assert.equal(changes([row],cache).length,1);
  assert.equal(changes([row],cache).length,0);
  assert.equal(changes([{...row,preview:"new",unread:true}],cache)[0].chatRow.preview,"new");
});

require("node:test")("nested title wrapper does not change the conversation reference",()=>{
  const parse=vm.runInNewContext(collect.slice(collect.indexOf("const chatRows="),collect.indexOf("function readListed"))+";listedThread",
    {chatEvidence:()=>({}),listTime:()=>null,hasUnread:()=>false});
  const span=innerText=>({innerText,querySelector:()=>null});
  const box={querySelector:q=>q.includes("name-text")?span("N"):null,querySelectorAll:()=>[span("C"),span("HR")]};
  const wrapper={querySelector:()=>span("N"),querySelectorAll:()=>[span("NCHR"),span("C"),span("HR")]};
  const row={dataset:{},matches:()=>true,querySelector:q=>q===".name-box"?box:q.includes(".title-box")?wrapper:null};
  assert.equal(parse(row).ref,JSON.stringify(["N","C","HR",""]));
});

require("node:test")("contact budget persists across wakeups, backs off when idle and respects a pause",async()=>{
  let now=1000000, visits=0;
  const data={managedTabs:{delivery:{id:7}}};
  const session={get:async()=>data,set:async v=>Object.assign(data,v)};
  const restart=()=>vm.runInNewContext(source.slice(source.indexOf("async function scheduledContactCheck"),source.indexOf("let connectionDelay"))+";scheduledContactCheck",{
    chrome:{storage:{session}},Date:{now:()=>now},checkingContacts:false,busy:false,reloading:false,
    checkContacts:async automatic=>{assert.equal(automatic,true);visits++;data.managedTabs.contacts={id:8}}
  });
  await restart()(false);
  assert.equal(visits,0);
  await restart()(true);
  now+=89999;
  await restart()(true);
  assert.equal(visits,1);
  now+=1;
  await restart()(true);
  assert.equal(visits,2);
  now+=899999;
  await restart()(false);
  assert.equal(visits,2);
  now+=1;
  await restart()(false);
  assert.equal(visits,3);
  data.contactPaused=true;
  now+=1000000;
  await restart()(true);
  assert.equal(visits,3);
});

require("node:test")("workspace close restores once after reconnect without replaying a delivery",async()=>{
  const state={},tabs=new Map(),timers=[];
  let now=5000,online=false,closed,windows=0;
  const session={
    get:async()=>structuredClone(state),
    set:async patch=>Object.assign(state,structuredClone(patch)),
    remove:async key=>{delete state[key]}
  };
  const chrome={storage:{session},windows:{
    onRemoved:{addListener:fn=>closed=fn},
    create:async opts=>{
      assert.equal(opts.focused,false);
      const tab={id:++windows,windowId:windows,url:opts.url};
      tabs.set(tab.id,tab);
      return {tabs:[tab]};
    }
  },tabs:{get:async id=>tabs.get(id)}};
  const start=()=>vm.runInNewContext(source.slice(source.indexOf("let setupTail"),source.indexOf("const slots ="))+
    ";({workspaceTab,restoreClosedWorkspace,drain:()=>setupTail})",{
    chrome,URL,reportEvent:()=>{},Date:{now:()=>now},setTimeout:fn=>timers.push(fn),reloading:false,
    store:{get:async()=>({token:"mock"})},api:async op=>{assert.equal(op,"ping");return online},
    listUrl:"https://www.zhipin.com/web/geek/job"
  });
  const first=start();
  const original=await first.workspaceTab("https://www.zhipin.com/job_detail/a.html");
  closed(999);
  await first.drain();
  assert.equal(timers.length,0);
  tabs.clear();
  closed(original.windowId);
  await first.drain();
  assert.equal(timers.length,1);
  assert.equal(windows,1);
  now+=3000;
  await timers[0]();
  assert.equal(windows,1);
  online=true;
  const worker=start();
  await Promise.all([worker.restoreClosedWorkspace(),worker.restoreClosedWorkspace()]);
  assert.equal(windows,2);
  assert.equal(tabs.get(2).url,"https://www.zhipin.com/web/geek/job");
  assert.equal(state.workspaceRecovery,undefined);
  tabs.clear();
  closed(2);
  await worker.drain();
  now+=3000;
  await worker.workspaceTab("https://www.zhipin.com/web/geek/chat","chat");
  await worker.restoreClosedWorkspace();
  assert.equal(windows,3);
  assert.equal(tabs.get(3).url,"https://www.zhipin.com/web/geek/chat");
});

require("node:test")("three-hour recommendations survive restart and never stack or catch up",async()=>{
  let now=1000, paused=false, starts=0;
  const data={};
  const restart=()=>vm.runInNewContext(source.slice(source.indexOf("async function scheduledRecommendations"),source.indexOf("let connectionDelay"))+";scheduledRecommendations",{
    store:{get:async()=>data,set:async v=>Object.assign(data,v)},Date:{now:()=>now},
    chrome:{storage:{session:{get:async()=>({contactPaused:paused})}}},reportEvent:()=>{},
    api:async(op,p)=>{assert.equal(op,"discovery");assert.equal(p.enabled,true);starts++;return true},
    busy:false,reloading:false,checkingContacts:false
  });
  await restart()(false,false);
  now+=3*3600000-1;
  await restart()(false,false);
  assert.equal(starts,1);
  now++;
  await restart()(true,false);
  await restart()(false,false);
  assert.equal(starts,1);
  now+=10*3600000;
  paused=true;
  await restart()(false,false);
  paused=false;
  await restart()(false,true);
  assert.equal(starts,1);
  await restart()(false,false);
  await restart()(false,false);
  assert.equal(starts,2);
});

require("node:test")("scan persists a virtualized DOM list before reading panels and reports a short list",async()=>{
  for(const expected of [203,204]) {
    let listener, now=0, top=0, result, listed, opened=0, downAfterEnd=0;
    const saved=new Set();
    const pane={clientHeight:100,scrollHeight:2030,dataset:{},getAttribute:k=>k==="aria-rowcount"?String(expected):null,
      querySelector:()=>null,querySelectorAll:()=>[],get scrollTop(){return top},set scrollTop(y){if(listed && y>top) downAfterEnd++;top=Math.min(1930,Math.max(0,y))}};
    function rows() {
      return Array.from({length:10},(_,i)=>{
        const ref=String(Math.floor(top/10)+i);
        return {dataset:{name:"name"+ref,conversationId:ref,lastMessage:"preview"},parentElement:pane,
          getClientRects:()=>[1],closest:s=>s.includes(".user-list")?pane:null,
          matches:()=>true,querySelector:()=>null,querySelectorAll:()=>[],getAttribute:()=>null,
          scrollIntoView:()=>{downAfterEnd++},click:()=>{opened++}};
      });
    }
    const document={title:"",querySelectorAll:q=>q.startsWith(".user-list-content li")?rows():[]};
    const url="https://www.zhipin.com/web/geek/chat";
    const chrome={runtime:{onMessage:{addListener:fn=>listener=fn}},storage:{session:{get:async()=>({}),set:async()=>{}}},
      tabs:{get:async()=>({url,status:"complete"}),sendMessage:async(_,m)=>{
        if(!m.reset && !m.listOnly) {
          assert.equal(saved.size,203);
          assert.equal(listed,203);
          assert.equal(m.returning,true);
        }
        let reply;
        listener(m,{},v=>reply=v);
        return reply;
      }}};
    vm.runInNewContext(collect.slice(collect.indexOf("let chatIndex;"),collect.indexOf("\nif (key(location.pathname))")),{
      chrome,document,location:{pathname:"/web/geek/chat"},getComputedStyle:()=>({overflowY:"auto"}),
      chatEvidence:()=>({}),chatTime:()=>0,hasUnread:r=>r.dataset.conversationId!=="1",chatLabel:t=>t,samePreview:()=>false
    });
    const run=vm.runInNewContext(source.slice(source.indexOf("const CHAT_INTERVAL_MS"),source.indexOf("async function listenDetails()"))+";collectMessages",{
      deniedTabs:new Set(),chrome,Date:{now:()=>now},sleep:async ms=>{now+=ms;if(now>100000)throw Error("loop")},
      workspaceTab:async()=>({id:42}),api:async(_,p)=>{
        for(const row of p.snapshots||[]) saved.add(row.chatRow.ref);
        if(p.listed) listed=p.listed;
        if(!p.partial) result=p;
      }
    });
    await run("scan",[],true);
    assert.equal(saved.size,203);
    assert.equal(opened,0);
    assert.equal(downAfterEnd,0);
    assert.equal(top,0);
    assert.equal(listed,203);
    assert.equal(result.seenRows,203);
    assert.equal(result.stop,expected===203?"end":"short");
    assert.equal(!!result.blocked,expected===204);
  }
});

require("node:test")("visible footer stops scrolling even with stale loading state, then new messages sync once",async()=>{
  let listener,scheduled,mutate,now=0,position=0,summary;
  const writes=[],updates=[];
  const footer={innerText:" 没有更多了 ",getClientRects:()=>[1],contains:()=>false,closest:()=>null,
    getBoundingClientRect:()=>({top:155-position,bottom:170-position})};
  const pane={clientHeight:100,scrollHeight:200,dataset:{},lastElementChild:footer,getAttribute:()=>null,
    getBoundingClientRect:()=>({top:0,bottom:100}),querySelectorAll:()=>[],
    querySelector:()=>position>0?footer:null,get scrollTop(){return position},
    set scrollTop(value){position=value;writes.push(value)}};
  const row={dataset:{name:"N",conversationId:"one",lastMessage:"old"},parentElement:pane,
    nextElementSibling:footer,getClientRects:()=>[1],closest:s=>s.includes(".user-list")?pane:null,
    matches:()=>true,querySelector:()=>null,querySelectorAll:()=>[],getAttribute:()=>null,
    scrollIntoView:()=>writes.push("unexpected")};
  const document={title:"",addEventListener:()=>{},querySelectorAll:q=>q.startsWith(".user-list-content li")?[row]:[]};
  const chrome={runtime:{id:"mock",onMessage:{addListener:fn=>listener=fn},sendMessage:async m=>updates.push(m.jobs)},
    storage:{session:{get:async()=>({}),set:async()=>{}}},tabs:{
      get:async()=>({url:"https://www.zhipin.com/web/geek/chat",status:"complete"}),
      sendMessage:async(id,m)=>{let value;listener(m,{},v=>value=v);return value}
    }};
  vm.runInNewContext(collect.slice(collect.indexOf("let chatIndex;"),collect.indexOf("\nif (key(location.pathname))"))+";listenForMessages()",{
    chrome,document,location:{pathname:"/web/geek/chat"},getComputedStyle:()=>({overflowY:"auto",visibility:"visible"}),
    chatEvidence:()=>({}),chatTime:()=>0,hasUnread:()=>true,currentConversation:()=>null,
    MutationObserver:class {constructor(fn){mutate=fn} observe(){}},setTimeout:fn=>scheduled=fn
  });
  scheduled();
  const run=vm.runInNewContext(source.slice(source.indexOf("const CHAT_INTERVAL_MS"),source.indexOf("async function listenDetails()"))+";collectMessages",{
    deniedTabs:new Set(),chrome,Date:{now:()=>now},sleep:async ms=>{now+=ms;if(now>40000)throw Error("loop")},
    workspaceTab:async()=>({id:42}),api:async(_,p)=>{if(!p.partial)summary=p}
  });
  await run("scan",[],true);
  assert.equal(summary.stop,"end");
  assert.equal(summary.unreadCount,1);
  assert.ok(now<3000);
  assert.deepEqual(writes,[80,0]);
  row.dataset.lastMessage="new";
  mutate();scheduled();mutate();scheduled();
  assert.deepEqual(updates.map(batch=>batch[0].chatRow.preview),["old","new"]);
  assert.deepEqual(writes,[80,0]);
});

require("node:test")("one bubble can contain multiple paragraphs and repeated text can belong to separate messages",()=>{
  const parse=vm.runInNewContext(collect.slice(collect.indexOf("const observedChats"),collect.indexOf("function currentConversation"))+";syncChat",
    {location:{pathname:"/web/geek/chat"}});
  const node=(...lines)=>({dataset:{},matches:q=>q.includes("item-friend"),closest:()=>({}),
    querySelector:()=>null,querySelectorAll:q=>q.includes(".text p")?lines.map(innerText=>({innerText})):[]});
  const batch=[];
  parse({dataset:{},querySelectorAll:()=>[node("hello","world"),node("ok"),node("ok"),node()]},false,batch,true,{});
  assert.deepEqual(Array.from(batch[0].chat.messages,m=>[m.text,m.legacy,m.occurrence]),
    [["hello\nworld","hello",undefined],["ok",undefined,undefined],["ok",undefined,2]]);
});

require("node:test")("passive sync saves an open unbound chat in batches, ignoring unread and duplicate mutations",()=>{
  let selected=true, unread=false, flush, mutate;
  const jobs=[];
  const row={matches:()=>selected,querySelector:()=>null};
  const thread={name:"A",ref:"ref",unread:false,chat:{last:"boss",messages:Array.from({length:53},(_,i)=>({sender:"boss",text:String(i)}))}};
  vm.runInNewContext(collect.slice(collect.indexOf("function listenForMessages"),collect.indexOf("function chatListEnded"))+";listenForMessages()",{
    chrome:{runtime:{id:"mock",sendMessage:async m=>jobs.push(...m.jobs)}},location:{pathname:"/web/geek/chat"},
    document:{title:"",addEventListener:()=>{}},MutationObserver:class {constructor(fn){mutate=fn}observe(){}},
    setTimeout:fn=>flush=fn,visiblePrompt:()=>false,mountedRows:()=>[row],changedRows:()=>[],recentRows:new Map(),
    currentConversation:()=>null,selectedFriend:()=>selected,hasUnread:()=>unread,listedThread:()=>thread,readListed:()=>thread
  });
  flush();mutate();flush();
  const [firstBatch,nextBatch]=jobs.map(v=>v.chatThread.chat.messages);
  assert.equal(firstBatch.length,50);
  assert.deepEqual(firstBatch.at(-1),nextBatch[0]);
  assert.equal(firstBatch.length+nextBatch.length-1,53);
  unread=true;
  thread.chat.messages.push({sender:"boss",text:"new"});
  mutate();flush();
  assert.equal(jobs.length,2);
});

require("node:test")("matched chats retry an empty first screen sample on return unless newly unread",async()=>{
  for(const mode of ["retry","unread","empty","ready"]) {
    let now=0, opens=0;
    const saved=[];
    const target={key:"job",boss:"boss"};
    const row={ref:"matched",name:"A",unread:false};
    const chrome={storage:{session:{get:async()=>({}),set:async()=>{}}},tabs:{
      get:async()=>({url:"https://www.zhipin.com/web/geek/chat",status:"complete"}),
      sendMessage:async(_,m)=>{
        if(m.reset) return {jobs:[],safeUnread:true,allThreads:true,twoPass:true,backfillUp:true};
        if(m.target) {
          const ready=mode==="ready" || (mode==="retry" && opens===2);
          return {jobs:ready?[{...target,chat:{last:"boss",messages:[{sender:"boss",text:"hello"}]}}]:[]};
        }
        if(m.listOnly && opens) return {jobs:[],end:true,bottom:true,seen:1};
        if(m.done.includes(target.key) || opens>2) return {jobs:[],top:true};
        if(m.returning && mode==="unread") return {jobs:[],top:true,unread:[target.key]};
        opens++;
        return {jobs:[],seen:1,unchanged:[],snapshots:m.listOnly?[{chatRow:row}]:[],
          selected:target.key,fallback:row};
      }
    }};
    const run=vm.runInNewContext(source.slice(source.indexOf("const CHAT_INTERVAL_MS"),source.indexOf("async function listenDetails()"))+";collectMessages",{
      deniedTabs:new Set(),chrome,Date:{now:()=>now},sleep:async ms=>{now+=ms},workspaceTab:async()=>({id:42}),
      api:async(_,p)=>{for(const j of p.jobs||[]) saved.push(j.chat.messages[0].text);return p}
    });
    const result=await run("scan",[target],true);
    assert.deepEqual(saved,["ready","retry"].includes(mode)?["hello"]:[],mode);
    assert.equal(opens,["retry","empty"].includes(mode)?2:1,mode);
    assert.equal(result.unreadCount,mode==="unread"?1:0,mode);
    assert.equal(result.attempted,mode==="unread"?0:1,mode);
  }
});

require("node:test")("pending chats wait for late text and retry empty samples only on return",async()=>{
  for(const mode of ["slow","retry","unread","empty"]) {
    let now=0, opens=0, polls=0, sampled=false;
    const saved=[];
    const row={ref:"pending",name:"A",preview:"hello",unread:false};
    const chrome={storage:{session:{get:async()=>({}),set:async()=>{}}},tabs:{
      get:async()=>({url:"https://www.zhipin.com/web/geek/chat",status:"complete"}),
      sendMessage:async(_,m)=>{
        if(m.reset) return {jobs:[],safeUnread:true,allThreads:true,twoPass:true,backfillUp:true};
        if(m.thread) {
          polls++;
          const ready=mode==="slow" ? polls>=9 : mode==="retry" && opens===2;
          return {jobs:[],thread:{...row,title:"QA",chat:ready?{messages:[{sender:"me",text:"hello"}]}:undefined}};
        }
        if(m.listOnly && sampled) return {jobs:[],end:true,bottom:true,seen:1};
        if(m.done.includes("list:pending") || opens>2) return {jobs:[],top:true};
        const unread=m.returning && mode==="unread";
        if(!unread) opens++;
        sampled=true;
        return {jobs:[],seen:1,unchanged:[],snapshots:m.listOnly?[{chatRow:row}]:[],
          selected:"list:pending",thread:{...row,unread}};
      }
    }};
    const run=vm.runInNewContext(source.slice(source.indexOf("const CHAT_INTERVAL_MS"),source.indexOf("async function listenDetails()"))+";collectMessages",{
      deniedTabs:new Set(),chrome,Date:{now:()=>now},sleep:async ms=>{now+=ms},workspaceTab:async()=>({id:42}),
      api:async(_,p)=>{if(p.thread?.chat) saved.push(p.thread.chat.messages[0].text);return p}
    });
    const result=await run("scan",[{pendingRef:row.ref,missingBody:true}],true);
    assert.deepEqual(saved,["slow","retry"].includes(mode)?["hello"]:[],mode);
    assert.equal(opens,["retry","empty"].includes(mode)?2:1,mode);
    assert.equal(result.unreadCount,mode==="unread"?1:0,mode);
    assert.equal(result.attempted,mode==="unread"?0:1,mode);
  }
});

require("node:test")("manual scan commits an early read chat before a later list disconnect",async()=>{
  let now=0, reads=0, sampled=false, result;
  const saved=[];
  const row={name:"A",ref:"sample",unread:false};
  const chrome={storage:{session:{get:async()=>({}),set:async()=>{}}},tabs:{
    get:async()=>({url:"https://www.zhipin.com/web/geek/chat",status:"complete"}),
    sendMessage:async(_,m)=>{
      if(m.reset) return {jobs:[],safeUnread:true,allThreads:true,twoPass:true,backfillUp:true};
      if(m.thread) {
        reads++;
        const messages=(reads===1?["first"]:["first","second"]).map(text=>({sender:"boss",text}));
        return {jobs:[],thread:{...row,title:"QA",chat:{last:"boss",messages}}};
      }
      if(!sampled && m.sample && m.listOnly) {
        sampled=true;
        return {jobs:[],unchanged:[],snapshots:[{chatRow:row}],seen:1,selected:"list:sample",thread:row};
      }
      throw Error("page closed");
    }
  }};
  const run=vm.runInNewContext(source.slice(source.indexOf("const CHAT_INTERVAL_MS"),source.indexOf("async function listenDetails()"))+";collectMessages",{
    deniedTabs:new Set(),chrome,Date:{now:()=>now},sleep:async ms=>{now+=ms},workspaceTab:async()=>({id:42}),
    api:async(_,p)=>{
      if(p.snapshots) saved.push("list");
      if(p.thread) saved.push(...p.thread.chat.messages.map(m=>m.text));
      if(!p.partial)result=p;
    }
  });
  await run("scan",[],true);
  assert.deepEqual(saved,["list","first","second"]);
  assert.equal(result.stop,"channel");
  assert.equal(result.blocked,true);
});

require("node:test")("detail receipts isolate page failures, preserve cooldown and report failed writes",async()=>{
  const task={url:job.url,ticket:"detail-1"};
  const events=[],receipts=[],pauses=[],local={};
  let response,failSave=false;
  const worker=vm.runInNewContext(source.slice(source.indexOf("async function halt("),source.indexOf("// Serialize navigation"))+
    ";({processDetail,detailDuringChat,halt})",{scanRecommendations:async()=>false,
    Date:{now:()=>1000},reloading:false,release:async()=>{},sleep:async()=>{},
    reportEvent:action=>events.push(action),logDetail:async()=>{},
    chrome:{storage:{session:{set:async data=>pauses.push(data.contactPaused)}}},
    store:{get:async()=>local,set:async data=>Object.assign(local,data)},
    rendered:async()=>response,
    api:async(op,data)=>{
      events.push(op);
      if(op==="detail") return task;
      if(op==="jobs" && failSave) throw Error("offline");
      if(op==="discovery") throw Error("log failure");
      if(op==="detail_done") receipts.push(data);
    }
  });
  response={blocked:true,diagnostic:{reason:"timeout"}};
  await worker.detailDuringChat();
  assert.equal(receipts[0].reason,"timeout");
  assert.equal(receipts[0].result,"blocked");
  assert.equal(local.detailAfter,61000);
  await worker.detailDuringChat();
  await worker.halt("lookup",{reason:"page"});
  assert.equal(events.filter(e=>e==="detail").length,1);
  assert.equal(events.includes("discovery"),false);
  assert.deepEqual(pauses,[]);
  response={title:"模拟",key:"j",diagnostic:{reason:"read"}};
  failSave=true;
  await worker.processDetail(task);
  assert.equal(receipts[1].result,"blocked");
  assert.equal(receipts[1].reason,"sync");
  response={blocked:true,diagnostic:{reason:"http",http:429}};
  assert.equal(await worker.processDetail(task),true);
  assert.deepEqual(pauses,[true]);
  assert.ok(events.includes("discovery"));
  assert.equal(receipts[2].ticket,task.ticket);
  assert.equal(receipts[2].http,429);
});

require("node:test")("job detail distinguishes login controls from visible authentication prompts",()=>{
  const elements={};
  const document={title:"账号登录系统开发工程师 - BOSS直聘",querySelectorAll:q=>elements[q]||[]};
  const signal=vm.runInNewContext(collect.slice(collect.indexOf("function detailLoginSignal"),collect.indexOf("chrome.runtime.onMessage.addListener"))+";detailLoginSignal",{document,getComputedStyle:el=>el});
  const node={visibility:"visible",getClientRects:()=>[{}],getBoundingClientRect:()=>({width:120,height:60}),
    closest:()=>null,querySelectorAll:()=>[]};
  elements[".login-register-box"]=[node];
  elements[".login-dialog"]=[{...node,checkVisibility:()=>false}];
  assert.equal(signal(),undefined);
  elements[".login-dialog"]=[node];
  assert.equal(signal(),"dialog");
  elements[".login-dialog"]=[];
  elements[".login-register-box"]=[{...node,querySelectorAll:()=>[node]}];
  assert.equal(signal(),"form");
  document.title="登录 - BOSS直聘";
  assert.equal(signal(),"title");
});

require("node:test")("startup contacts precede chat and gate incremental sync while manual recommendations can run with queued details",async()=>{
  const sequence=[],data={},signals=[{startupContacts:"boot"},{messageTicket:"scan",targets:[],allThreads:true,deep:true},true,true,false];
  const context={listening:false,reloading:false,connectionDelay:5000,chrome:{storage:{session:{
    get:async()=>data,set:async s=>Object.assign(data,s)}}},store:{get:async()=>({token:"mock"})},
    api:async(op,p)=>{
      if(op==="discovery"){
        assert.equal(p.bootstrap,true);
        if(signals.length===4)assert.equal(p.contactsReady,"boot");
        return signals.shift();
      }
      if(op==="scan")return signals.length===2;
      if(op==="detail")return signals.length===1?{ticket:"detail"}:null;
      if(op==="detail_wait"){context.reloading=true;return false}
      throw Error(op);
    },release:async()=>{},inWorkspace:fn=>fn(),poll:async()=>{},reportEvent:()=>{},
    checkContacts:async(auto,full)=>{assert.equal(auto,false);assert.equal(full,true);sequence.push("contacts");return true},
    collectMessages:async(t,targets,full,between,deep)=>{assert.equal(full,true);assert.equal(deep,true);assert.equal(between,undefined);sequence.push("chat")},
    detailDuringChat:async()=>{},listUrl:"list",rendered:async()=>{sequence.push("scan");return {scanned:true}},
    processDetail:async()=>sequence.push("detail"),scheduledContactCheck:async()=>sequence.push("delta"),
    scheduledRecommendations:async()=>{},setTimeout:()=>{},sleep:async()=>{}
  };
  await vm.runInNewContext(source.slice(source.indexOf("async function scanRecommendations()"),source.indexOf("initialReload.then("))+";listenDetails",context)();
  assert.deepEqual(sequence,["contacts","chat","scan","detail","delta"]);
});

require("node:test")("history scroll is scoped to a verified record and stops at stable height",()=>{
  const older=vm.runInNewContext(collect.slice(collect.indexOf("function olderMessages"),collect.indexOf("function readListed"))+";olderMessages",
    {getComputedStyle:()=>({overflowY:"auto"})});
  const pane={clientHeight:40,scrollHeight:120,scrollTop:80,contains:node=>node===pane,closest:()=>pane};
  const panel={querySelector:()=>pane,contains:node=>node===pane};
  const chat={messages:[{text:"new"}]};
  older(panel,chat,undefined);
  assert.equal(pane.scrollTop,80);
  const previous=older(panel,chat,0);
  assert.equal(pane.scrollTop,0);
  pane.scrollTop=20;
  older(panel,chat,previous);
  assert.equal(pane.scrollTop,20);
  pane.scrollHeight=240;
  older(panel,chat,previous);
  assert.equal(pane.scrollTop,0);
  pane.scrollTop=40;
  older(panel,{...chat,first:"boss"},0);
  assert.equal(pane.scrollTop,40);
});

require("node:test")("contact scan retries page 15 in place and preserves the original usage snapshot",async()=>{
  async function scan(mode) {
    const tab={id:1,windowId:2,status:"complete"};
    const rows=[],usage=[],events=[];
    let page=0,reloads=0;
    const chrome={windows:{get:async()=>({})},storage:{session:{set:async()=>{}}},
      tabs:{get:async()=>tab,reload:async()=>{reloads++}},
      scripting:{executeScript:async()=>{
        if(page===15 && (!reloads || mode==="stuck"))
          return [{result:mode==="login"?{blocked:true}:{issue:"page"}}];
        const key="job"+page;
        return [{result:{total:16,history:true,end:page===16,jobs:[{key}],dates:{[key]:page<15?"today":"older"}}}];
      }}};
    const run=vm.runInNewContext(source.slice(source.indexOf("function contactListPage"),source.indexOf("chrome.runtime.onMessage.addListener"))+";checkContacts",{
      chrome,deniedTabs:new Set(),sleep:async()=>{},reportEvent:()=>{},
      workspaceTab:async url=>{page=Number(new URL(url).searchParams.get("page"));return Object.assign(tab,{url})},
      store:{get:async()=>({token:"mock"}),set:async()=>{}},
      api:async(op,p)=>{
        if(op==="ping")return true;
        if(op==="jobs")rows.push(...p.map(j=>j.key));
        if(op==="extension_event")events.push(p);
        if(op==="greeting_usage"){
          usage.push({...p});
          if(usage.length===1)throw Error("offline");
          return true;
        }
      }
    });
    const ok=await run();
    return {ok,rows,usage,reloads,events};
  }
  const recovered=await scan("slow");
  assert.equal(recovered.ok,true);
  assert.equal(recovered.reloads,1);
  assert.deepEqual(recovered.rows,Array.from({length:16},(_,i)=>"job"+(i+1)));
  assert.equal(recovered.usage.length,2);
  assert.equal(recovered.usage[0].used,14);
  assert.deepEqual(recovered.usage[0],recovered.usage[1]);
  const stuck=await scan("stuck");
  assert.equal(stuck.reloads,1);
  assert.equal(stuck.events[0].page,15);
  assert.equal(stuck.events[0].seen,14);
  assert.equal(stuck.usage.length,0);
  const login=await scan("login");
  assert.equal(login.reloads,0);
  assert.equal(login.events[0].code,"login");
});

require("node:test")("startup reads every visible contacts page, excluding sidebar jobs and lifetime usage",async()=>{
  const rows=[],events=[],tab={id:9,windowId:7,status:"complete"};
  let page=0;
  const node=innerText=>({innerText,getClientRects:()=>[1]});
  const card={...node("HR\nCompany\nQA"),querySelector:q=>
    q===".job-name-text"?node("QA"):q.includes(".company-info b a")?node("Company"):
    q.includes(".info-header h3")?node("HR"):null};
  const document={title:"",body:node("累计沟通职位数量943"),querySelector:()=>null,querySelectorAll:q=>{
    if(q.startsWith(".active"))return [node("沟通过")];
    if(q.endsWith(".job-tab-count"))return [node("累计沟通职位数量943")];
    if(q.includes(".options-pages .selected"))return [{...node(String(page)),nextElementSibling:{matches:()=>page===2}}];
    if(q.endsWith(".options-pages a"))return [node("1"),node("2")];
    if(q.endsWith("li.item-boss"))return [card];
    if(q.startsWith("a["))return [
      {...node("sidebar"),href:"https://www.zhipin.com/job_detail/sidebar.html",closest:q=>q.includes(".sider-recommend")?{}:null},
      {...node("QA"),href:"https://www.zhipin.com/job_detail/job"+page+".html",closest:q=>q.endsWith("li.item-boss")?card:null}];
    return [];
  }};
  const chrome={storage:{session:{set:async()=>{}}},tabs:{get:async()=>tab},scripting:{executeScript:async({func,args})=>[{result:func(...args)}]}};
  const scan=vm.runInNewContext(source.slice(source.indexOf("function contactListPage"),source.indexOf("chrome.runtime.onMessage.addListener"))+";checkContacts",{
    document,chrome,location:{get href(){return tab.url}},store:{get:async()=>({token:"mock"}),set:async()=>{}},
    workspaceTab:async url=>{page++;return Object.assign(tab,{url})},deniedTabs:new Set(),sleep:async()=>{},reportEvent:()=>{},
    api:async(op,p)=>{if(op==="ping")return true;if(op==="jobs"){rows.push(...p);return {imported:p.length}}
      if(op==="extension_event")events.push(p);else throw Error(op)}
  });
  assert.equal(await scan(false,true),true);
  assert.deepEqual(rows.map(r=>r.key),["job1","job2"]);
  assert.equal(rows[1].contactCard.recruiterName,"HR");
  assert.equal(rows[1].contactCard.company,"Company");
  assert.equal(events[0].total,943);
  assert.equal(events[0].imported,2);
  assert.equal(events[0].verified,false);
});

require("node:test")("deep scan indexes unread before opening, retries and checkpoints 51 messages",async()=>{
  let now=0, opens=0, listed=false, polls=0;
  const batches=[], audits=[];
  const row={ref:"r",name:"A",preview:"50",unread:true};
  const chrome={storage:{session:{get:async()=>({}),set:async()=>{}}},tabs:{
    get:async()=>({url:"https://www.zhipin.com/web/geek/chat",status:"complete"}),
    sendMessage:async(_,m)=>{
      if(m.reset) return {jobs:[],safeUnread:true,allThreads:true,twoPass:true,backfillUp:true,deepCapable:true};
      if(m.listOnly) return {jobs:[],seen:1,snapshots:[{chatRow:row}],end:true,bottom:true};
      if(m.thread) {
        if(opens===1) return {jobs:[]};
        const messages=Array.from({length:51},(_,i)=>({sender:"boss",text:String(i)}));
        const early=++polls===1;
        return {jobs:[],thread:{...row,unread:false,historyHeight:500,chat:{last:"boss",
          first:early?undefined:"boss",messages:early?messages.slice(-1):messages}}};
      }
      if(m.done.includes("list:r")) return {jobs:[],top:true};
      if(!listed || !m.deep || ++opens>2) throw Error("unexpected open");
      return {jobs:[],selected:"list:r",thread:{...row,unread:false}};
    }
  }};
  const run=vm.runInNewContext(source.slice(source.indexOf("const CHAT_INTERVAL_MS"),source.indexOf("async function listenDetails()"))+";collectMessages",{
    deniedTabs:new Set(),chrome,Date:{now:()=>now},sleep:async ms=>{now+=ms},workspaceTab:async()=>({id:42}),
    api:async(_,p)=>{
      if(p.listed) listed=true;
      if(p.thread) batches.push(p.thread.chat.messages.length);
      if(p.audit) {audits.push(p.audit.complete);return {verified:p.audit.complete}}
      return p;
    }
  });
  const result=await run("scan",[],true,undefined,true);
  assert.equal(result.blocked,undefined);
  assert.deepEqual(audits,[false,true]);
  assert.deepEqual(batches,[1,50,2]);
  assert.equal(result.attempted,1);
});

require("node:test")("stalled chat list discovers another page only after re-entering the bottom",async()=>{
  let now=0, probes=0, previous=0;
  const chrome={storage:{session:{get:async()=>({}),set:async()=>{}}},tabs:{
    get:async()=>({url:"https://www.zhipin.com/web/geek/chat",status:"complete"}),
    sendMessage:async(_,m)=>{
      if(m.reset)return {jobs:[],safeUnread:true,allThreads:true,twoPass:true,backfillUp:true};
      if(m.probe){probes++;return {jobs:[]}}
      const seen=probes?80:40;
      const snapshots=previous===seen?[]:Array.from({length:40},(_,i)=>({chatRow:{ref:String(i+previous),unread:true}}));
      previous=seen;
      return {jobs:[],rows:40,seen,snapshots,position:300,height:400,viewport:100,bottom:true,end:seen===80};
    }
  }};
  const run=vm.runInNewContext(source.slice(source.indexOf("const CHAT_INTERVAL_MS"),source.indexOf("async function listenDetails()"))+";collectMessages",{
    deniedTabs:new Set(),chrome,Date:{now:()=>now},sleep:async ms=>{now+=ms;if(now>30000)throw Error("loop")},
    workspaceTab:async()=>({id:42}),api:async(_,p)=>p
  });
  const result=await run("scan",[],true);
  assert.equal(result.seenRows,80);
  assert.equal(result.probes,1);
  assert.equal(result.maxRows,40);
  assert.equal(result.stop,"end");
});

require("node:test")("missing chats trigger one visible rescan without clearing previous snapshots",async()=>{
  let now=0, active=false, resets=0;
  const saved=new Set();
  const chrome={storage:{session:{get:async()=>({}),set:async()=>{}}},tabs:{
    get:async()=>({url:"https://www.zhipin.com/web/geek/chat",windowId:5,status:"complete",active}),
    update:async(id,p)=>{active=p.active},
    sendMessage:async(_,m)=>{
      if(m.reset) {resets++;return {jobs:[],safeUnread:true,allThreads:true,twoPass:true,backfillUp:true,rescan:true}}
      if(!active)throw Error("inactive");
      const more=m.rescan && resets===2;
      const ref=more?"missing":"initial";
      return {jobs:[],seen:more?2:1,rows:1,snapshots:saved.has(ref)?[]:[{chatRow:{ref,unread:true}}],
        position:0,height:100,bottom:true,top:true,end:!!more};
    }
  }};
  const run=vm.runInNewContext(source.slice(source.indexOf("const CHAT_INTERVAL_MS"),source.indexOf("async function listenDetails()"))+";collectMessages",{
    deniedTabs:new Set(),chrome,Date:{now:()=>now},sleep:async ms=>{now+=ms;if(now>30000)throw Error("loop")},
    workspaceTab:async()=>({id:42,windowId:5}),api:async(_,p)=>{for(const r of p.snapshots||[])saved.add(r.chatRow.ref);return p}
  });
  const result=await run("scan",[{pendingRef:"missing",missingBody:true}],true);
  assert.equal(result.absent,0);
  assert.equal(result.unreadCount,2);
  assert.equal(resets,2);
  assert.equal(saved.size,2);
});

require("node:test")("stalled list still reads visible chats and recovers an exact missing company reference",async()=>{
  let now=0,cleared=false;
  const saved=[];
  const ref=JSON.stringify(["A","模拟公司","HR","avatar"]);
  const chrome={storage:{session:{get:async()=>({}),set:async()=>{}}},tabs:{
    get:async()=>({url:"https://www.zhipin.com/web/geek/chat",status:"complete"}),
    sendMessage:async(_,m)=>{
      if(m.reset)return {jobs:[],safeUnread:true,allThreads:true,twoPass:true,backfillUp:true,lookupCapable:true};
      if(m.listOnly)return {jobs:[],seen:1,snapshots:[{chatRow:{ref:"a"}}],position:12,height:900};
      if(m.findMissing)return {jobs:[],lookup:m.findMissing==="模拟公司"};
      if(m.clearLookup){cleared=true;return {jobs:[]}}
      if(m.lookupRefs)return {jobs:[],thread:{ref,unread:false}};
      if(m.thread)return {jobs:[],thread:{...m.thread,title:"QA",chat:{first:"me",last:"me",messages:[{sender:"me",text:"hello"}]}}};
      if(m.done.includes("list:a"))return {jobs:[],top:true};
      return {jobs:[],selected:"list:a",thread:{ref:"a",unread:false}};
    }
  }};
  const run=vm.runInNewContext(source.slice(source.indexOf("const CHAT_INTERVAL_MS"),source.indexOf("async function listenDetails()"))+";collectMessages",{
    deniedTabs:new Set(),chrome,Date:{now:()=>now},sleep:async ms=>{now+=ms;if(now>60000)throw Error("loop")},
    workspaceTab:async()=>({id:42}),api:async(_,p)=>{if(p.thread)saved.push(p.thread.ref);return p}
  });
  const result=await run("scan",[{pendingRef:ref,missingBody:true}],true);
  assert.deepEqual(saved,["a",ref]);
  assert.equal(result.stop,"scroll");
  assert.equal(result.absent,0);
  assert.equal(cleared,true);
});

require("node:test")("deep chat excludes detail visits and a passport redirect pauses site work",async()=>{
  for(const redirect of [false,true]) {
    let now=0, visits=0, reads=0;
    const state={};
    const chrome={storage:{session:{get:async()=>state,set:async p=>Object.assign(state,p)}},tabs:{
      get:async()=>({url:redirect && reads?"https://www.zhipin.com/web/passport/z":"https://www.zhipin.com/web/geek/chat",status:"complete"}),
      sendMessage:async(_,m)=>{
        reads++;
        if(m.reset)return {jobs:[],safeUnread:true,allThreads:true,twoPass:true,backfillUp:true,deepCapable:true};
        return {jobs:[],end:true,top:true};
      }
    }};
    const run=vm.runInNewContext(source.slice(source.indexOf("const CHAT_INTERVAL_MS"),source.indexOf("async function listenDetails()"))+";collectMessages",{
      deniedTabs:new Set(),chrome,Date:{now:()=>now},sleep:async ms=>{now+=ms},
      workspaceTab:async()=>({id:42}),api:async(_,p)=>p
    });
    const result=await run("scan",[],true,async()=>{visits++;return false},true);
    assert.equal(visits,0);
    assert.equal(result.stop,redirect?"blocked":"end");
    assert.equal(!!state.sitePaused,redirect);
  }
});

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
        listening:false, reloading:false,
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
      source.slice(source.indexOf("async function listenDetails()"), source.indexOf("autoPair().finally")) + ";listenDetails",
      context,
    );
    await listen();
    assert.deepEqual(events, signal === "reload" ? ["detail_wait","check"] :
      signal ? ["detail_wait","poll"] : ["detail_wait"]);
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
    windows:{create:async()=>{created++; return {id:7,tabs:[{id:10}]}}},
    tabs:{
      onRemoved:{addListener:fn=>onRemoved=fn},
      update:async(id,{url})=>{tab={id,url,status:"complete",windowId:7};headers({tabId:id,type:"main_frame",statusCode:responseCode})},
      get:async()=>tab,
      remove:async()=>{removed++},
      sendMessage:async(id,m)=>m.once ? {scanned:true,jobs:[{key:"fresh",title:"C++"}]} :
        m.scan ? {scanned:true} : {key:mismatch?"wrong":"j",title:"title",contacted:contact(),exchanged:exchange(),description:"JD",company,location:"B",experience:"C",salary:"D"}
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
  test("delivery and messages serialize in a single owned tab and preserve drafts",async()=>{
    let saved={}, current, opened=0, draft=false;
    const chrome={
      storage:{session:{get:async()=>saved,set:async value=>{saved=value}}},
      tabs:{get:async()=>current,update:async(id,props)=>Object.assign(current,props)},
      windows:{create:async({url})=>({tabs:[current={id:++opened,windowId:20,url}]})},
      scripting:{executeScript:async()=>[{result:{draft}}]}
    };
    const code=source.slice(source.indexOf("let workspaceTail"),source.indexOf("async function collectMessages("));
    const {workspaceTab,inWorkspace}=vm.runInNewContext(code+";({workspaceTab,inWorkspace})",{chrome,URL});
    const job="https://www.zhipin.com/job_detail/a.html", chat="https://www.zhipin.com/web/geek/chat";
    const order=[];
    await Promise.all([inWorkspace(async()=>{
      await workspaceTab(job);
      order.push("start");
      await Promise.resolve();
      assert.equal(current.url,job);
      order.push("end");
    }),inWorkspace(async()=>{await workspaceTab(chat);order.push("chat")})]);
    assert.deepEqual(order,["start","end","chat"]);
    assert.equal(opened,1);
    draft=true;
    await assert.rejects(workspaceTab(job),/草稿/);
    assert.equal(current.url,chat);
    draft=false;
    current=null;
    await workspaceTab(chat);
    assert.equal(opened,2);
    const original=current;
    original.url="https://example.invalid/";
    await workspaceTab(job);
    assert.equal(original.url,"https://example.invalid/");
    assert.equal(opened,3);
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
  const run=vm.runInNewContext(source.slice(source.indexOf("const CHAT_INTERVAL_MS"),source.indexOf("async function listenDetails()"))+";collectMessages",{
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
  const targets=Array.from({length:83},(_,i)=>({key:"k"+i,boss:"b"+i}));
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
      if(++idle===9 && batch<2){batch++;idle=0}
      return {jobs:[],rows:40,height:2000,position:1600,bottom:true,tail:batch};
    }
  }};
  const run=vm.runInNewContext(source.slice(source.indexOf("const CHAT_INTERVAL_MS"),source.indexOf("async function listenDetails()"))+";collectMessages",{
    chrome,Date:{now:()=>t},sleep:async ms=>{t+=ms;if(t>120000)throw Error("loop")},workspaceTab:async()=>({id:42}),
    api:async(_,data)=>{if(data.partial)saved+=data.jobs.length;else end=data}
  });
  await run("test",targets);
  assert.equal(end.attempted,83);
  assert.equal(saved,83);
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

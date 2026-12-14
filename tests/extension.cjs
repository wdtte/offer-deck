const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict')
const source=fs.readFileSync('extension/worker.js','utf8')
const job={url:'https://www.zhipin.com/job_detail/j.html',title:'工程师',boss:'abc',body:'你好'}
async function simulate(boss,prior){
 let clicks=0,sends=0
 const messages=[]
 const root={dataset:{bossId:boss},isConnected:true,querySelectorAll:()=>messages,querySelector:()=>({click(){sends++;messages.push({innerText:job.body,querySelector:()=>null})}})}
 const button={innerText:prior?'继续沟通':'立即沟通',dataset:{bossId:boss},getClientRects:()=>[1],click(){clicks++}}
 const input={getClientRects:()=>[1],closest:()=>root,focus(){},isContentEditable:true}
 const document={querySelector:()=>({textContent:job.title}),querySelectorAll:q=>q.includes('#chat-input')?[input]:[button],execCommand:(_,__,body)=>input.innerText=body}
 const deliver=vm.runInNewContext('('+source.slice(source.indexOf('async function deliver('))+')',{document,location:{href:job.url},setTimeout:f=>f()})
 return [(await deliver(job)).state,clicks,sends]
}
;(async()=>{
 assert.deepEqual(await simulate('bad'),['review',0,0])
 assert.deepEqual(await simulate('abc',true),['skipped',0,0])
 assert.deepEqual(await simulate('abc'),['sent',1,1])
 console.log('extension checks passed')
})()

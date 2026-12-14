import {Assistant} from "./assistant"
import * as React from "react"
import {createRoot} from "react-dom/client"
import {createPortal, flushSync} from "react-dom"
import {ExternalLink, ListFilter, RotateCcw} from "lucide-react"
import {Button} from "./button"
import {Preferences} from "./preferences"
import {Input} from "./input"
import {Table, TableHeader, TableHead, TableRow, TableBody, TableCell} from "./table"
import {Compass, ChevronLeft, ChevronRight, Search, RefreshCw, Inbox, Clock, FilePen, Send, Loader, Check, MessagesSquare, AlertCircle, SkipForward, Archive} from "lucide-react"

function mount(selector: string) {
  const root = createRoot(document.querySelector(selector)!)
  return (node: React.ReactNode) => flushSync(() => root.render(node))
}
mount("#assistant")(<Assistant/>)
mount("#prefs")(<Preferences/>)
const toolbar = mount(".top-actions")
function renderToolbar(active:boolean) {
  toolbar(<>
  <label className="search-box" htmlFor="search">
    <Search size={16}/><Input type="search" id="search" aria-label="搜索岗位、公司、城市或技能标签" placeholder="搜索岗位、公司、城市或技能" autoComplete="off"/>
    <kbd>⌘ K</kbd>
  </label>
  <Button id="discover" variant={active?"destructive":"outline"} aria-pressed={active}
    title={active?"停止从 BOSS 推荐列表采集岗位":"从 BOSS 推荐列表发现岗位，10 分钟后自动停止"}>
    <Compass size={16}/><span>{active?"停止发现":"发现推荐"}</span>
  </Button>
  <Button id="batch" hidden variant="outline">一键补采</Button>
  <Button id="outbox">待投递</Button>
  <Button id="refresh" size="icon" variant="outline" title="刷新" aria-label="刷新"><RefreshCw size={16}/></Button>
  </>)
}
renderToolbar(false)
Object.assign(window,{renderToolbar})
mount("#pager")(<>
  <span id="range"/>
  <select id="size" aria-label="每页条数" defaultValue="20">
    {[10,20,50,100].map(n=><option key={n} value={n}>{n} 条 / 页</option>)}
  </select>
  <Button id="prev" variant="ghost" title="上一页" aria-label="上一页"><ChevronLeft size={16}/></Button>
  <select id="pages" aria-label="跳转到指定页"/>
  <Button id="next" variant="ghost" title="下一页" aria-label="下一页"><ChevronRight size={16}/></Button>
</>)
const navigation = mount(".sidebar nav")
const table = mount(".list-card")
const selectionActions = mount("#selection-actions")
const icons = {applied:Check,replied:MessagesSquare,rejected:SkipForward,all:Inbox,new:Clock,draft:FilePen,queued:Send,sending:Loader,sent:Check,contacted:MessagesSquare,review:AlertCircle,skipped:SkipForward,ignored:Archive}
type Status = keyof typeof icons
type Job = {id:number,url:string,company:string,title:string,logo?:number,location:string,experience:string,salary:string,status:Status,authorized:boolean,date:string,unavailable?:number}
type Filters = Record<"location"|"experience"|"detail",string>
type FilterProps = {options:{city:string[],exp:string[]}, filters:Filters, change:(next:Filters)=>void}
function HeaderFilter({field,options:choices,filters,change}: FilterProps & {field:keyof Filters}) {
  const name = {location:"城市",experience:"经验",detail:"补采状态"}[field]
  const value = filters[field]
  const options = field==="detail" ? ["已补齐","待补采","不可访问"] :
    Array.from(new Set([...choices[field==="location"?"city":"exp"],value])).filter(Boolean).sort((a,b)=>a.localeCompare(b,"zh-CN"))
  const label = field==="detail" ? "岗位 / 公司" : field==="experience" ? "经验要求" : name
  return <div className="column-tools">
    <label className="column-filter" data-active={!!value} title={name+" · "+(value||"全部")}>
      <span>{value ? (field==="detail" ? label+" · "+value : value) : label}</span>
      <ListFilter size={14} aria-hidden="true"/>
      <select aria-label={name} value={value} onChange={e=>change({...filters,[field]:e.target.value})}>
        <option value="">全部{name}</option>
        {options.map(option=><option key={option}>{option}</option>)}
      </select>
    </label>
    {field==="detail" && Object.values(filters).some(Boolean) &&
      <Button variant="ghost" size="icon" title="重置筛选" aria-label="重置筛选"
        onClick={()=>change({location:"",experience:"",detail:""})}><RotateCcw size={14}/></Button>}
  </div>
}
function JobLink({job}: {job:Job}) {
  return <a className="job-link" href={job.url} title={job.title+" · 在浏览器打开原岗位"}
    onClick={event=>event.stopPropagation()}>
    <span>{job.title}</span><ExternalLink aria-hidden="true" size={14}/>
  </a>
}
const heading = createRoot(document.createDocumentFragment())
function renderJobTitle(target:HTMLElement, job:Job) {
  flushSync(()=>heading.render(createPortal(<JobLink job={job}/>,target)))
}
type InboxProps = FilterProps & {
  eligibleCount:number, markAll:()=>void, eligible:Set<number>, marked:Set<number>, ignoring:boolean, ignoreMarked:()=>void,
  markJobs:(ids:Iterable<number>,checked:boolean)=>void,
  jobs: Job[], labels: Record<Status,string>, counts: Record<Status,number>,
  folder:Status, empty:string, salary:(value:string)=>string, open:(job:Job)=>void
}
function renderInbox({jobs,labels,counts,folder,empty,salary,open,eligibleCount,markAll,eligible,marked,ignoring,ignoreMarked,markJobs,...filterProps}:InboxProps) {
  const pageIds = jobs.map(j=>j.id).filter(id=>eligible.has(id))
  const checked = pageIds.filter(id=>marked.has(id)).length
  selectionActions(marked.size ? <div className="selection-bar">
    <span aria-live="polite">已选 {marked.size} 个岗位</span>
    {marked.size < eligibleCount && <Button variant="ghost" disabled={ignoring}
      onClick={markAll}>全选可忽略的 {eligibleCount} 项</Button>}
    <Button variant="ghost" disabled={ignoring} onClick={()=>markJobs(marked,false)}>取消选择</Button>
    <Button variant="outline" disabled={ignoring} onClick={ignoreMarked}>
      <Archive size={15}/>{ignoring?"处理中…":"批量忽略"}
    </Button>
  </div> : null)
  navigation((Object.keys(labels) as Status[]).map(k=>{
    const Icon = icons[k]
    return <Button key={k} variant="ghost" title={labels[k]} aria-label={labels[k]} data-folder={k}
      className={k===folder?"active":""} aria-current={k===folder?"page":false}>
      <span className="nav-icon"><Icon size={15}/></span>
      <span className="nav-label">{labels[k]}</span><span className="nav-count">{counts[k]}</span>
    </Button>
  }))
  table(<Table aria-label="岗位列表">
    <TableHeader><TableRow>
      {(["detail","location","experience"] as const).map(field=>
        <TableHead key={field} scope="col"><div className="inbox-field">
          {field==="detail" && eligibleCount>0 && <input type="checkbox" aria-label="全选本页可忽略岗位"
            title="全选本页可忽略岗位" disabled={ignoring || !pageIds.length}
            ref={el=>{if(el) el.indeterminate=checked>0 && checked<pageIds.length}}
            checked={checked>0 && checked===pageIds.length}
            onChange={e=>markJobs(pageIds,e.target.checked)}/>}
          <HeaderFilter field={field} {...filterProps}/>
        </div></TableHead>)}
      {["薪资","状态","采集日期"].map(t=><TableHead key={t} scope="col">{t}</TableHead>)}
    </TableRow></TableHeader>
    <TableBody id="jobs">
      {jobs.map(r=><TableRow key={r.id} onClick={()=>open(r)}>
        <TableCell><div className="inbox-field">
          {eligibleCount>0 && <input type="checkbox" aria-label={"选择岗位："+r.title+" "+r.company}
            disabled={ignoring || !eligible.has(r.id)} checked={marked.has(r.id)}
            onClick={e=>e.stopPropagation()} onChange={e=>markJobs([r.id],e.target.checked)}/>}
          <div className="company-cell">
          <span key={r.logo||r.company} aria-hidden="true" className="company-avatar" data-logo={r.logo||0}>{Array.from(r.company?.trim()||"职")[0]}</span>
          <span><JobLink job={r}/>
            <Button variant="ghost" aria-label={"查看岗位："+r.title} data-id={r.id}>{r.unavailable ? "不可访问 · " : ""}{r.company || "查看详情"}</Button>
          </span>
        </div></div></TableCell>
        <TableCell>{r.location}</TableCell><TableCell>{r.experience||"待补全"}</TableCell>
        <TableCell title={salary(r.salary)}>{salary(r.salary)}</TableCell>
        <TableCell><em className={r.status}>{r.authorized && r.status==="queued"?"已授权":labels[r.status]}</em></TableCell>
        <TableCell>{new Date(r.date.replace(" ","T")+"Z").toLocaleDateString("zh-CN")}</TableCell>
      </TableRow>)}
      {!jobs.length && <TableRow><TableCell colSpan={6}><div className="empty"><Inbox size={24}/><strong>{empty}</strong></div></TableCell></TableRow>}
    </TableBody>
  </Table>)
}
Object.assign(window,{renderInbox,renderJobTitle})

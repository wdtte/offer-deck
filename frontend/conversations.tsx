import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ExternalLink, RefreshCw, MessagesSquare, Search } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { ChatMessage, reactionKey, readReactions } from "./ai-elements/message";

import { MessageScrollerProvider, MessageScroller, MessageScrollerViewport, MessageScrollerContent, MessageScrollerItem } from "@/components/ui/message-scroller";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "sonner";
import { cn } from "./cn";
import { call } from "./desktop";
import { localMinute } from "./recruiter";

type Thread = { avatarId?:number; avatar?:string; id:number; title:string; company:string; recruiter:string; role?:string; progress:string; incomingUnread?:boolean; replyState?:string; preview:string; at:number };
type Entry = { id:number; sender:"me"|"boss"; text:string; at:number };
type History = { id:number; messages:Entry[]; more:boolean };

function ConversationBubble({job,entry,recruiter}:{job:number;entry:Entry;recruiter:string}) {
  const scope="boss-history-"+job;
  const [reaction,setReaction]=useState(()=>readReactions(scope)[entry.id]);
  const user=entry.sender==="me";
  function toggle(emoji:string) {
    const next=readReactions(scope);
    if(next[entry.id]===emoji) delete next[entry.id];
    else next[entry.id]=emoji;
    try {
      localStorage.setItem(reactionKey(scope),JSON.stringify(next));
      setReaction(next[entry.id]);
    } catch {toast.error("无法保存表情")}
  }
  return <>
    <small className={cn("text-muted-foreground",user && "self-end")}>{user?"我":recruiter || "招聘者"}{entry.at ? " · "+localMinute(entry.at):""}</small>
    <ChatMessage plain user={user} text={entry.text} streaming={false} reaction={reaction} onReact={toggle} />
  </>;
}

const pendingAvatars=new Map<number,Promise<string>>();
function RecruiterAvatar({thread}:{thread:Thread}) {
  const ref=useRef<HTMLSpanElement>(null);
  const id=thread.avatarId;
  const [photo,setPhoto]=useState<{id:number;src:string}>();
  useEffect(()=>{
    if(!id || !ref.current) return;
    let active=true;
    const observer=new IntersectionObserver(entries=>{
      if(!entries.some(e=>e.isIntersecting)) return;
      observer.disconnect();
      let request=pendingAvatars.get(id);
      if(!request) {
        request=Promise.resolve(call("recruiter_avatar",{id})).catch(()=>"").finally(()=>pendingAvatars.delete(id));
        pendingAvatars.set(id,request);
      }
      request.then(src=>{if(active && src) setPhoto({id,src})});
    });
    observer.observe(ref.current);
    return ()=>{active=false;observer.disconnect()};
  },[id]);
  const src=thread.avatar || (photo && photo.id===id ? photo.src : undefined);
  return <Avatar ref={ref} size="lg">
    {src && <AvatarImage className="object-cover" src={src} alt="" />}
    <AvatarFallback>{(thread.recruiter || thread.company || "招").slice(0,1)}</AvatarFallback>
  </Avatar>;
}

function NoMessages({title}:{title:string}) {
  return <Empty><EmptyHeader>
    <EmptyMedia variant="icon"><MessagesSquare /></EmptyMedia>
    <EmptyTitle>{title}</EmptyTitle>
    <EmptyDescription>点击「已沟通」旁的同步按钮，从 BOSS 私信读取消息。</EmptyDescription>
  </EmptyHeader></Empty>;
}

export function Conversations({inspect}:{inspect:(id:number)=>void}) {
  const [revision,refreshHistory]=useState(0);
  const [collecting,setCollecting]=useState(false);
  const [report,setReport]=useState("");
  async function collect() {
    setCollecting(true);
    setReport("正在逐条同步，每次打开会话至少间隔 0.5 秒…");
    try {
      const result=await call("collect_messages");
      refreshHistory(n=>n+1);
      setReport("已同步 "+result.count+" 个会话"+(result.unread ? "，跳过 "+result.unread+" 个未读会话" : "")+(result.unchanged ? "，跳过 "+result.unchanged+" 个未变化的会话" : "")+(result.skipped ? "，另有 "+result.skipped+" 个未读到记录" : ""));
    } catch(e) {setReport(String(e))}
    finally {setCollecting(false)}
  }
  const [threads,setThreads]=useState<Thread[]>();
  const [selected,select]=useState<number>();
  const [query,search]=useState("");
  const [history,setHistory]=useState<History>();
  const [error,fail]=useState("");
  const [limit,setLimit]=useState(60);

  const filtered=threads?.filter(t=>[t.title,t.company,t.recruiter,t.role,String(t.id)].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const thread=filtered?.find(t=>t.id===selected) ?? filtered?.[0];
  const id=thread?.id;

  useEffect(()=>{
    let live=true, busy=false, version:number|undefined;
    async function refresh() {
      if(busy) return;
      busy=true;
      try {
        const next=await call("inbox_version");
        if(next===version && version!==undefined) return;
        const rows=await call("conversation_list");
        const data=id ? await call("conversation_history",{id,limit}) : undefined;
        if(live) {
          version=next;
          setThreads(rows);
          setHistory(data);
          fail("");
        }
      } catch(e) { if(live) fail(String(e)); }
      finally { busy=false; }
    }

    void refresh();
    const timer=setInterval(refresh,2500);
    return ()=>{live=false;clearInterval(timer)};
  },[id,limit,revision]);
  const current=history?.id===id ? history : undefined;
  const messages=current?.messages ?? [];
  return <section className="flex h-full min-h-0" aria-label="已沟通">
    <aside className={cn("flex w-full min-w-0 flex-col gap-3 border-r py-5 md:w-80 lg:w-96",selected && thread && "hidden md:flex")}>
      <div className="flex flex-wrap items-center justify-between gap-1 px-4">
        <div className="flex shrink-0 items-center gap-1">
          <h1 className="flex items-center gap-1.5 text-xl font-semibold">
            已沟通
            {threads && <Badge variant="secondary" className="tabular-nums">{threads.length}</Badge>}
          </h1>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-7"
                aria-label="同步沟通状态"
                aria-busy={collecting}
                aria-disabled={collecting}
                onClick={() => { if (!collecting) void collect(); }}
              >
                <RefreshCw className={cn("size-5", collecting && "motion-safe:animate-spin")} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">同步沟通状态</TooltipContent>
          </Tooltip>
        </div>
        <Button asChild variant="link" size="sm">
          <a href="https://www.zhipin.com/web/geek/chat?ka=header-message" onClick={e=>{
            e.preventDefault();
            call("open_messages").catch(e=>toast.error(String(e)));
          }}>打开 BOSS 消息列表<ExternalLink data-icon="inline-end" /></a>
        </Button>
      </div>
      {report && <small role="status" className="px-4 text-muted-foreground">{report}</small>}
      <div className="px-4"><InputGroup>
        <InputGroupAddon><Search /></InputGroupAddon>
        <InputGroupInput value={query} aria-label="搜索会话" placeholder="搜索招聘者、公司或岗位" onChange={e=>{search(e.target.value);select(undefined)}} />
      </InputGroup></div>
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {!filtered ? !error && <Spinner /> : !filtered.length ? query ?
        <Empty><EmptyTitle>没有匹配的会话</EmptyTitle><Button variant="outline" onClick={()=>search("")}>清空搜索</Button></Empty> :
        <NoMessages title="暂无会话" /> :
        <ScrollArea className="min-h-0 flex-1">
          <div className="flex w-full min-w-0 flex-col gap-1 px-2 [contain:inline-size]">
            {filtered.map(t=><Button key={t.id} variant={t.id===id?"secondary":"ghost"} aria-pressed={t.id===id}
              className="h-auto w-full min-w-0 justify-start overflow-hidden py-3 text-left" onClick={()=>{setLimit(60);select(t.id)}}>
              <RecruiterAvatar thread={t} />
              <span className="grid h-10 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] grid-rows-2 items-center gap-x-2 overflow-hidden" title={[t.recruiter,t.company,t.role,t.title].filter(Boolean).join(" · ")}>
                <span className="truncate">{[t.recruiter || "招聘者",t.company,t.role].filter(Boolean).join(" · ")}</span>
                <small className="justify-self-center whitespace-nowrap tabular-nums text-muted-foreground">{t.at ? localMinute(t.at).slice(5) : ""}</small>
                <span className="truncate text-sm text-muted-foreground">{t.preview || "暂无聊天记录"}</span>
                {t.replyState && <Badge className="justify-self-center" title={t.incomingUnread?"收到新消息":t.replyState==="待回复"?"待我回复":"招聘方"+t.replyState} variant={t.incomingUnread?"default":"outline"}>{t.replyState}</Badge>}
              </span>
            </Button>)}
          </div>
        </ScrollArea>}
    </aside>
    <div className={cn("flex min-w-0 flex-1 flex-col",(!selected || !thread) && "hidden md:flex")}>
      {thread ? <>
        <header className="flex items-center gap-3 border-b p-4">
          <Button variant="ghost" size="icon" className="md:hidden" aria-label="返回会话列表" onClick={()=>select(undefined)}><ArrowLeft /></Button>
          <RecruiterAvatar thread={thread} />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2"><h2 className="font-semibold">{thread.recruiter || "招聘者"}</h2>{thread.progress && <Badge variant="secondary">{thread.progress}</Badge>}</div>
            <span className="truncate text-sm text-muted-foreground">{thread.id>0 ? "#"+thread.id : "待关联岗位"} · {thread.company} · {thread.title}</span>
          </div>
          {thread.id>0 && <Button variant="outline" size="sm" onClick={()=>inspect(thread.id)}>查看岗位</Button>}
        </header>
        {!current ? error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : <Spinner /> :
          !messages.length ? <NoMessages title={thread.incomingUnread?"未读会话已跳过":"暂未同步到聊天记录"} /> :
          <MessageScrollerProvider key={thread.id} autoScroll defaultScrollPosition="end">
            <MessageScroller className="min-h-0 flex-1">
              <MessageScrollerViewport>
                <MessageScrollerContent className="mx-auto w-full max-w-3xl gap-4 p-5">
                  {current.more && <Button variant="ghost" size="sm" className="self-center" onClick={()=>setLimit(n=>n+60)}>查看更早的消息</Button>}
                  {messages.map(m=>
                    <MessageScrollerItem key={m.id} messageId={String(m.id)} className="flex flex-col gap-2">
                      <ConversationBubble job={thread.id} entry={m} recruiter={thread.recruiter} />
                    </MessageScrollerItem>
                  )}
                </MessageScrollerContent>
              </MessageScrollerViewport>
            </MessageScroller>
          </MessageScrollerProvider>}
      </> : <Empty><EmptyTitle>选择一个会话查看记录</EmptyTitle></Empty>}
    </div>
  </section>;
}

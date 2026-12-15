import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider, useTheme } from "next-themes";
import { BriefcaseBusiness, CalendarDays, MessagesSquare, FileUser, MessageCircle, Plug, Sun, Moon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Notifications } from "@/components/notifications";
import { Assistant } from "./assistant";
import { Jobs } from "./jobs";
import { Conversations } from "./conversations";
import { Plans } from "./plans";
import { Connector } from "./connector";
import { JobDrawer } from "./job-drawer";
import { ResumeSettings } from "./preferences";

const tabs = [
  { value: "chat", label: "聊天", icon: MessageCircle },
  { value: "jobs", label: "全部岗位", icon: BriefcaseBusiness },
  { value: "plans", label: "投递计划", icon: CalendarDays },
  { value: "conversations", label: "已沟通", icon: MessagesSquare },
  { value: "resume", label: "简历", icon: FileUser },
  { value: "connector", label: "Connector", icon: Plug },
];

function SidebarTooltip({ children }: { children: string }) {
  return (
    <TooltipContent
      side="right"
      sideOffset={13}
      showArrow={false}
      className="rounded-lg bg-sidebar-accent/90 px-2 py-1.5 text-xs leading-4 text-sidebar-accent-foreground shadow-sm backdrop-blur-md"
    >
      {children}
    </TooltipContent>
  );
}

const editable = 'input, textarea, [contenteditable], [data-slot="code-editor"]';

function selectionScope(element: Element) {
  // A message can contain multiple paragraphs, list items and table cells.
  return (
    element.closest('[data-slot="bubble-content"], [data-slot="code-block-content"]') ??
    element.closest('.select-text, [data-slot="alert-description"], [data-slot="drawer-title"], [data-slot="drawer-description"]') ??
    element.closest(".whitespace-pre-wrap, p, td, th")
  );
}

function clearSelectionOnBackground(event: PointerEvent) {
  const target = event.target;
  if (event.button !== 0 || !(target instanceof Element) || target.closest(editable)) return;
  const selection = document.getSelection();
  if (selection && !selection.isCollapsed && !selectionScope(target)) selection.removeAllRanges();
}

// user-select controls where a drag starts, but it can still cross into another message.
function containSelection() {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || !selection.anchorNode || !selection.focusNode) return;
  const anchor = selection.anchorNode;
  const element = anchor instanceof Element ? anchor : anchor.parentElement;
  if (!element || element.closest(editable)) return;

  const scope = selectionScope(element);
  if (!scope || scope.contains(selection.focusNode)) return;

  const range = selection.getRangeAt(0);
  const forward = range.startContainer === anchor && range.startOffset === selection.anchorOffset;
  selection.extend(scope, forward ? scope.childNodes.length : 0);
}

function App() {
  useEffect(() => {
    document.addEventListener("pointerdown", clearSelectionOnBackground);
    document.addEventListener("selectionchange", containSelection);
    return () => {
      document.removeEventListener("pointerdown", clearSelectionOnBackground);
      document.removeEventListener("selectionchange", containSelection);
    };
  }, []);

  const [tab, go] = useState("chat");
  const assistant = useRef<{ openSession: (id: string) => void }>(null);
  const [discover, toggle] = useState(false);
  const [job, inspect] = useState<number | null>(null);
  const { resolvedTheme, setTheme } = useTheme();
  const dark = resolvedTheme === "dark";
  return (
    <TooltipProvider>
      <Tabs
        value={tab}
        onValueChange={go}
        orientation="vertical"
        className="h-dvh w-full gap-0 overflow-hidden"
      >
        <nav
          aria-label="工作区"
          className="workspace-nav flex h-full w-14 shrink-0 flex-col items-center justify-center-safe gap-3.5 overflow-y-auto border-r bg-sidebar py-3 md:w-20"
          onPointerDownCapture={(e) => {
            e.currentTarget.dataset.pointer = "";
          }}
          onKeyDownCapture={(e) => {
            delete e.currentTarget.dataset.pointer;
          }}
          onBlurCapture={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) delete e.currentTarget.dataset.pointer;
          }}
          data-tauri-drag-region
        >
          <TabsList aria-label="主导航" className="shrink-0 gap-3 bg-transparent p-0">
            {tabs.map(({ value, label, icon: Icon }) => (
              <Tooltip key={value}>
                <TooltipTrigger asChild>
                  <span className="flex">
                    <TabsTrigger
                      className="size-11 flex-none rounded-full border-0 p-0 text-sidebar-foreground/90! hover:bg-sidebar-accent hover:text-sidebar-accent-foreground! group-data-vertical/tabs:w-11 group-data-vertical/tabs:justify-center data-active:bg-sidebar-accent! data-active:text-sidebar-accent-foreground!"
                      aria-label={label}
                      value={value}
                    >
                      <Icon className="size-6" />
                    </TabsTrigger>
                  </span>
                </TooltipTrigger>
                <SidebarTooltip>{label}</SidebarTooltip>
              </Tooltip>
            ))}
          </TabsList>
          <Separator className="data-horizontal:w-7" />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                className="size-11 shrink-0 rounded-full text-sidebar-foreground/90 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                size="icon"
                variant="ghost"
                aria-label={dark ? "浅色模式" : "深色模式"}
                onClick={() => setTheme(dark ? "light" : "dark")}
              >
                {dark ? <Sun className="size-6" /> : <Moon className="size-6" />}
              </Button>
            </TooltipTrigger>
            <SidebarTooltip>{dark ? "浅色模式" : "深色模式"}</SidebarTooltip>
          </Tooltip>
        </nav>
        <TabsContent forceMount value="chat" className="flex min-w-0 data-[state=inactive]:hidden">
          <Assistant
            ref={assistant}
            onSessionOpen={() => go("chat")}
            open={tab === "chat"}
            inspect={inspect}
            outbox={() => go("plans")}
          />
        </TabsContent>
        <TabsContent value="jobs" forceMount className="min-w-0 data-[state=inactive]:hidden">
          <Jobs
            active={tab === "jobs"}
            inspect={inspect}
            discover={discover}
            toggle={toggle}
            onDiscoveryStart={() => go("connector")}
          />
        </TabsContent>
        <TabsContent value="plans" className="min-h-0 min-w-0 overflow-hidden">
          <Plans inspect={inspect} openSession={id => assistant.current?.openSession(id)} />
        </TabsContent>
        <TabsContent value="conversations" className="min-h-0 min-w-0 overflow-hidden">
          <Conversations inspect={inspect} />
        </TabsContent>
        <TabsContent value="resume" forceMount className="min-w-0 overflow-y-auto data-[state=inactive]:hidden">
          <ResumeSettings />
        </TabsContent>
        <TabsContent
          value="connector"
          className="min-w-0 overflow-y-auto data-[state=inactive]:hidden"
        >
          <Connector discover={discover} toggle={toggle} />
        </TabsContent>
      </Tabs>
      {job !== null && (
        <JobDrawer key={job} id={job} showApplication={tab === "plans"} close={() => inspect(null)} />
      )}
      <Notifications chat={tab === "chat"} />
    </TooltipProvider>
  );
}
// Let custom context menus run first and preserve native text editing.
document.addEventListener("contextmenu", (event) => {
  const target = event.target;
  if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea"))) return;
  event.preventDefault();
});

createRoot(document.getElementById("root")!).render(
  <ThemeProvider attribute="class" defaultTheme="dark">
    <App />
  </ThemeProvider>,
);

import { useRef, useState } from "react";
import { Ellipsis, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";
import { DropdownMenu, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ActionMenuContent } from "@/components/action-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogClose,
} from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Confirm } from "./shared";

export type Session = { id: string; title: string };
// session_save only sets the database title on creation.
export const sessionTitleKey = (id: string) => "offerDeck.sessionTitle." + id;

type Props = {
  session: Session;
  active: boolean;
  disabled: boolean;
  onSelect: () => void;
  onRename: (title: string) => void;
  onDelete: () => void;
};
export function SessionRow({ session, active, disabled, onSelect, onRename, onDelete }: Props) {
  const [action, setAction] = useState<"rename" | "delete" | null>(null);
  const [draft, edit] = useState("");
  const [error, warn] = useState("");
  const { title } = session;
  const viewport = useRef<HTMLSpanElement>(null);
  function stopScroll() {
    const text = viewport.current?.firstElementChild;
    text?.getAnimations().forEach((animation) => animation.cancel());
  }
  function scrollTitle() {
    stopScroll();
    const frame = viewport.current;
    const text = frame?.firstElementChild;
    if (!text || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const distance = text.scrollWidth - frame.clientWidth;
    if (distance <= 0) return;
    const duration = distance / 0.045 + 1800;
    const end = "translateX(-" + distance + "px)";
    text.animate([
      { transform: "translateX(0)", offset: 0 },
      { transform: "translateX(0)", offset: 650 / duration },
      { transform: end, offset: 1 - 1150 / duration },
      { transform: end, offset: 1 },
    ], { duration, iterations: Infinity });
  }
  const close = () => setAction(null);
  return (
    <div
      className="session-row relative flex min-w-0 items-center rounded-xl [contain:inline-size]"
      onMouseEnter={scrollTitle}
      onMouseLeave={stopScroll}
    >
      <Button
        variant={active ? "secondary" : "ghost"}
        size="lg"
        className="min-w-0 flex-1 justify-start rounded-xl px-3 font-normal"
        aria-current={active ? "page" : undefined}
        disabled={disabled}
        onClick={onSelect}
      >
        <span ref={viewport} className="session-title min-w-0 overflow-hidden">
          <span className="block truncate">{title}</span>
        </span>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            disabled={disabled}
            variant="ghost"
            size="icon-sm"
            className="session-actions absolute right-1 text-muted-foreground"
            title="会话操作"
            aria-label={title + " 的操作"}
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <ActionMenuContent
          kind="dropdown"
          side="right"
          actions={[
            {
              label: "重命名",
              icon: Pencil,
              onSelect: () => {
                edit(title);
                warn("");
                setAction("rename");
              },
            },
            {
              label: "删除",
              icon: Trash2,
              variant: "destructive",
              onSelect: () => setAction("delete"),
            },
          ]}
        />
      </DropdownMenu>
      <Dialog
        open={action === "rename"}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重命名会话</DialogTitle>
            <DialogDescription className="sr-only">修改历史会话名称</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!draft.trim() || disabled) return;
              try {
                onRename(draft.trim());
                close();
              } catch {
                warn("无法保存会话名称，请检查本机存储权限");
              }
            }}
          >
            <Field>
              <FieldLabel htmlFor="session-title">会话名称</FieldLabel>
              <Input
                id="session-title"
                value={draft}
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => edit(e.target.value)}
              />
            </Field>
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  取消
                </Button>
              </DialogClose>
              <Button type="submit" disabled={disabled || !draft.trim() || draft.trim() === title}>
                保存
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Confirm
        open={action === "delete"}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        title={"删除「" + title + "」？"}
        description="会话、候选、计划和撤销记录将一并删除，岗位标记和备注会保留。此操作无法撤销。"
        action="删除"
        destructive
        onConfirm={onDelete}
      />
    </div>
  );
}

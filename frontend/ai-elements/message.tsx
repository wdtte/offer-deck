"use client";
import { Streamdown } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { memo, useState, type ComponentProps } from "react";

// Copyright 2023 Vercel, Inc. Apache-2.0. See LICENSE.
// https://raw.githubusercontent.com/vercel/ai-elements/6a8870c5b99e77bcf812ffe0bba6c3fba8fbdb12/packages/elements/src/message.tsx
// Selected exports with local imports and classic JSX runtime.
import { Circle, Copy, Minus, Plus } from "lucide-react";
import { toast } from "sonner";
import { Message, MessageContent } from "@/components/ui/message";
import { Bubble, BubbleContent, BubbleReactions } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { ActionMenuContent } from "@/components/action-menu";
import {
  ContextMenu,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { native, call } from "../desktop";
import { cn } from "../cn";
export type MessageResponseProps = ComponentProps<typeof Streamdown>;

const streamdownPlugins = { cjk };

export const MessageResponse = memo(
  ({ className, ...props }: MessageResponseProps) => (
    <Streamdown
      className={cn("size-full select-text [&>*:first-child]:mt-0 [&>*:last-child]:mb-0", className)}
      plugins={streamdownPlugins}
      tableMaxHeight={0}
      skipHtml
      controls={false}
      components={{ img: ({ alt }) => <span>{alt}</span> }}
      {...props}
    />
  ),
  (prevProps, nextProps) =>
    prevProps.children === nextProps.children && nextProps.isAnimating === prevProps.isAnimating,
);

MessageResponse.displayName = "MessageResponse";

type ChatMessageProps = {
  text: string;
  user: boolean;
  streaming: boolean;
  reaction?: string;
  onReact: (emoji: string) => void;
};

const quick = ["👍", "🎉", "👏", "😂", "👀", "🙏"];
const extra = [
  "👏",
  "🔥",
  "🎉",
  "💯",
  "🤔",
  "👀",
  "🚀",
  "😊",
  "😍",
  "🥳",
  "😅",
  "🥹",
  "😎",
  "🤝",
  "👌",
  "💪",
  "🙌",
  "💡",
  "✅",
  "⭐",
  "👎",
];

export const reactionKey = (session: string) => "offerDeck.reactions." + session;

export function readReactions(session: string): Record<number, string> {
  try {
    const saved = JSON.parse(localStorage.getItem(reactionKey(session)) ?? "{}");
    return Object.fromEntries(
      Object.entries(saved).filter(
        ([, emoji]) =>
          typeof emoji === "string" && (quick.includes(emoji) || extra.includes(emoji)),
      ),
    ) as Record<number, string>;
  } catch {
    return {};
  }
}

function ReactionPicker({ reaction, onReact }: Pick<ChatMessageProps, "reaction" | "onReact">) {
  const [expanded, setExpanded] = useState(false);
  const label = expanded ? "收起表情" : "更多表情";
  const Toggle = expanded ? Minus : Plus;
  const option = (emoji: string) => (
    <ContextMenuItem
      key={emoji}
      aria-label={reaction === emoji ? "取消回应 " + emoji : "回应 " + emoji}
      className={cn(
        "size-8 justify-center rounded-full p-0 text-xl focus:bg-foreground/10",
        reaction === emoji && "bg-foreground/15",
      )}
      onSelect={() => onReact(emoji)}
    >
      {emoji}
    </ContextMenuItem>
  );
  return (
    <ContextMenuGroup aria-label="选择表情" className="grid grid-cols-7 gap-y-1">
      {quick.map(option)}
      <ContextMenuItem
        aria-label={label}
        title={label}
        aria-expanded={expanded}
        className="size-8 justify-center rounded-full bg-foreground/10 p-0 focus:bg-foreground/20"
        onSelect={(event) => {
          event.preventDefault();
          setExpanded(!expanded);
        }}
      >
        <Toggle />
      </ContextMenuItem>
      {expanded && extra.map(option)}
    </ContextMenuGroup>
  );
}

async function copyMessage(text: string) {
  try {
    if (native) await call("copy", { text });
    else await navigator.clipboard.writeText(text);
    toast.success("已复制");
  } catch {
    toast.error("复制失败，请检查剪贴板权限");
  }
}

export function ChatMessage({ text, user, streaming, reaction, onReact, plain = false }: ChatMessageProps & { plain?: boolean }) {
  const align = user ? "end" : "start";
  const waiting = streaming && !user && !text.trim();
  const content = (
    <BubbleContent className="rounded-3xl px-4 py-3">
      {plain ? <p className="whitespace-pre-wrap wrap-anywhere">{text}</p> :
        <MessageResponse isAnimating={streaming}>{text}</MessageResponse>}
    </BubbleContent>
  );
  return (
    <Message align={align}>
      <MessageContent>
        <Bubble
          align={align}
          variant={user ? "default" : "secondary"}
          className={cn(!user && "max-w-full", reaction && "mb-5")}
        >
          {waiting ? (
            <BubbleContent
              role="status"
              aria-label="正在生成回复"
              className="reply-dots flex h-11 items-center gap-1 rounded-full px-3.5 text-muted-foreground"
            >
              {[0, 1, 2].map((dot) => (
                <Circle key={dot} aria-hidden="true" className="size-2 fill-current" />
              ))}
            </BubbleContent>
          ) : user && !plain ? (
            content
          ) : (
            <ContextMenu>
              <ContextMenuTrigger
                asChild
                data-slot="bubble-content"
                tabIndex={0}
                className="select-text data-open:brightness-110"
              >
                {content}
              </ContextMenuTrigger>
              <ActionMenuContent
                kind="context"
                header={<ReactionPicker reaction={reaction} onReact={onReact} />}
                actions={[{ label: "复制", icon: Copy, onSelect: () => copyMessage(text) }]}
              />
            </ContextMenu>
          )}
          {!waiting && (!user || plain) && reaction && (
            <BubbleReactions side="bottom" align="end">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 rounded-full px-2 text-base"
                aria-label={"取消回应 " + reaction}
                title="取消回应"
                onClick={() => onReact(reaction)}
              >
                {reaction}
              </Button>
            </BubbleReactions>
          )}
        </Bubble>
      </MessageContent>
    </Message>
  );
}

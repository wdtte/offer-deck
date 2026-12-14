import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import {
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import {
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/cn";

type Action = {
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
  disabled?: boolean;
  variant?: "default" | "destructive";
};

type ActionMenuContentProps = {
  kind: "context" | "dropdown";
  side?: "top" | "right" | "bottom" | "left";
  actions: readonly Action[];
  header?: ReactNode;
};

export function ActionMenuContent({ kind, actions, header, side = "bottom" }: ActionMenuContentProps) {
  const context = kind === "context";
  const Group = context ? ContextMenuGroup : DropdownMenuGroup;
  const Item = context ? ContextMenuItem : DropdownMenuItem;
  const Divider = context ? ContextMenuSeparator : DropdownMenuSeparator;
  const panel = {
    collisionPadding: 8,
    className:
      "w-60 max-w-[calc(100vw-1rem)] rounded-2xl bg-popover/95 p-2 shadow-xl ring-0 backdrop-blur-xl dark:bg-accent/95",
  };
  const content = (
    <>
      {header && (
        <>
          {header}
          <Divider className="mx-1.5 my-2" />
        </>
      )}
      <Group>
        {actions.map(({ label, icon: Icon, variant, ...props }) => (
          <Item
            key={label}
            variant={variant}
            className={cn(
              "h-9 gap-2.5 rounded-xl px-3",
              variant !== "destructive" && "focus:bg-foreground/10",
            )}
            {...props}
          >
            <Icon />
            {label}
          </Item>
        ))}
      </Group>
    </>
  );
  return context ? (
    <ContextMenuContent {...panel}>{content}</ContextMenuContent>
  ) : (
    <DropdownMenuContent side={side} sideOffset={8} align={side === "right" ? "start" : "end"} {...panel}>
      {content}
    </DropdownMenuContent>
  );
}

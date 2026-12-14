import { useLayoutEffect, useState } from "react";
import { Toaster } from "@/components/ui/sonner";

// The chat column moves when history or the results pane opens.
export function Notifications({ chat }: { chat: boolean }) {
  const [anchor, setAnchor] = useState<{ left: number; top: number; width: number }>();

  useLayoutEffect(() => {
    const header = document.querySelector<HTMLElement>("[data-notification-anchor]");
    if (!chat || !header) {
      setAnchor(undefined);
      return;
    }
    function position() {
      const { left, width, bottom } = header!.getBoundingClientRect();
      setAnchor({ left: left + width / 2, top: bottom + 4, width: width - 24 });
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(header);
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
    };
  }, [chat]);

  return (
    <Toaster
      position="top-center"
      duration={2500}
      visibleToasts={1}
      style={{
        top: anchor?.top ?? 24,
        left: anchor?.left ?? "50%",
        width: anchor ? Math.min(anchor.width, 416) : "min(26rem, 100vw - 2rem)",
        transform: "translateX(-50%)",
      }}
      toastOptions={{
        unstyled: true,
        style: { insetInline: 0, marginInline: "auto", width: "fit-content" },
        classNames: {
          toast: "flex max-w-full items-center gap-2.5 rounded-full bg-accent py-3 pr-5 pl-3.5 text-sm font-medium text-accent-foreground shadow-lg",
          icon: "flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground/10 [&_svg]:size-5",
          content: "min-w-0 wrap-anywhere",
        },
      }}
    />
  );
}

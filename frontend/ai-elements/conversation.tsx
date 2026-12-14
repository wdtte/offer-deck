"use client";

// Copyright 2023 Vercel, Inc. Apache-2.0. See LICENSE.
// https://raw.githubusercontent.com/vercel/ai-elements/6a8870c5b99e77bcf812ffe0bba6c3fba8fbdb12/packages/elements/src/conversation.tsx
// Selected exports with local imports and classic JSX runtime.
import * as React from "react";
import { cn } from "../cn";
import type { ComponentProps } from "react";
import { StickToBottom } from "use-stick-to-bottom";

export type ConversationProps = ComponentProps<typeof StickToBottom>;

export const Conversation = ({ className, ...props }: ConversationProps) => (
  <StickToBottom
    className={cn("relative flex-1 overflow-y-hidden", className)}
    initial="smooth"
    resize="smooth"
    role="log"
    {...props}
  />
);

export type ConversationContentProps = ComponentProps<
  typeof StickToBottom.Content
>;

export const ConversationContent = ({
  className,
  ...props
}: ConversationContentProps) => (
  <StickToBottom.Content
    className={cn("flex flex-col gap-8 p-4", className)}
    {...props}
  />
);

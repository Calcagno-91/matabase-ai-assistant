"use client"
import React, { memo, useEffect, useRef } from "react"
import type { ChatMessage } from "@/lib/types"

// Keyframes iniettati una sola volta nel documento
const STYLES = `
  @keyframes fadeSlideIn {
    from { opacity: 0; transform: translateY(10px); }
    to   { opacity: 1; transform: translateY(0); }
  }
  @keyframes fadeSlideInLeft {
    from { opacity: 0; transform: translateX(-12px); }
    to   { opacity: 1; transform: translateX(0); }
  }
  @keyframes fadeSlideInRight {
    from { opacity: 0; transform: translateX(12px); }
    to   { opacity: 1; transform: translateX(0); }
  }
  .message { animation: fadeSlideIn .25s ease both; }
  .assistant-message { animation-name: fadeSlideInLeft; }
  .user-message { animation-name: fadeSlideInRight; }
`

function injectStyles() {
    if (typeof document === "undefined") return
    if (document.getElementById("chat-message-styles")) return
    const style = document.createElement("style")
    style.id = "chat-message-styles"
    style.textContent = STYLES
    document.head.appendChild(style)
}

// Minimal markdown: **bold**, *italic*, newlines
function renderMarkdown(text: string): string {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
        .replace(/\*(.+?)\*/g, "<em>$1</em>")
        .replace(/\n/g, "<br/>")
}

interface Props {
    messages: ChatMessage[]
}

const MessageBubble = memo(
    ({ msg, isNew }: { msg: ChatMessage; isNew: boolean }) => {
        const ref = useRef<HTMLDivElement>(null)

        useEffect(() => {
            if (isNew && ref.current) {
                ref.current.style.animation = "none"
                void ref.current.offsetHeight
                ref.current.style.animation = ""
            }
        }, [isNew])

        return (
            <div ref={ref} className={`message ${msg.role}-message`}>
                {msg.role === "assistant" && (
                    <div className="message-header">
                        <span>Metabase Assistant</span>
                    </div>
                )}
                {msg.component
                    ? <div className="message-content">{msg.component}</div>
                    : <div className="message-content" dangerouslySetInnerHTML={{ __html: renderMarkdown(msg.content) }} />
                }
            </div>
        )
    },
    (prev, next) =>
        prev.msg.content === next.msg.content &&
        prev.msg.component === next.msg.component &&
        prev.msg.id === next.msg.id &&
        prev.isNew === next.isNew,
)

MessageBubble.displayName = "MessageBubble"

export function ChatMessages({ messages }: Props) {
    injectStyles()
    const prevCountRef = useRef(0)
    const currentCount = messages.length

    const result = (
        <>
            {messages.map((msg, index) => (
                <MessageBubble
                    key={msg.id ?? index}
                    msg={msg}
                    isNew={index >= prevCountRef.current}
                />
            ))}
        </>
    )

    prevCountRef.current = currentCount
    return result
}

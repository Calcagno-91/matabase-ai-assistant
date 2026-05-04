import { useState, useCallback, useRef } from "react"
import type { ReactNode } from "react"
import { sanitizeHtml } from "@/lib/utils/sanitize"
import type { ChatMessage } from "@/lib/types"

export function useChatMessages() {
    const [messages, setMessages] = useState<ChatMessage[]>([])
    const initialMessageAdded = useRef(false)
    
    const messagesRef = useRef<ChatMessage[]>([])

    const addAssistantMessage = useCallback((content: string, id?: string) => {
        const sanitizedContent = sanitizeHtml(content)
        setMessages((prev) => {
            const next = [...prev, { role: "assistant" as const, content: sanitizedContent, timestamp: new Date(), id }]
            messagesRef.current = next
            return next
        })
    }, [])


    const addAssistantComponent = useCallback((component: ReactNode, id?: string) => {
        setMessages((prev) => {
            const next = [...prev, { role: "assistant" as const, content: "", component, timestamp: new Date(), id }]
            messagesRef.current = next
            return next
        })
    }, [])



    const updateAssistantComponent = useCallback((id: string, component: ReactNode) => {
        setMessages((prev) => {
            const exists = prev.some((m) => m.id === id)
            const next = exists
                ? prev.map((m) => m.id === id ? { ...m, component } : m)
                : [...prev, { role: "assistant" as const, content: "", component, timestamp: new Date(), id }]
            messagesRef.current = next
            return next
        })
    }, [])

    const addUserMessage = useCallback((content: string) => {
        setMessages((prev) => {
            const next = [...prev, { role: "user" as const, content, timestamp: new Date() }]
            messagesRef.current = next
            return next
        })
    }, [])

    const removeMessage = useCallback((id: string) => {
        setMessages((prev) => {
            const next = prev.filter((m) => m.id !== id)
            messagesRef.current = next
            return next
        })
    }, [])

   
    const hasMessage = useCallback((id: string): boolean => {
        return messagesRef.current.some((m) => m.id === id)
    }, [])

    const reset = useCallback(() => {
        setMessages([])
        messagesRef.current = []
        initialMessageAdded.current = false
    }, [])

    return {
        messages,
        addAssistantMessage,
        addAssistantComponent,
        updateAssistantComponent,
        addUserMessage,
        removeMessage,
        hasMessage,
        reset,
        initialMessageAdded,
    }
}
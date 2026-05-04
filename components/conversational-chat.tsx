"use client"

import { useEffect, useRef, useState } from "react"
import "./conversational-chat.css"

interface DatabaseInfo {
    id: number
    name: string
    engine?: string
}

interface CollectionInfo {
    id: number | null
    name: string
}

interface TableInfo {
    id: number
    name: string
    display_name?: string
    schema?: string
}

type AgentEvent =
    | { type: "card_created"; card_id: number; name: string; url?: string }
    | { type: "dashboard_created"; dashboard_id: number; name: string; url?: string }
    | { type: "dashboard_updated"; dashboard_id: number; message: string; url?: string }
    | { type: "viz_updated"; card_id: number; visualization_type: string }
    | { type: "tool_error"; tool: string; message: string }

interface ApiMessage {
    role: "user" | "assistant"
    content: unknown
}

interface DisplayMessage {
    id: string
    role: "user" | "assistant"
    text: string
    events?: AgentEvent[]
}

interface ActiveDashboard {
    id: number
    name?: string
}

export interface ConversationalChatProps {
    metabaseBaseUrl?: string
    preselectedDatabaseId?: number | null
    preselectedDatabaseName?: string
    preselectedCollectionId?: number | null
    preselectedCollectionName?: string
    preselectedTableIds?: number[]
}

type Phase = "setup" | "chat"

function dedupCollections(input: CollectionInfo[]): CollectionInfo[] {
    const seen = new Set<string>()
    const out: CollectionInfo[] = []
    for (const c of input) {
        const key = c.id === null ? "root" : `id:${c.id}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push(c)
    }
    return out
}

export function ConversationalChat(props: ConversationalChatProps) {
    const [phase, setPhase] = useState<Phase>("setup")
    const [databases, setDatabases] = useState<DatabaseInfo[]>([])
    const [collections, setCollections] = useState<CollectionInfo[]>([])
    const [tables, setTables] = useState<TableInfo[]>([])
    const [databaseId, setDatabaseId] = useState<number | null>(props.preselectedDatabaseId ?? null)
    const [collectionId, setCollectionId] = useState<number | null>(props.preselectedCollectionId ?? null)
    const [tableIds, setTableIds] = useState<number[]>(props.preselectedTableIds ?? [])
    const [setupLoading, setSetupLoading] = useState(false)
    const [setupError, setSetupError] = useState<string | null>(null)
    const [displayMessages, setDisplayMessages] = useState<DisplayMessage[]>([])
    const [apiHistory, setApiHistory] = useState<ApiMessage[]>([])
    const [input, setInput] = useState("")
    const [chatLoading, setChatLoading] = useState(false)
    const [chatError, setChatError] = useState<string | null>(null)
    const [activeDashboard, setActiveDashboard] = useState<ActiveDashboard | null>(null)
    const scrollRef = useRef<HTMLDivElement>(null)
    const textareaRef = useRef<HTMLTextAreaElement>(null)

    useEffect(() => {
        let cancelled = false

        async function load() {
            setSetupLoading(true)
            setSetupError(null)
            try {
                const [dbsRes, colRes] = await Promise.all([
                    fetch("/api/metabase/database", { credentials: "include" }),
                    fetch("/api/metabase/collection", { credentials: "include" }),
                ])
                if (!dbsRes.ok) {
                    const detail = await dbsRes.json().catch(() => null)
                    throw new Error(detail?.error || `Impossibile caricare i database (${dbsRes.status})`)
                }
                if (!colRes.ok) {
                    const detail = await colRes.json().catch(() => null)
                    throw new Error(detail?.error || `Impossibile caricare le collection (${colRes.status})`)
                }

                const dbsJson = await dbsRes.json()
                const colJson = await colRes.json()
                const dbs: DatabaseInfo[] = Array.isArray(dbsJson) ? dbsJson : dbsJson.data || []
                const rawCols: any[] = Array.isArray(colJson) ? colJson : colJson.data || []
                const cols: CollectionInfo[] = rawCols
                    .filter((c) => !c.archived)
                    .map((c) => ({
                        id: c.id === undefined || c.id === null ? null : c.id,
                        name: c.name,
                    }))

                if (!cols.some((c) => c.id === null)) {
                    cols.unshift({ id: null, name: "Our analytics" })
                }

                if (!cancelled) {
                    setDatabases(dbs)
                    setCollections(dedupCollections(cols))
                }
            } catch (err) {
                if (!cancelled) setSetupError(err instanceof Error ? err.message : "Errore di caricamento")
            } finally {
                if (!cancelled) setSetupLoading(false)
            }
        }

        load()
        return () => {
            cancelled = true
        }
    }, [])

    useEffect(() => {
        if (databaseId === null) {
            setTables([])
            return
        }

        let cancelled = false
        async function loadTables() {
            try {
                const res = await fetch(`/api/metabase/database/${databaseId}/metadata`, {
                    credentials: "include",
                })
                if (!res.ok) throw new Error("Errore nel caricare le tabelle")
                const json = await res.json()
                const tbls: TableInfo[] = (json.tables || []).map((t: any) => ({
                    id: t.id,
                    name: t.name,
                    display_name: t.display_name,
                    schema: t.schema,
                }))
                if (!cancelled) {
                    setTables(tbls)
                    if (!props.preselectedTableIds) setTableIds([])
                }
            } catch (err) {
                if (!cancelled) setSetupError(err instanceof Error ? err.message : "Errore caricamento tabelle")
            }
        }

        loadTables()
        return () => {
            cancelled = true
        }
    }, [databaseId, props.preselectedTableIds])

    useEffect(() => {
        if (scrollRef.current) {
            scrollRef.current.scrollTop = scrollRef.current.scrollHeight
        }
    }, [displayMessages, chatLoading])

    useEffect(() => {
        const nextDatabaseId = props.preselectedDatabaseId ?? null
        const nextCollectionId = props.preselectedCollectionId ?? null
        const nextTableIds = props.preselectedTableIds ?? []

        setDatabaseId(nextDatabaseId)
        setCollectionId(nextCollectionId)
        setTableIds(nextTableIds)
        setApiHistory([])
        setChatError(null)
        setActiveDashboard(null)

        if (nextDatabaseId && nextTableIds.length > 0) {
            const dbName = props.preselectedDatabaseName || "database"
            setDisplayMessages([{
                id: "welcome",
                role: "assistant",
                text: `Contesto caricato: "${dbName}", ${nextTableIds.length} tabelle selezionate. Come posso aiutarti?`,
            }])
            setPhase("chat")
            setTimeout(() => textareaRef.current?.focus(), 50)
        } else {
            setDisplayMessages([])
            setPhase("setup")
        }
    }, [
        props.preselectedDatabaseId,
        props.preselectedDatabaseName,
        props.preselectedCollectionId,
        props.preselectedTableIds,
    ])

    function startChat() {
        if (databaseId === null) {
            setSetupError("Scegli un database")
            return
        }
        if (tableIds.length === 0) {
            setSetupError("Seleziona almeno una tabella")
            return
        }

        const dbName = databases.find((d) => d.id === databaseId)?.name || "database"
        setSetupError(null)
        setDisplayMessages([{
            id: "welcome",
            role: "assistant",
            text: `Contesto caricato: "${dbName}", ${tableIds.length} tabelle selezionate. Come posso aiutarti?`,
        }])
        setPhase("chat")
        setTimeout(() => textareaRef.current?.focus(), 50)
    }

    function backToSetup() {
        setPhase("setup")
        setApiHistory([])
        setDisplayMessages([])
        setChatError(null)
        setActiveDashboard(null)
    }

    function toggleTable(id: number) {
        setTableIds((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])
    }

    async function send() {
        const trimmed = input.trim()
        if (!trimmed || chatLoading || databaseId === null) return

        const aiSettings = JSON.parse(localStorage.getItem("aiSettings") || '{"model":"openai"}')
        setChatError(null)
        setInput("")
        setDisplayMessages((prev) => [...prev, { id: crypto.randomUUID(), role: "user", text: trimmed }])

        const newApiMessages: ApiMessage[] = [...apiHistory, { role: "user", content: trimmed }]

        setChatLoading(true)
        try {
            const res = await fetch("/api/agent", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "include",
                body: JSON.stringify({
                    messages: newApiMessages,
                    databaseId,
                    collectionId,
                    tableIds,
                    aiSettings,
                    activeDashboard,
                }),
            })

            if (!res.ok) {
                const data = await res.json().catch(() => ({}))
                throw new Error(data?.error || `HTTP ${res.status}`)
            }

            const data = await res.json() as {
                reply: string
                messages: ApiMessage[]
                events: AgentEvent[]
            }

            const enrichedEvents = (data.events || []).map((e) => {
                if (!props.metabaseBaseUrl) return e
                if (e.type === "card_created" && !e.url) {
                    return { ...e, url: `${props.metabaseBaseUrl}/question/${e.card_id}` }
                }
                if (e.type === "dashboard_created" && !e.url) {
                    return { ...e, url: `${props.metabaseBaseUrl}/dashboard/${e.dashboard_id}` }
                }
                if (e.type === "dashboard_updated" && !e.url) {
                    return { ...e, url: `${props.metabaseBaseUrl}/dashboard/${e.dashboard_id}` }
                }
                return e
            })

            const latestDashboard = [...enrichedEvents]
                .reverse()
                .find((event): event is Extract<AgentEvent, { type: "dashboard_created" }> =>
                    event.type === "dashboard_created",
                )
            if (latestDashboard) {
                setActiveDashboard({ id: latestDashboard.dashboard_id, name: latestDashboard.name })
            }

            setApiHistory(data.messages)
            setDisplayMessages((prev) => [
                ...prev,
                {
                    id: crypto.randomUUID(),
                    role: "assistant",
                    text: data.reply,
                    events: enrichedEvents.length ? enrichedEvents : undefined,
                },
            ])
        } catch (err) {
            const msg = err instanceof Error ? err.message : "Errore di rete"
            setChatError(msg)
            setApiHistory([
                ...newApiMessages,
                {
                    role: "assistant",
                    content: `Errore tecnico durante l'ultima richiesta: ${msg}. Se l'utente scrive "riprova", ripeti la richiesta precedente senza cambiare obiettivo.`,
                },
            ])
            setDisplayMessages((prev) => [...prev, {
                id: crypto.randomUUID(),
                role: "assistant",
                text: `Errore: ${msg}`,
            }])
        } finally {
            setChatLoading(false)
            setTimeout(() => textareaRef.current?.focus(), 50)
        }
    }

    function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault()
            send()
        }
    }

    if (phase === "setup") {
        return (
            <div className="cc-root">
                <div className="cc-setup">
                    <h2 className="cc-setup__title">Chat dati</h2>
                    <p className="cc-setup__subtitle">
                        Seleziona database e tabelle dalla barra contesto sopra per iniziare.
                    </p>
                    {setupError && <div className="cc-setup__error">{setupError}</div>}
                </div>
            </div>
        )
    }

    return (
        <div className="cc-root">
            <div className="cc-chat">
                <div ref={scrollRef} className="messages-container cc-chat__messages">
                    {displayMessages.map((message) => <MessageBubble key={message.id} message={message} />)}
                    {chatLoading && (
                        <div className="cc-msg cc-msg--assistant">
                            <div className="cc-msg__bubble">
                                <span className="cc-thinking">Sto pensando...</span>
                            </div>
                        </div>
                    )}
                </div>

                {chatError && <div className="cc-chat__error">{chatError}</div>}

                <div className="composer-wrap">
                    <div className={`composer ${chatLoading ? "is-disabled" : ""}`}>
                        <textarea
                            ref={textareaRef}
                            value={input}
                            onChange={(e) => setInput(e.target.value)}
                            onKeyDown={handleKeyDown}
                            placeholder="Scrivi un messaggio..."
                            className="composer-textarea"
                            rows={1}
                            disabled={chatLoading}
                        />
                        <button
                            type="button"
                            onClick={send}
                            disabled={chatLoading || !input.trim()}
                            className="composer-send"
                            aria-label="Invia"
                            title="Invia"
                        >
                            {chatLoading ? "..." : <SendIcon />}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    )
}

function MessageBubble({ message }: { message: DisplayMessage }) {
    const isUser = message.role === "user"
    return (
        <div className={`message ${isUser ? "user-message" : "assistant-message"}`}>
            {!isUser && (
                <div className="message-header">
                    <span>Metabase Assistant</span>
                </div>
            )}
            <div className="message-content">
                {message.text}
                {message.events && message.events.length > 0 && (
                    <div className="cc-msg__events">
                        {message.events.map((event, index) => <EventBadge key={index} event={event} />)}
                    </div>
                )}
            </div>
        </div>
    )
}

function EventBadge({ event }: { event: AgentEvent }) {
    if (event.type === "card_created") {
        return (
            <div className="cc-event cc-event--card">
                Card creata: <strong>{event.name}</strong>
                {event.url && <a href={event.url} target="_blank" rel="noreferrer">apri</a>}
            </div>
        )
    }
    if (event.type === "dashboard_created") {
        return (
            <div className="cc-event cc-event--dashboard">
                Dashboard creata: <strong>{event.name}</strong>
                {event.url && <a href={event.url} target="_blank" rel="noreferrer">apri</a>}
            </div>
        )
    }
    if (event.type === "dashboard_updated") {
        return (
            <div className="cc-event cc-event--dashboard">
                Dashboard aggiornata: <strong>{event.message}</strong>
                {event.url && <a href={event.url} target="_blank" rel="noreferrer">apri</a>}
            </div>
        )
    }
    if (event.type === "viz_updated") {
        return (
            <div className="cc-event cc-event--viz">
                Visualizzazione aggiornata a <strong>{event.visualization_type}</strong>
            </div>
        )
    }
    if (event.type === "tool_error") {
        return <div className="cc-event cc-event--error">Errore in {event.tool}: {event.message}</div>
    }
    return null
}

function SendIcon() {
    return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="22" y1="2" x2="11" y2="13" />
            <polygon points="22 2 15 22 11 13 2 9 22 2" />
        </svg>
    )
}

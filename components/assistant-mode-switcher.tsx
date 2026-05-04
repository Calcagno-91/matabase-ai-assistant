"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import ChatInterface from "@/components/chat/ChatInterface"
import { ConversationalChat } from "@/components/conversational-chat"
import { ContextBar } from "@/components/chat/ui/ContextBar"
import { TableInfoModal } from "@/components/chat/ui/TableInfoModal"

type Mode = "chat" | "dashboard"
const CONTEXT_STORAGE_KEY = "metabaseAssistant.sharedContext.v1"

export interface AssistantModeSwitcherProps {
    dashboardProps: Record<string, unknown>
    metabaseBaseUrl?: string
}

type SharedContext = {
    databaseId: number | null
    databaseName?: string
    collectionId: number | null
    collectionName?: string
    tableIds: number[]
    tableNames: string[]
    selectedTables: any[]
    allTables: any[]
    relatedTables: Record<string, string[]>
    tableNameMap: Record<string, string>
}

const EMPTY_CONTEXT: SharedContext = {
    databaseId: null,
    databaseName: undefined,
    collectionId: null,
    collectionName: "Our analytics",
    tableIds: [],
    tableNames: [],
    selectedTables: [],
    allTables: [],
    relatedTables: {},
    tableNameMap: {},
}

export default function AssistantModeSwitcher({
    dashboardProps,
    metabaseBaseUrl,
}: AssistantModeSwitcherProps) {
    const [mode, setMode] = useState<Mode>("chat")
    const [context, setContext] = useState<SharedContext>(EMPTY_CONTEXT)
    const [contextHydrated, setContextHydrated] = useState(false)
    const [modelName, setModelName] = useState("")
    const [tableInfoModal, setTableInfoModal] = useState<{ table: any; fields: any[] } | null>(null)

    useEffect(() => {
        const readModel = () => {
            const stored = localStorage.getItem("aiSettings")
            if (!stored) return
            try {
                const settings = JSON.parse(stored)
                const labels: Record<string, string> = { openai: "OpenAI", claude: "Claude", ollama: "Ollama" }
                setModelName(labels[settings.model] ?? settings.model ?? "")
            } catch { }
        }
        readModel()
        window.addEventListener("storage", readModel)
        return () => window.removeEventListener("storage", readModel)
    }, [])

    const handleModelChange = useCallback((model: "openai" | "claude" | "ollama") => {
        let current: any = {}
        try {
            current = JSON.parse(localStorage.getItem("aiSettings") || "{}")
        } catch { }
        const next = {
            openai: { baseUrl: "" },
            claude: { baseUrl: "https://api.anthropic.com" },
            ollama: { baseUrl: "https://ollama.com", model: "" },
            ...current,
            model,
        }
        localStorage.setItem("aiSettings", JSON.stringify(next))
        const labels: Record<string, string> = { openai: "OpenAI", claude: "Claude", ollama: "Ollama" }
        setModelName(labels[model])
        window.dispatchEvent(new Event("storage"))
    }, [])

    const loadDatabases = useCallback(async () => {
        const res = await fetch("/api/metabase/database", { credentials: "include" })
        if (!res.ok) {
            const detail = await res.json().catch(() => null)
            throw new Error(detail?.error || `Impossibile caricare i database (${res.status})`)
        }
        const json = await res.json()
        return Array.isArray(json) ? json : json.data || []
    }, [])

    const loadCollections = useCallback(async () => {
        const res = await fetch("/api/metabase/collection", { credentials: "include" })
        if (!res.ok) {
            const detail = await res.json().catch(() => null)
            throw new Error(detail?.error || `Impossibile caricare le collection (${res.status})`)
        }
        const json = await res.json()
        const collections = Array.isArray(json) ? json : json.data || []
        const active = collections.filter((c: any) => !c.archived)
        const withRoot = active.some((c: any) => c.id === null || c.id === "root")
            ? active
            : [{ id: null, name: "Our analytics" }, ...active]

        const seen = new Set<string>()
        return withRoot.filter((c: any) => {
            const key = c.id === null || c.id === undefined || c.id === "root"
                ? "root"
                : String(c.id)
            if (seen.has(key)) return false
            seen.add(key)
            return true
        })
    }, [])

    const loadTables = useCallback(async (dbId: number) => {
        const res = await fetch(`/api/metabase/database/${dbId}/metadata`, { credentials: "include" })
        if (!res.ok) {
            const detail = await res.json().catch(() => null)
            throw new Error(detail?.error || `Impossibile caricare le tabelle (${res.status})`)
        }
        const json = await res.json()
        const tables = (json.tables || []).map((t: any) => ({ ...t, db_id: dbId }))
        const tableNameMap: Record<string, string> = {}
        tables.forEach((t: any) => { tableNameMap[String(t.name).toUpperCase()] = t.name })
        return { tables, relatedTables: {}, tableNameMap }
    }, [])

    useEffect(() => {
        try {
            const stored = window.localStorage.getItem(CONTEXT_STORAGE_KEY)
            if (!stored) return
            const parsed = JSON.parse(stored)
            if (!parsed || typeof parsed !== "object") return
            setContext({
                ...EMPTY_CONTEXT,
                ...parsed,
                tableIds: Array.isArray(parsed.tableIds)
                    ? parsed.tableIds.map(Number).filter((id: number) => Number.isFinite(id))
                    : [],
                tableNames: Array.isArray(parsed.tableNames) ? parsed.tableNames : [],
                selectedTables: Array.isArray(parsed.selectedTables) ? parsed.selectedTables : [],
                allTables: Array.isArray(parsed.allTables) ? parsed.allTables : [],
                relatedTables: parsed.relatedTables && typeof parsed.relatedTables === "object" ? parsed.relatedTables : {},
                tableNameMap: parsed.tableNameMap && typeof parsed.tableNameMap === "object" ? parsed.tableNameMap : {},
            })
        } catch {
            window.localStorage.removeItem(CONTEXT_STORAGE_KEY)
        } finally {
            setContextHydrated(true)
        }
    }, [])

    useEffect(() => {
        if (!contextHydrated) return
        window.localStorage.setItem(CONTEXT_STORAGE_KEY, JSON.stringify(context))
    }, [context, contextHydrated])

    useEffect(() => {
        if (!contextHydrated || !context.databaseId) return
        let cancelled = false
        loadTables(context.databaseId)
            .then(({ tables, relatedTables, tableNameMap }) => {
                if (cancelled) return
                setContext((prev) => {
                    if (prev.databaseId !== context.databaseId) return prev
                    const selectedIds = new Set(prev.tableIds.map(String))
                    const selectedTables = tables
                        .filter((t: any) => selectedIds.has(String(t.id)))
                        .map((t: any) => ({ ...t, db_id: prev.databaseId }))
                    return {
                        ...prev,
                        allTables: tables,
                        relatedTables,
                        tableNameMap,
                        selectedTables,
                        tableNames: selectedTables.map((t: any) => t.name),
                    }
                })
            })
            .catch(() => undefined)
        return () => {
            cancelled = true
        }
    }, [contextHydrated, context.databaseId, loadTables])

    const handleDatabaseChange = useCallback(async (id: string, name: string) => {
        const databaseId = Number(id)
        const { tables, relatedTables, tableNameMap } = await loadTables(databaseId)
        setContext({
            ...EMPTY_CONTEXT,
            databaseId,
            databaseName: name,
            collectionName: "Our analytics",
            allTables: tables,
            relatedTables,
            tableNameMap,
        })
    }, [loadTables])

    const handleTablesChange = useCallback((selected: Array<{ id: string; name: string; schema: string }>) => {
        setContext((prev) => {
            const selectedIds = new Set(selected.map((t) => String(t.id)))
            const selectedTables = prev.allTables
                .filter((t: any) => selectedIds.has(String(t.id)))
                .map((t: any) => ({
                    ...t,
                    schema: t.schema ?? selected.find((s) => String(s.id) === String(t.id))?.schema,
                    db_id: prev.databaseId,
                }))

            return {
                ...prev,
                tableIds: selectedTables.map((t: any) => Number(t.id)),
                tableNames: selectedTables.map((t: any) => t.name),
                selectedTables,
            }
        })
    }, [])

    const handleCollectionChange = useCallback((id: string, name: string) => {
        setContext((prev) => ({
            ...prev,
            collectionId: id === "root" ? null : Number(id),
            collectionName: name,
        }))
    }, [])

    const clearContext = useCallback(() => {
        window.localStorage.removeItem(CONTEXT_STORAGE_KEY)
        setContext(EMPTY_CONTEXT)
        setMode("chat")
    }, [])

    const handleTableInfoClick = useCallback(async (table: any) => {
        let fields = table.fields || []
        if (!fields.length) {
            try {
                const res = await fetch(`/api/metabase/table/${table.id}/query_metadata`, { credentials: "include" })
                if (res.ok) {
                    const json = await res.json()
                    fields = json.fields || []
                }
            } catch { }
        }
        setTableInfoModal({ table, fields })
    }, [])

    const sharedContext = useMemo(() => context, [context])
    const onOpenSettings = dashboardProps.onOpenSettings as (() => void) | undefined
    const onLogout = dashboardProps.onLogout as (() => void) | undefined

    return (
        <>
            <style>{`
                .ams-root {
                    display: flex;
                    flex-direction: column;
                    height: 100%;
                    width: 100%;
                    background: #ffffff;
                }
                .ams-root > .chat-header,
                .ams-root > .ams-toggle {
                    display: none;
                }
                .ams-workspace {
                    padding: 20px 28px 18px;
                    border-bottom: 1px solid #e5e7eb;
                    background: #ffffff;
                }
                .ams-topline {
                    display: grid;
                    grid-template-columns: minmax(240px, 1fr) max-content;
                    align-items: center;
                    justify-content: space-between;
                    gap: 32px;
                    max-width: 1180px;
                    margin: 0 auto;
                }
                .ams-title-group {
                    min-width: 0;
                    padding: 2px 0;
                }
                .ams-title {
                    margin: 0;
                    font-size: 18px;
                    line-height: 1.2;
                    font-weight: 700;
                    color: #111827;
                }
                .ams-subtitle {
                    margin-top: 6px;
                    font-size: 13px;
                    line-height: 1.35;
                    color: #6b7280;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
                .ams-actions {
                    display: grid;
                    grid-template-columns: auto auto auto auto;
                    align-items: center;
                    justify-content: flex-end;
                    gap: 8px;
                    flex-shrink: 0;
                }
                .ams-toggle {
                    display: grid;
                    grid-template-columns: repeat(2, 126px);
                    align-items: center;
                    gap: 6px;
                    padding: 5px;
                    background: #f3f4f6;
                    border-radius: 10px;
                    width: max-content;
                }
                .ams-toggle__btn {
                    min-width: 0;
                    height: 38px;
                    padding: 0 16px;
                    font-size: 13px;
                    line-height: 1;
                    font-weight: 600;
                    border: none;
                    background: transparent;
                    border-radius: 8px;
                    cursor: pointer;
                    transition: background-color 0.15s ease, color 0.15s ease;
                    color: hsl(var(--muted-foreground));
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    gap: 6px;
                    white-space: nowrap;
                }
                .ams-toggle__btn:hover:not(.ams-toggle__btn--active) {
                    background: hsl(var(--background) / 0.5);
                }
                .ams-toggle__btn--active {
                    background: #ffffff;
                    color: hsl(var(--foreground));
                    box-shadow: 0 1px 2px rgba(0,0,0,0.06);
                }
                .ams-icon-btn {
                    height: 38px;
                    width: auto;
                    min-width: 0;
                    padding: 0 14px;
                    border: 1px solid #e5e7eb;
                    border-radius: 8px;
                    background: #ffffff;
                    color: #4b5563;
                    font-size: 13px;
                    font-weight: 600;
                    cursor: pointer;
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    gap: 6px;
                    white-space: nowrap;
                }
                .ams-icon-btn:hover {
                    background: #f9fafb;
                    color: #111827;
                    border-color: #d1d5db;
                }
                .ams-body {
                    flex: 1;
                    min-height: 0;
                    display: flex;
                    flex-direction: column;
                }
                @media (max-width: 900px) {
                    .ams-workspace {
                        padding: 16px;
                    }
                    .ams-topline {
                        grid-template-columns: 1fr;
                        gap: 14px;
                    }
                    .ams-actions {
                        grid-template-columns: auto auto auto auto;
                        justify-content: flex-start;
                        overflow-x: auto;
                        padding-bottom: 2px;
                    }
                    .ams-subtitle {
                        white-space: normal;
                    }
                }
                @media (max-width: 560px) {
                    .ams-actions {
                        grid-template-columns: 1fr;
                        overflow-x: visible;
                        width: 100%;
                    }
                    .ams-toggle {
                        grid-template-columns: repeat(2, minmax(0, 1fr));
                        width: 100%;
                    }
                    .ams-toggle__btn {
                        min-width: 0;
                    }
                    .ams-icon-btn {
                        width: 100%;
                        justify-content: center;
                    }
                }
            `}</style>

            <div className="ams-root">
                <div className="ams-workspace">
                    <div className="ams-topline">
                        <div className="ams-title-group">
                            <h1 className="ams-title">Metabase Assistant</h1>
                            <div className="ams-subtitle">
                                {sharedContext.databaseName
                                    ? `${sharedContext.databaseName}${sharedContext.tableNames.length ? ` - ${sharedContext.tableNames.join(", ")}` : ""}`
                                    : "Definisci il contesto una volta e usalo in chat e template dashboard"}
                            </div>
                        </div>
                        <div className="ams-actions">
                            <div className="ams-toggle">
                                <button
                                    type="button"
                                    onClick={() => setMode("chat")}
                                    className={`ams-toggle__btn ${mode === "chat" ? "ams-toggle__btn--active" : ""}`}
                                    title="Chat dati sul contesto selezionato"
                                >
                                    Chat dati
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setMode("dashboard")}
                                    className={`ams-toggle__btn ${mode === "dashboard" ? "ams-toggle__btn--active" : ""}`}
                                    title="Creazione dashboard da template"
                                >
                                    Template dash
                                </button>
                            </div>
                            <button className="ams-icon-btn" onClick={clearContext} title="Cancella contesto" type="button">
                                Reset contesto
                            </button>
                            <button className="ams-icon-btn" onClick={onOpenSettings} title="Impostazioni" type="button">
                                Impostazioni
                            </button>
                            <button className="ams-icon-btn" onClick={onLogout} title="Disconnetti" type="button">
                                Logout
                            </button>
                        </div>
                    </div>
                </div>
                <div className="chat-header">
                    <div className="chat-header-avatar">MB</div>
                    <div className="chat-header-info">
                        <div className="chat-header-name">Metabase Assistant</div>
                    </div>
                    <div className="chat-header-divider" />
                    <div className="header-buttons">
                        <button onClick={onOpenSettings} title="Impostazioni" type="button">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                            </svg>
                            Impostazioni
                        </button>
                        <button onClick={onLogout} title="Disconnetti" type="button">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" />
                            </svg>
                            Logout
                        </button>
                    </div>
                </div>

                <ContextBar
                    databaseName={sharedContext.databaseName}
                    tableNames={sharedContext.tableNames}
                    collectionName={sharedContext.collectionName}
                    selectedDatabase={sharedContext.databaseId}
                    allTables={sharedContext.allTables}
                    relatedTables={sharedContext.relatedTables}
                    tableNameMap={sharedContext.tableNameMap}
                    modelName={modelName}
                    onModelChange={handleModelChange}
                    loadDatabases={loadDatabases}
                    loadTables={loadTables}
                    loadCollections={loadCollections}
                    onDatabaseChange={handleDatabaseChange}
                    onTablesChange={handleTablesChange}
                    onCollectionChange={handleCollectionChange}
                    onTableInfoClick={handleTableInfoClick}
                    hasModalOpen={!!tableInfoModal}
                />

                <div className="ams-toggle">
                    <button
                        type="button"
                        onClick={() => setMode("chat")}
                        className={`ams-toggle__btn ${mode === "chat" ? "ams-toggle__btn--active" : ""}`}
                        title="Chat dati sul contesto selezionato"
                    >
                        Chat dati
                    </button>
                    <button
                        type="button"
                        onClick={() => setMode("dashboard")}
                        className={`ams-toggle__btn ${mode === "dashboard" ? "ams-toggle__btn--active" : ""}`}
                        title="Creazione dashboard da template"
                    >
                        Template dash
                    </button>
                </div>

                <div className="ams-body">
                    {mode === "chat" && (
                        <ConversationalChat
                            metabaseBaseUrl={metabaseBaseUrl}
                            preselectedDatabaseId={sharedContext.databaseId}
                            preselectedCollectionId={sharedContext.collectionId}
                            preselectedTableIds={sharedContext.tableIds}
                            preselectedDatabaseName={sharedContext.databaseName}
                            preselectedCollectionName={sharedContext.collectionName}
                        />
                    )}
                    {mode === "dashboard" && (
                        <ChatInterface
                            {...(dashboardProps as any)}
                            hideContextBar
                            sharedContext={sharedContext}
                        />
                    )}
                </div>

                {tableInfoModal && (
                    <TableInfoModal
                        table={tableInfoModal.table}
                        fields={tableInfoModal.fields}
                        relatedTables={sharedContext.relatedTables?.[tableInfoModal.table.name?.toUpperCase()] || []}
                        onClose={() => setTableInfoModal(null)}
                    />
                )}
            </div>
        </>
    )
}

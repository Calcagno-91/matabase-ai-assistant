"use client"

import React, { useState, useRef, useEffect, useMemo, useCallback } from "react"

import { MetabaseService } from "@/lib/services/metabase-service"
import { MetabaseAdapter } from "@/lib/services/metabase-adapter"
import type { AnalyticsService } from "@/lib/services/analytics-service"
import { sanitizeUserInput } from "@/lib/utils/sanitize"

import { useDashboardState } from "./hooks/useDashboardState"
import { useChatMessages } from "./hooks/useChatMessages"
import { useStableCallbacks } from "./hooks/useStableCallbacks"
import { useLLM } from "./hooks/useLLM"
import { useDashboardCreation } from "./hooks/useDashboardCreation"
import { useDashboardFlow } from "./hooks/useDashboardFlow"

import { ChatMessages } from "./ChatMessages"
import { ChatComposer } from "./ChatComposer"
import { TemplateEditorModal } from "./ui/TemplateEditorModal"
import { TableInfoModal } from "./ui/TableInfoModal"
import { ContextBar } from "./ui/ContextBar"

import { MAX_INPUT_LENGTH } from "@/lib/constants"

const INITIAL_MESSAGE =
    "Seleziona il database, le tabelle e la collection di destinazione per iniziare a creare una dashboard."

interface ChatInterfaceProps {
    platformUrl: string
    onLogout: () => void
    onOpenSettings: () => void
    hideContextBar?: boolean
    sharedContext?: {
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
}

export default function ChatInterface({ platformUrl, onLogout, onOpenSettings, hideContextBar = false, sharedContext }: ChatInterfaceProps) {
    const [modelName, setModelName] = useState<string>("")

    useEffect(() => {
        const readModel = () => {
            const stored = localStorage.getItem("aiSettings")
            if (stored) {
                try {
                    const s = JSON.parse(stored)
                    const labels: Record<string, string> = { openai: "OpenAI", claude: "Claude", ollama: "Ollama" }
                    setModelName(labels[s.model] ?? s.model ?? "")
                } catch { }
            }
        }
        readModel()
        window.addEventListener("storage", readModel)
        return () => window.removeEventListener("storage", readModel)
    }, [])

    // -- UI state -----------------------------------------------------------------
    const [input, setInput] = useState("")
    const [inputVisible, setInputVisible] = useState(false)
    const [loading, setLoading] = useState(false)
    const [isTemplateOpen, setIsTemplateOpen] = useState(false)
    const [templateResetKey, setTemplateResetKey] = useState(0)
    const [tableInfoModal, setTableInfoModal] = useState<{ table: any; fields: any[] } | null>(null)

    const messagesEndRef = useRef<HTMLDivElement>(null)
    const messagesContainerRef = useRef<HTMLDivElement>(null)

    // -- Core hooks ---------------------------------------------------------------
    const {
        state: ds, update: updateDs, reset: resetDs,
        resetKeepContext, contextLabels, updateContextLabels,
    } = useDashboardState()

    const {
        messages, addAssistantMessage, addAssistantComponent, updateAssistantComponent,
        addUserMessage, removeMessage, reset: resetMessages, initialMessageAdded,
    } = useChatMessages()

    const analyticsService = useMemo((): AnalyticsService => {
        return new MetabaseAdapter(new MetabaseService(platformUrl))
    }, [platformUrl])

    // Alias per backward compat con gli hook esistenti
    const metabaseService = analyticsService
    const cb = useStableCallbacks()
    const { callLLM, stripFences, resolveMongoPath } = useLLM()

    // dsRef: unico ref per ds, aggiornato ogni render — passato agli hook che ne hanno bisogno
    const dsRef = useRef(ds)
    dsRef.current = ds

    // -- Feature hooks ------------------------------------------------------------
    const { createDashboardWithMultipleCards } = useDashboardCreation({
        ds, dsRef, metabaseService, callLLM, stripFences,
        addAssistantMessage, addAssistantComponent, updateAssistantComponent,
        removeMessage, updateDs, setInputVisible,
    })

    const flow = useDashboardFlow({
        ds, dsRef, metabaseService, callLLM, stripFences, resolveMongoPath,
        addAssistantMessage, addAssistantComponent, updateAssistantComponent,
        removeMessage, updateDs, setInputVisible,
        setTableInfoModal, setIsTemplateOpen,
        cb, contextLabels, updateContextLabels,
    })

    // -- Sync stable refs ---------------------------------------------------------
    cb.handleDatabaseSelection.current = flow.handleDatabaseSelection
    cb.handleCollectionSelection.current = flow.handleCollectionSelection
    cb.handleTableSelection.current = flow.handleTableSelection
    cb.generateAutomaticDashboard.current = flow.generateAutomaticDashboard
    cb.createDashboardWithMultipleCards.current = createDashboardWithMultipleCards
    const sharedContextKeyRef = useRef("")

    useEffect(() => {
        if (!sharedContext) return
        const sharedContextKey = [
            sharedContext.databaseId ?? "",
            sharedContext.collectionId ?? "root",
            sharedContext.tableIds.join(","),
            sharedContext.databaseName ?? "",
            sharedContext.collectionName ?? "",
        ].join("|")

        if (sharedContextKeyRef.current === sharedContextKey) return
        sharedContextKeyRef.current = sharedContextKey

        const nextStep = sharedContext.selectedTables.length > 0
            ? "ask_goal"
            : sharedContext.databaseId
                ? "table_selection"
                : dsRef.current.currentStep

        updateDs({
            selectedDatabase: sharedContext.databaseId,
            selectedTables: sharedContext.selectedTables,
            collectionId: sharedContext.collectionId,
            allTables: sharedContext.allTables,
            foreignKeys: sharedContext.relatedTables,
            tableNameMap: sharedContext.tableNameMap,
            generatedCards: [],
            currentStep: nextStep,
        })
        updateContextLabels({
            databaseName: sharedContext.databaseName,
            tableNames: sharedContext.tableNames.length ? sharedContext.tableNames : undefined,
            collectionName: sharedContext.collectionName,
            collectionId: sharedContext.collectionId,
        })

        if (hideContextBar) {
            resetMessages()
            initialMessageAdded.current = true
            setInputVisible(false)
            setTemplateResetKey((k) => k + 1)
            cb.resetSession()

            if (sharedContext.selectedTables.length > 0) {
                addAssistantMessage(
                    `Contesto pronto - ${sharedContext.tableNames.join(", ")}. Definisci il template della dashboard.`
                )
                setIsTemplateOpen(true)
            } else if (sharedContext.databaseId) {
                addAssistantMessage("Database selezionato. Scegli le tabelle dalla barra contesto sopra.")
                setIsTemplateOpen(false)
            } else {
                addAssistantMessage("Seleziona database, tabelle e collection dalla barra contesto sopra.")
                setIsTemplateOpen(false)
            }
        }
    }, [sharedContext, updateDs, updateContextLabels, hideContextBar, resetMessages, initialMessageAdded, cb, addAssistantMessage, setInputVisible, setIsTemplateOpen])

    // -- Scroll -------------------------------------------------------------------
    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth" })
    }, [messages])

    // -- Init ---------------------------------------------------------------------
    useEffect(() => {
        if (!initialMessageAdded.current) {
            initialMessageAdded.current = true
            if (hideContextBar) {
                if (sharedContext?.selectedTables.length) {
                    addAssistantMessage("Contesto pronto. Apri il template per creare la dashboard.")
                    updateDs({ currentStep: "ask_goal" })
                } else {
                    addAssistantMessage("Seleziona database, tabelle e collection dalla barra contesto sopra.")
                    updateDs({ currentStep: "database_selection" })
                }
            } else {
                addAssistantMessage(INITIAL_MESSAGE)
                updateDs({ currentStep: "database_selection" })
                flow.showDatabaseSelection()
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // Reset completo quando cambia URL — salta il primo mount
    const prevPlatformRef = useRef<string>(platformUrl)
    const fullResetRef = useRef<() => void>(() => { })
    useEffect(() => {
        const key = platformUrl
        if (prevPlatformRef.current === key) return
        prevPlatformRef.current = key
        fullResetRef.current()
        // eslint-disable-next-line
    }, [platformUrl])

    // -- ContextBar data loaders --------------------------------------------------
    const loadDatabases = useCallback(async () => {
        return await metabaseService.getDatabases()
    }, [metabaseService])

    const loadCollections = useCallback(async () => {
        return await (metabaseService as any).getCollections?.() ?? []
    }, [metabaseService])

    const loadTables = useCallback(async (dbId: number) => {
        const svc = metabaseService as any
        let tables: any[] = []
        let fkList: string[] = []

        if (svc.getTablesWithFieldsAndForeignKeys) {
            const result = await svc.getTablesWithFieldsAndForeignKeys(dbId)
            tables = result.tables
            fkList = result.foreignKeys || []
        } else {
            tables = await svc.getTables(dbId)
            const fkResult = await svc.getForeignKeys(dbId).catch(() => ({ foreignKeys: [] }))
            fkList = fkResult.foreignKeys || []
        }

        const tableNameMap: Record<string, string> = {}
        tables.forEach((t: any) => { tableNameMap[t.name.toUpperCase()] = t.name })
        const relatedTables: Record<string, string[]> = {}
        fkList.forEach((fkStr: string) => {
            const match = fkStr.match(/^"?([^".]+)"?\."?[^".]+"?\s*→\s*"?([^".]+)"?/)
            if (match) {
                const from = match[1].toUpperCase(); const to = match[2].toUpperCase()
                relatedTables[from] = relatedTables[from] || []; relatedTables[to] = relatedTables[to] || []
                if (!relatedTables[from].includes(to)) relatedTables[from].push(to)
                if (!relatedTables[to].includes(from)) relatedTables[to].push(from)
            }
        })
        return { tables, relatedTables, tableNameMap }
    }, [metabaseService])

    // -- ContextBar change handlers (no chat reset) --------------------------------

    const handleContextDbChange = useCallback(async (id: string, name: string) => {
        if (ds.selectedDatabase === Number(id)) return
        // Reset chat pulita — i vecchi box di selezione non hanno più senso
        resetMessages()
        initialMessageAdded.current = true
        cb.resetSession()
        updateDs({ selectedDatabase: Number(id), selectedTables: [], collectionId: null, allTables: [], generatedCards: [], currentStep: "table_selection" })
        updateContextLabels({ databaseName: name, tableNames: undefined, collectionName: undefined, collectionId: null })
        addAssistantMessage(`Database cambiato: **${name}**. Seleziona le tabelle:`)
        await cb.handleDatabaseSelection.current(id, name)
    }, [ds.selectedDatabase, updateDs, updateContextLabels, resetMessages, initialMessageAdded, addAssistantMessage, cb])

    const handleContextTablesChange = useCallback(async (selected: Array<{ id: string; name: string; schema: string }>) => {
        if (!selected.length) return
        const tablesWithFields = await Promise.all(
            selected.map(async (t) => {
                let fields: any[] = []
                try {
                    fields = await (metabaseService as any).getTableFields(t.id)
                } catch { fields = [] }
                return { ...t, fields, db_id: ds.selectedDatabase }
            })
        )
        updateDs({ selectedTables: tablesWithFields, generatedCards: [], currentStep: "ask_goal" })
        const tableNames = tablesWithFields.map((t) => t.name)
        updateContextLabels({ tableNames })
        cb.resetSession()

        // Reset chat: evita che vecchi box (selezione tabelle, gen mode precedente) restino visibili
        resetMessages()
        initialMessageAdded.current = true
        setInputVisible(false)

        const label = tableNames.length === 1 ? tableNames[0] : tableNames.join(", ")
        // Messaggio PRIMA del box — ordine: testo → azione
        addAssistantMessage(`Tabelle aggiornate: ${label}. Definisci il template della dashboard.`)
        setIsTemplateOpen(true)
    }, [ds.selectedDatabase, metabaseService, updateDs, updateContextLabels, resetMessages, initialMessageAdded, addAssistantMessage, cb, setInputVisible, setIsTemplateOpen])

    const handleContextCollectionChange = useCallback((id: string, name: string) => {
        // "root" è il sentinel per la collection radice (id: null in Metabase)
        const parsedId = id === "root" ? null : Number(id)
        updateDs({ collectionId: parsedId, currentStep: "ask_goal", generatedCards: [], generatedSql: "" })
        updateContextLabels({ collectionName: name, collectionId: parsedId })
        cb.resetSession()
        resetMessages()
        initialMessageAdded.current = true
        if (ds.selectedTables?.length > 0) {
            addAssistantMessage(`Collection aggiornata: **${name}**. Definisci il template della dashboard.`)
            setInputVisible(false)
            setIsTemplateOpen(true)
        } else {
            addAssistantMessage(`Collection aggiornata: **${name}**.`)
        }
    }, [ds.selectedTables, updateDs, updateContextLabels, resetMessages, initialMessageAdded, addAssistantMessage, setInputVisible, setIsTemplateOpen, cb])

    // -- Message routing ----------------------------------------------------------
    const processUserMessage = useCallback(async (message: string) => {
        switch (ds.currentStep) {

            case "dashboard_name_final": {
                const name = message.trim()
                if (!name) { addAssistantMessage("Per favore, inserisci un nome per la dashboard."); return }
                updateDs({ dashboardName: name, currentStep: "collection_selection" })
                cb.currentDashboardName.current = name
                // contextLabels è l'unica fonte di verità per la collection.
                // collectionId può essere null (= root collection) — è valido!
                // Come ultimo fallback usiamo dsRef.current che è sempre aggiornato.
                const collectionName = contextLabels.collectionName
                const collectionId = contextLabels.collectionId !== undefined
                    ? contextLabels.collectionId
                    : dsRef.current.collectionId

                if (collectionName) {
                    addAssistantMessage(`Perfetto! Creo **"${name}"** in **${collectionName}**.`)
                    setInputVisible(false)
                    await cb.handleCollectionSelection.current(
                        collectionId === null ? "root" : String(collectionId ?? "root"),
                        collectionName
                    )
                } else {
                    addAssistantMessage(`Perfetto, la dashboard si chiamerà **"${name}"**. Ora scegli dove salvarla.`)
                    setInputVisible(false)
                    await flow.showCollectionSelection()
                }
                break
            }

            case "ask_goal":
                addAssistantMessage("Definisci il template per creare la dashboard.")
                setIsTemplateOpen(true)
                setInputVisible(false)
                break

            default:
                addAssistantMessage("Hmm... mi sa che ho perso il filo! Riproviamo insieme?")
                setInputVisible(true)
        }
    }, [ds.currentStep, updateDs, addAssistantMessage, addAssistantComponent, removeMessage, flow, cb, contextLabels, setInputVisible, setIsTemplateOpen])

    // -- Send message -------------------------------------------------------------
    const handleSendMessage = useCallback(async () => {
        if (!input.trim() || loading) return
        const sanitized = sanitizeUserInput(input, MAX_INPUT_LENGTH)
        if (!sanitized) return
        addUserMessage(sanitized)
        setInput("")
        setLoading(true)
        try { await processUserMessage(sanitized) }
        catch { addAssistantMessage("Oh no, qualcosa è andato storto! Riproviamo?") }
        finally { setLoading(false) }
    }, [input, loading, addUserMessage, addAssistantMessage, processUserMessage])

    // -- Submit guard -------------------------------------------------------------
    useEffect(() => {
        const container = messagesContainerRef.current
        if (!container) return
        const handleSubmit = (e: Event) => e.preventDefault()
        container.addEventListener("submit", handleSubmit)
        return () => container.removeEventListener("submit", handleSubmit)
    }, [])

    // -- Nuova dashboard ----------------------------------------------------------
    const resetChat = useCallback(() => {
        resetMessages()
        resetKeepContext(ds, contextLabels)
        initialMessageAdded.current = true
        setInputVisible(false)
        setTemplateResetKey((k) => k + 1)
        cb.resetSession()

        const hasTables = ds.selectedTables?.length > 0
        const hasDb = !!ds.selectedDatabase

        if (hasTables) {
            updateDs({ currentStep: "ask_goal" })
            addAssistantMessage(
                `Nuova dashboard - ${contextLabels.tableNames?.join(", ") || ""}. Definisci il template della dashboard.`
            )
            setIsTemplateOpen(true)
        } else if (hasDb) {
            addAssistantMessage(`Nuova dashboard! Database: **${contextLabels.databaseName || "selezionato"}**. Seleziona le tabelle.`)
            updateDs({ currentStep: "table_selection" })
            cb.handleDatabaseSelection.current(String(ds.selectedDatabase), contextLabels.databaseName || "")
        } else {
            addAssistantMessage(INITIAL_MESSAGE)
            updateDs({ currentStep: "database_selection" })
            flow.showDatabaseSelection()
        }
    }, [resetMessages, resetKeepContext, ds, initialMessageAdded, addAssistantMessage, updateDs, updateAssistantComponent, flow, cb, contextLabels, setInputVisible, setIsTemplateOpen])

    // -- Reset completo -----------------------------------------------------------
    const fullReset = useCallback(() => {
        resetMessages()
        resetDs()
        initialMessageAdded.current = true
        setInputVisible(false)
        setTemplateResetKey((k) => k + 1)
        cb.resetSession()
        addAssistantMessage(INITIAL_MESSAGE)
        updateDs({ currentStep: "database_selection" })
        flow.showDatabaseSelection()
    }, [resetMessages, resetDs, initialMessageAdded, addAssistantMessage, updateDs, flow, cb])
    fullResetRef.current = fullReset

    // -- Render -------------------------------------------------------------------
    return (
        <div className="chat-container">
            {!hideContextBar && <ContextBar
                databaseName={contextLabels.databaseName}
                tableNames={contextLabels.tableNames}
                collectionName={contextLabels.collectionName}
                modelName={modelName}
                onOpenSettings={onOpenSettings}
                selectedDatabase={ds.selectedDatabase}
                allTables={ds.allTables}
                relatedTables={ds.foreignKeys}
                tableNameMap={ds.tableNameMap}
                loadDatabases={loadDatabases}
                loadTables={loadTables}
                loadCollections={loadCollections}
                onDatabaseChange={handleContextDbChange}
                onTablesChange={handleContextTablesChange}
                onCollectionChange={handleContextCollectionChange}
                onTableInfoClick={async (table) => {
                    let fields = table.fields || []
                    if (!fields.length) {
                        try { fields = await (metabaseService as any).getTableFields(String(table.id)) } catch { }
                    }
                    setTableInfoModal({ table, fields })
                }}
                hasModalOpen={!!tableInfoModal}
            />}

            <div className="messages-container" ref={messagesContainerRef}>
                <ChatMessages messages={messages} />
                <div ref={messagesEndRef} />
            </div>

            <TemplateEditorModal
                key={templateResetKey}
                open={isTemplateOpen}
                onClose={() => setIsTemplateOpen(false)}
                contextLabels={contextLabels}
                onSave={async (template) => {
                    setIsTemplateOpen(false)
                    updateDs({ autoTemplate: template, goal: template.generalGoal, currentStep: "auto_generation" })
                    setInputVisible(false)
                    await cb.generateAutomaticDashboard.current({ goal: template.generalGoal, template })
                }}
            />

            {tableInfoModal && (
                <TableInfoModal
                    table={tableInfoModal.table}
                    fields={tableInfoModal.fields}
                    relatedTables={
                        (ds.foreignKeys as Record<string, string[]>)?.[tableInfoModal.table.name?.toUpperCase()] || []
                    }
                    onClose={() => setTableInfoModal(null)}
                />
            )}

            {inputVisible && (
                <ChatComposer
                    value={input}
                    onChange={setInput}
                    onSend={handleSendMessage}
                    disabled={loading}
                    loading={loading}
                />
            )}

            <div className="bottom-toolbar">
                <button className="new-chat-btn" onClick={resetChat} type="button" title="Nuova dashboard mantenendo contesto">
                    <span className="new-chat-text">↩ Nuova dashboard</span>
                </button>
                {contextLabels.databaseName && (
                    <button className="new-chat-btn new-chat-btn--secondary" onClick={fullReset} type="button" title="Ricomincia da capo">
                        <span className="new-chat-text">⟳ Reset</span>
                    </button>
                )}
            </div>
        </div>
    )
}

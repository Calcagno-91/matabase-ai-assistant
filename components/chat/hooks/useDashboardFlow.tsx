"use client"
import React, { useCallback } from "react"
import type { MetabaseService } from "@/lib/services/metabase-service"
import type { AnalyticsService } from "@/lib/services/analytics-service"
import type { DashboardState, AutoTemplate } from "@/lib/types"
import { MAX_CARDS, DEFAULT_GOAL, PRIORITY_MAP } from "@/lib/constants"
import { buildAutoCardPrompt } from "@/lib/prompts/autoCardPrompt"

import { DatabaseSelection } from "../ui/DatabaseSelection"
import { CollectionSelection } from "../ui/CollectionSelection"
import { TableSelection } from "../ui/TableSelection"
import { LoadingMessage } from "../ui/Loadingmessage"
import type { StableCallbacks } from "./useStableCallbacks"

interface Deps {
    ds: DashboardState
    dsRef: React.MutableRefObject<DashboardState>
    metabaseService: AnalyticsService | MetabaseService
    callLLM: (prompt: string, platform?: string, systemPrompt?: string) => Promise<string>
    stripFences: (raw: string) => string
    resolveMongoPath: (field: any, allFields: any[]) => string
    addAssistantMessage: (content: string, id?: string) => void
    addAssistantComponent: (component: React.ReactNode, id?: string) => void
    updateAssistantComponent: (id: string, component: React.ReactNode) => void
    removeMessage: (id: string) => void
    updateDs: (patch: Partial<DashboardState>) => void
    setInputVisible: (v: boolean) => void
    setTableInfoModal: (v: { table: any; fields: any[] } | null) => void
    setIsTemplateOpen: (v: boolean) => void
    cb: StableCallbacks
    contextLabels: import("./useDashboardState").ContextLabels
    updateContextLabels: (labels: Partial<import("./useDashboardState").ContextLabels>) => void
}

export function useDashboardFlow(deps: Deps) {
    const {
        ds, dsRef, metabaseService,
        callLLM, stripFences, resolveMongoPath,
        addAssistantMessage, addAssistantComponent, updateAssistantComponent,
        removeMessage,
        updateDs, setInputVisible, setTableInfoModal, setIsTemplateOpen,
        cb, contextLabels, updateContextLabels,
    } = deps

    // -- buildTableDescriptions ---------------------------------------------------
    const buildTableDescriptions = useCallback(async (
        tables: any[], dbEngine: string, isMongo: boolean, dbId: number
    ) => {
        type CardinalityJob = { tableIndex: number; fieldIndex: number; tableName: string; fieldName: string }
        const jobs: CardinalityJob[] = []
        tables.forEach((table, tableIndex) => {
            if (!Array.isArray(table.fields)) return
            table.fields.forEach((field: any, fieldIndex: number) => {
                if (/^type\/Text/i.test(field.base_type ?? "")) {
                    jobs.push({ tableIndex, fieldIndex, tableName: table.name, fieldName: field.name })
                }
            })
        })
        const cardinalityResults = await Promise.allSettled(
            jobs.map(j => (metabaseService as any).estimateCardinality(dbId, j.tableName, j.fieldName))
        )
        const cardMap = new Map<string, number | null>()
        jobs.forEach((j, i) => {
            const r = cardinalityResults[i]
            cardMap.set(`${j.tableIndex}-${j.fieldIndex}`, r.status === "fulfilled" ? (r.value ?? null) : null)
        })
        let description = `Tipo di database: ${dbEngine}\n\nTabelle disponibili:\n\n`
        tables.forEach((table, tableIndex) => {
            // Per Mongo: usa solo il nome nudo (senza schema, senza virgolette extra)
            // Le virgolette extra causano confusione nel LLM che le copia nel campo "collection"
            const displayName = isMongo
                ? table.name
                : (table.schema ? `"${table.schema}"."${table.name}"` : `"${table.name}"`)
            description += `${isMongo ? "Collection" : "Tabella"}: "${displayName}"\nCampi:\n`
            if (Array.isArray(table.fields) && table.fields.length) {
                table.fields.forEach((field: any, fieldIndex: number) => {
                    const fieldType = field.base_type ?? "unknown"
                    const fullPath = isMongo ? resolveMongoPath(field, table.fields) : field.name
                    const card = cardMap.get(`${tableIndex}-${fieldIndex}`) ?? null
                    const cardExtra = card !== null && card > 25 && /^type\/Text/i.test(fieldType) ? `, alta cardinalita: ${card}` : ""
                    // PK/FK markers da Metabase.
                    const semType = field.semantic_type ?? ""
                    const pkMark = semType === "type/PK" ? " [PK]" : ""
                    const fkMark = semType === "type/FK" ? " [FK]" : ""
                    description += `- ${fullPath} (${fieldType}${cardExtra})${pkMark}${fkMark}\n`
                })
            } else {
                description += "- Nessun campo disponibile\n"
            }
            // Tabelle correlate via FK
            const related = (dsRef.current.foreignKeys as Record<string, string[]>)?.[table.name.toUpperCase()] || []
            if (related.length > 0) {
                description += `  Tabelle correlate: ${related.join(", ")}\n`
            }
            description += "\n"
        })
        return description
    }, [metabaseService, resolveMongoPath, dsRef])
    // -- showDatabaseSelection ----------------------------------------------------
    const showDatabaseSelection = useCallback(async () => {
        try {
            const databases = await (metabaseService as any).getDatabases()
            if (!databases || databases.length === 0) {
                addAssistantMessage("Non ho trovato database. Verifica che Metabase contenga database accessibili.")
                return
            }
            updateAssistantComponent(
                "database-selection",
                <DatabaseSelection
                    databases={databases}
                    onConfirm={(id, name) => cb.handleDatabaseSelection.current(id, name)}
                />
            )
        } catch {
            addAssistantMessage("Non sono riuscito a recuperare i database. Riprova più tardi.")
        }
    }, [metabaseService, addAssistantMessage, updateAssistantComponent, cb])

    // -- showCollectionSelection --------------------------------------------------
    const showCollectionSelection = useCallback(async () => {
        try {
            const collections = await (metabaseService as any).getCollections?.() ?? []
            updateAssistantComponent(
                "collection-selection",
                <CollectionSelection
                    collections={collections || []}
                    onConfirm={(id, name) => cb.handleCollectionSelection.current(id, name)}
                />
            )
        } catch {
            addAssistantMessage("Non sono riuscito a recuperare le collections. Riprova più tardi.")
        }
    }, [metabaseService, addAssistantMessage, updateAssistantComponent, cb])
    // -- askDashboardName ---------------------------------------------------------
    // Chiede il nome subito prima della scelta della collection.
    // Se la collection è già nel contesto, lo dice esplicitamente.
    const askDashboardName = useCallback(() => {
        updateDs({ currentStep: "dashboard_name_final" })
        setInputVisible(true)
        // contextLabels.collectionId/Name sopravvivono ai reset — fonte di verità
        const collName = contextLabels.collectionName
        // collectionId può essere null (root) — basta che il nome sia presente
        const hasCollection = !!collName
        addAssistantMessage(
            hasCollection
                ? `Ottimo! 🎉 Come vuoi chiamare la dashboard? (Verrà salvata in **${collName || "collection attiva"}**)`
                : "Ottimo! 🎉 Come vuoi chiamare la dashboard?"
        )
    }, [updateDs, setInputVisible, addAssistantMessage, contextLabels, cb])
    // -- generateAutomaticCards ---------------------------------------------------
    const generateAutomaticCards = useCallback(async (args?: { goal?: string; template?: AutoTemplate }) => {
        // Usa dsRef per leggere lo stato più fresco — evita stale closure dopo cambio tabelle
        const tablesWithFields = dsRef.current.selectedTables
        const dbId = dsRef.current.selectedDatabase!
        const hasCachedFk = dsRef.current.foreignKeys && Object.keys(dsRef.current.foreignKeys).length > 0
        const [databasesResult, fkResult] = await Promise.allSettled([
            (metabaseService as any).getDatabases(),
            hasCachedFk ? Promise.resolve(null) : (metabaseService as any).getForeignKeys(dbId),
        ])
        const databases = databasesResult.status === "fulfilled" ? databasesResult.value : []
        const dbRaw = databases.find((db: any) => db.id === dbId)
        const dbEngine = dbRaw?.engine || dbRaw?.backend || "sql"
        const isMongo = dbEngine === "mongo"
        const template = args?.template ?? dsRef.current.autoTemplate
        const templateCards = template?.cards || []
        const enabledCards = templateCards.filter((c) => c.enabled)
        const userGoal = template?.generalGoal?.trim() || args?.goal?.trim() || dsRef.current.goal?.trim() || DEFAULT_GOAL
        let foreignKeys: string[] = []
        if (!hasCachedFk && fkResult.status === "fulfilled" && fkResult.value) {
            foreignKeys = fkResult.value.foreignKeys || []
        }
        const tablesDescription = await buildTableDescriptions(tablesWithFields, dbEngine, isMongo, dbId)
        const hasTemplate = enabledCards.length > 0
        const allHaveViz = hasTemplate && enabledCards.every((c) => !!c.visualizationType)
        const collectionNames = isMongo
            ? (tablesWithFields as any[]).map((t: any) => t.name).filter(Boolean)
            : undefined
        const { system, user } = buildAutoCardPrompt({
            dbEngine, isMongo, tablesDescription, foreignKeys,
            userGoal, templateCards,
            includeVizGuidelines: !hasTemplate || !allHaveViz,
            collectionNames,
        })
        const aiResponse = await callLLM(user, "metabase", system)
        // Estrai JSON robusto: prova prima a trovare ```json ... ```, poi { ... }
        let parsed: any = null
        const fenceMatch = aiResponse.match(/```(?:json)?\s*([\s\S]*?)```/)
        const jsonMatch = aiResponse.match(/\{[\s\S]*\}/)
        const rawJson = fenceMatch?.[1]?.trim() || jsonMatch?.[0]
        if (!rawJson) throw new Error("Could not extract JSON from AI response")
        try {
            parsed = JSON.parse(rawJson)
        } catch {
            // Prova a trovare il JSON più completo (il primo { ... } potrebbe essere incompleto)
            const allMatches = [...aiResponse.matchAll(/\{[\s\S]*?\}/gm)]
            for (const m of allMatches.reverse()) {
                try { parsed = JSON.parse(m[0]); break } catch { }
            }
        }
        if (!parsed) throw new Error("Could not extract JSON from AI response")
        if (!parsed.cards?.length) throw new Error("Invalid LLM response: missing cards array")
        if (parsed.dashboardTitle) updateDs({ dashboardTitle: parsed.dashboardTitle })
        if (parsed.dashboardSubtitle) updateDs({ dashboardSubtitle: parsed.dashboardSubtitle })
        const cardSuggestions = [...parsed.cards].sort((a: any, b: any) =>
            (PRIORITY_MAP[a.priority] || 3) - (PRIORITY_MAP[b.priority] || 3)
        )
        const generatedCards: any[] = []
        for (const s of cardSuggestions) {
            if (!s.name || !s.visualizationType) continue
            const cardData: any = {
                name: s.name, visualizationType: s.visualizationType,
                priority: s.priority || "secondary", databaseId: dbId,
                dimensions: Array.isArray(s.dimensions) ? s.dimensions : [],
                metrics: Array.isArray(s.metrics) ? s.metrics : [],
            }
            const queryKey = `Query ${dbEngine}`
            if (isMongo) {
                const rawMongoQuery = s[queryKey] || s.mongoQuery
                if (rawMongoQuery) {
                    // Normalizza pipeline: il LLM a volte serializza l'array come stringa JSON
                    const normalizePipeline = (raw: any): any[] | null => {
                        if (Array.isArray(raw)) return raw
                        if (typeof raw === "string") {
                            try { const p = JSON.parse(raw.trim()); return Array.isArray(p) ? p : null } catch { return null }
                        }
                        return null
                    }

                    let pipeline: any = normalizePipeline(rawMongoQuery) ?? rawMongoQuery
                    let collection: string = s.collection || ""

                    // LLM ha embedded { collection, query } dentro la query stessa
                    if (!Array.isArray(rawMongoQuery) && rawMongoQuery?.query && rawMongoQuery?.collection) {
                        pipeline = normalizePipeline(rawMongoQuery.query) ?? rawMongoQuery.query
                        collection = rawMongoQuery.collection
                    }

                    // Rimuovi eventuali virgolette spurie che il LLM può aver copiato dalla description
                    // es: '"movies"' → 'movies'
                    collection = collection.replace(/^["']+|["']+$/g, "").trim()

                    // Valida: la collection restituita dal LLM deve essere tra quelle selezionate
                    const validNames = (tablesWithFields as any[]).map((t: any) => t.name)
                    if (collection && !validNames.includes(collection)) {
                        // Potrebbe essere un match parziale/case-insensitive
                        const matched = validNames.find((n: string) =>
                            n.toLowerCase() === collection.toLowerCase()
                        )
                        if (matched) {
                            collection = matched
                        } else {
                            console.warn(`[Mongo] collection LLM "${collection}" non valida per card "${s.name}", applico fallback`)
                            collection = ""
                        }
                    }

                    // Fallback garantito: non lasciare mai collection vuota
                    if (!collection) {
                        if (tablesWithFields.length === 1) {
                            collection = (tablesWithFields as any[])[0].name
                        } else {
                            // Cerca quale collection è referenziata nella pipeline
                            const pipelineStr = JSON.stringify(pipeline).toLowerCase()
                            const matched = (tablesWithFields as any[]).find((t: any) =>
                                pipelineStr.includes(t.name.toLowerCase())
                            )
                            collection = matched?.name || (tablesWithFields as any[])[0]?.name || ""
                        }
                        console.warn(`[Mongo] collection fallback applicato per card "${s.name}": "${collection}"`)
                    }

                    cardData.mongoQuery = pipeline
                    cardData.collection = collection
                    generatedCards.push(cardData)
                }
            } else {
                if (s[queryKey] || s.sqlQuery) {
                    cardData.sqlQuery = s[queryKey] || s.sqlQuery
                    generatedCards.push(cardData)
                }
            }
            if (generatedCards.length >= MAX_CARDS) break
        }
        return generatedCards
    }, [ds.selectedTables, ds.selectedDatabase, ds.autoTemplate, ds.goal, ds.foreignKeys, metabaseService, buildTableDescriptions, callLLM, updateDs])

    // -- generateAutomaticDashboard -----------------------------------------------
    const generateAutomaticDashboard = useCallback(async (args?: { goal?: string; template?: AutoTemplate }) => {
        if (ds.currentStep === "collection_selection" && ds.generatedCards?.length > 0) return
        if (ds.currentStep === "auto_generation" && !args?.goal) return
        try {
            const loadingId = "auto-gen-loading"
            updateAssistantComponent(loadingId, <LoadingMessage text="Sto analizzando le tabelle con l'intelligenza artificiale" />)
            const generatedCards = await generateAutomaticCards(args)
            removeMessage(loadingId)
            if (!generatedCards.length) throw new Error("Nessuna card generata")
            updateDs({ generatedCards })
            setInputVisible(false)
            // Nome dashboard prima della collection
            askDashboardName()
        } catch (error) {
            addAssistantMessage(`Errore durante la generazione automatica: ${error}`)
            setInputVisible(false)
        }
    }, [ds.currentStep, ds.generatedCards?.length, generateAutomaticCards, addAssistantMessage, removeMessage, updateAssistantComponent, updateDs, setInputVisible, askDashboardName])

    // -- handleDatabaseSelection --------------------------------------------------
    const handleDatabaseSelection = useCallback(async (dbId: string, dbName: string) => {
        try {
            updateDs({ selectedDatabase: Number(dbId), currentStep: "table_selection" })
            updateAssistantComponent(
                "db-confirm-message",
                <span>Database &ldquo;{dbName}&rdquo; selezionato! Ora seleziona le tabelle.</span>
            )
            let tables: any[] = []
            let fkList: any[] = []
            if ((metabaseService as any).getTablesWithFieldsAndForeignKeys) {
                const result = await (metabaseService as any).getTablesWithFieldsAndForeignKeys(Number(dbId))
                tables = result.tables
                fkList = result.foreignKeys || []
            } else {
                tables = await (metabaseService as any).getTables(Number(dbId))
                const fkResult = await (metabaseService as any).getForeignKeys(Number(dbId)).catch(() => ({ foreignKeys: [] }))
                fkList = fkResult.foreignKeys || []
            }
            const tableNameMap: Record<string, string> = {}
            const tableIdNameMap: Record<number, string> = {}
            tables.forEach((t: any) => {
                tableNameMap[t.name.toUpperCase()] = t.name
                tableIdNameMap[t.id] = t.name
            })
            const relatedTables: Record<string, string[]> = {}
            fkList.forEach((fkStr: string) => {
                const match = fkStr.match(/^"?([^".]+)"?\."?[^".]+"?\s*→\s*"?([^".]+)"?/)
                if (match) {
                    const from = match[1].toUpperCase()
                    const to = match[2].toUpperCase()
                    relatedTables[from] = relatedTables[from] || []
                    relatedTables[to] = relatedTables[to] || []
                    if (!relatedTables[from].includes(to)) relatedTables[from].push(to)
                    if (!relatedTables[to].includes(from)) relatedTables[to].push(from)
                }
            })
            tables.forEach((table: any) => {
                ; (table.fields || []).forEach((field: any) => {
                    if (field.semantic_type === "type/FK" && field.target?.table_id) {
                        const from = table.name.toUpperCase()
                        const targetId = field.target_table?.id || field.target?.table_id
                        const to = tableIdNameMap[targetId]?.toUpperCase() ?? null
                        if (from && to) {
                            relatedTables[from] = relatedTables[from] || []
                            relatedTables[to] = relatedTables[to] || []
                            if (!relatedTables[from].includes(to)) relatedTables[from].push(to)
                            if (!relatedTables[to].includes(from)) relatedTables[to].push(from)
                        }
                    }
                })
            })
            updateDs({ allTables: tables, foreignKeys: relatedTables, tableNameMap, tableIdNameMap })
            updateContextLabels({ databaseName: dbName })
            updateAssistantComponent(
                "table-selection",
                <TableSelection
                    tables={tables}
                    relatedTables={relatedTables}
                    tableNameMap={tableNameMap}
                    onConfirm={(selected) => cb.handleTableSelection.current(selected)}
                    onInfoClick={async (table) => {
                        let fields = table.fields || []
                        try {
                            if (!fields?.length) {
                                fields = await (metabaseService as any).getTableFields(String(table.id))
                            }
                        } catch { fields = table.fields || [] }
                        setTableInfoModal({ table, fields })
                    }}
                />
            )
        } catch {
            addAssistantMessage("Errore durante la selezione del database. Riprova.")
        }
    }, [metabaseService, addAssistantMessage, updateAssistantComponent, updateDs, updateContextLabels, setTableInfoModal, cb])

    // -- handleTableSelection -----------------------------------------------------
    const handleTableSelection = useCallback(async (
        selectedTablesInput: Array<{ id: string; name: string; schema: string }>
    ) => {
        if (!selectedTablesInput.length) { addAssistantMessage("Per favore, seleziona almeno una tabella!"); return }
        const tablesWithFields = await Promise.all(
            selectedTablesInput.map(async (t) => {
                let fields: any[] = []
                try {
                    fields = await (metabaseService as any).getTableFields(t.id)
                } catch { fields = [] }
                return { ...t, fields, db_id: ds.selectedDatabase }
            })
        )
        updateDs({ selectedTables: tablesWithFields, currentStep: "ask_goal" })
        const tableNames = tablesWithFields.map((t) => `${t.schema ? t.schema + "." : ""}${t.name}`).join(", ")
        updateContextLabels({ tableNames: tablesWithFields.map((t) => t.name) })
        updateAssistantComponent(
            "tables-confirm-message",
            <span>Tabelle selezionate: <strong>{tableNames}</strong>. Definisci il template della dashboard.</span>
        )
        setInputVisible(false)
        setIsTemplateOpen(true)
    }, [ds.selectedDatabase, metabaseService, addAssistantMessage, updateAssistantComponent, updateDs, updateContextLabels, setInputVisible, setIsTemplateOpen, cb])
    // -- handleCollectionSelection ------------------------------------------------
    const handleCollectionSelection = useCallback(async (collectionId: string, collectionName: string) => {
        // "root" è il sentinel per la collection radice (id: null in Metabase)
        const parsedId = collectionId === "root" ? null : Number(collectionId)
        updateDs({ collectionId: parsedId, currentStep: "card_creation" })
        updateContextLabels({ collectionName, collectionId: parsedId })
        const CREATING_ID = "creating-dashboard"
        updateAssistantComponent(
            CREATING_ID,
            <LoadingMessage
                text={<>Collection <strong>&ldquo;{collectionName}&rdquo;</strong> selezionata. Sto creando la dashboard</>}
            />
        )
        try {
            if (!dsRef.current.generatedCards?.length) {
                throw new Error("Nessuna card generata dal template.")
            }
            await cb.createDashboardWithMultipleCards.current(parsedId, cb.currentDashboardName.current, dsRef.current.dashboardTitle, dsRef.current.dashboardSubtitle)
        } catch (err: any) {
            console.error("Dashboard creation error:", err)
            const msg = err?.message || ""
            if (msg.includes("CSRF") || msg.includes("WTF_CSRF")) {
                addAssistantMessage("Errore di configurazione durante la creazione della dashboard.")
            } else {
                addAssistantMessage("Errore durante la creazione della dashboard. Riprova.")
            }
        } finally {
            removeMessage(CREATING_ID)
        }
    }, [ds.generatedCards, updateDs, updateContextLabels, updateAssistantComponent, addAssistantMessage, removeMessage, cb])

    return {
        showDatabaseSelection,
        showCollectionSelection,
        generateAutomaticCards,
        generateAutomaticDashboard,
        handleDatabaseSelection,
        handleTableSelection,
        handleCollectionSelection,
        askDashboardName,
    }
}

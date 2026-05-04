"use client"
import React, { useCallback, useEffect, useRef, useState } from "react"
import { CollectionSelection } from "./CollectionSelection"
import { DatabaseSelection } from "./DatabaseSelection"
import { TableSelection } from "./TableSelection"

interface ContextBarProps {
    databaseName?: string
    tableNames?: string[]
    collectionName?: string
    modelName?: string
    onOpenSettings?: () => void
    onModelChange?: (model: "openai" | "claude" | "ollama") => void
    loadDatabases: () => Promise<any[]>
    loadTables: (dbId: number) => Promise<{ tables: any[]; relatedTables: any; tableNameMap: any }>
    loadCollections: () => Promise<any[]>

    selectedDatabase?: number | null
    allTables?: any[]
    relatedTables?: any
    tableNameMap?: any

    onDatabaseChange: (id: string, name: string) => void
    onTablesChange: (selected: Array<{ id: string; name: string; schema: string }>) => void
    onCollectionChange: (id: string, name: string) => void
    onTableInfoClick: (table: any) => void
    hasModalOpen?: boolean
}

type PanelType = "database" | "tables" | "collection" | "model" | null

function Panel({ children, onClose, disableClickOutside }: { children: React.ReactNode; onClose: () => void; disableClickOutside?: boolean }) {
    const ref = useRef<HTMLDivElement>(null)
    const disabledRef = useRef(disableClickOutside)
    disabledRef.current = disableClickOutside

    useEffect(() => {
        function handleClick(e: MouseEvent) {
            if (disabledRef.current) return
            if (ref.current && !ref.current.contains(e.target as Node)) onClose()
        }
        document.addEventListener("mousedown", handleClick)
        return () => document.removeEventListener("mousedown", handleClick)
    }, [onClose])

    return (
        <div className="ctx-panel" ref={ref}>
            <button className="ctx-panel-close" type="button" onClick={onClose} aria-label="Chiudi">x</button>
            {children}
        </div>
    )
}

function Chip({
    icon, label, tooltip, active, onClick, canEdit,
}: {
    icon: string
    label: string
    tooltip?: string
    active: boolean
    onClick: () => void
    canEdit: boolean
}) {
    const [hovered, setHovered] = React.useState(false)
    const displayTooltip = tooltip || label

    return (
        <div className="context-chip-wrapper">
            <button
                type="button"
                className={`context-chip${active ? " context-chip--active" : ""}`}
                onClick={onClick}
                onMouseEnter={() => setHovered(true)}
                onMouseLeave={() => setHovered(false)}
            >
                <span className="context-chip-icon">{icon}</span>
                <span className="context-chip-value">{label}</span>
                {canEdit && <span className="context-chip-edit" aria-hidden="true">Modifica</span>}
            </button>
            {hovered && (
                <div className="context-chip-tooltip">
                    {displayTooltip}
                    {canEdit && <span className="context-chip-tooltip-hint">Clicca per modificare</span>}
                </div>
            )}
        </div>
    )
}

export function ContextBar({
    databaseName, tableNames, collectionName,
    modelName, onOpenSettings, onModelChange,
    loadDatabases, loadCollections,
    selectedDatabase, allTables, relatedTables, tableNameMap,
    onDatabaseChange, onTablesChange, onCollectionChange, onTableInfoClick, hasModalOpen,
}: ContextBarProps) {
    const [openPanel, setOpenPanel] = useState<PanelType>(null)
    const [databases, setDatabases] = useState<any[]>([])
    const [collections, setCollections] = useState<any[]>([])
    const [loadingPanel, setLoadingPanel] = useState(false)
    const [panelError, setPanelError] = useState<string | null>(null)

    const closePanel = useCallback(() => setOpenPanel(null), [])

    const openDb = useCallback(async () => {
        if (openPanel === "database") { closePanel(); return }
        setLoadingPanel(true)
        setPanelError(null)
        setOpenPanel("database")
        try {
            const dbs = await loadDatabases()
            setDatabases(dbs)
        } catch (err) {
            setDatabases([])
            setPanelError(err instanceof Error ? err.message : "Impossibile caricare i database")
        } finally {
            setLoadingPanel(false)
        }
    }, [openPanel, loadDatabases, closePanel])

    const openTables = useCallback(async () => {
        if (!selectedDatabase) return
        if (openPanel === "tables") { closePanel(); return }
        setOpenPanel("tables")
    }, [openPanel, selectedDatabase, closePanel])

    const openCollection = useCallback(async () => {
        if (openPanel === "collection") { closePanel(); return }
        setLoadingPanel(true)
        setPanelError(null)
        setOpenPanel("collection")
        try {
            const cols = await loadCollections()
            setCollections(cols)
        } catch (err) {
            setCollections([])
            setPanelError(err instanceof Error ? err.message : "Impossibile caricare le collection")
        } finally {
            setLoadingPanel(false)
        }
    }, [openPanel, loadCollections, closePanel])

    const openModel = useCallback(() => {
        if (!onModelChange) {
            onOpenSettings?.()
            return
        }
        if (openPanel === "model") { closePanel(); return }
        setOpenPanel("model")
    }, [openPanel, onModelChange, onOpenSettings, closePanel])

    const handleDbConfirm = useCallback((id: string, name: string) => {
        onDatabaseChange(id, name)
        closePanel()
    }, [onDatabaseChange, closePanel])

    const handleTablesConfirm = useCallback((selected: Array<{ id: string; name: string; schema: string }>) => {
        onTablesChange(selected)
        closePanel()
    }, [onTablesChange, closePanel])

    const handleCollectionConfirm = useCallback((id: string, name: string) => {
        onCollectionChange(id, name)
        closePanel()
    }, [onCollectionChange, closePanel])

    return (
        <div className="context-bar-wrapper">
            <div className="context-bar">
                <span className="context-bar-label">Ambito dati</span>
                <div className="context-bar-items">
                    <Chip
                        icon="Database"
                        label={databaseName || "Scegli database"}
                        tooltip={databaseName ? `Database: ${databaseName}` : "Seleziona il database"}
                        active={openPanel === "database"}
                        onClick={openDb}
                        canEdit={true}
                    />

                    <Chip
                        icon="Tabelle"
                        label={tableNames && tableNames.length > 0
                            ? (tableNames.length === 1 ? tableNames[0] : `${tableNames.length} tabelle`)
                            : "Scegli tabelle"}
                        tooltip={tableNames && tableNames.length > 0
                            ? (tableNames.length === 1 ? `Tabella: ${tableNames[0]}` : `Tabelle: ${tableNames.join(", ")}`)
                            : selectedDatabase ? "Seleziona le tabelle" : "Seleziona prima un database"}
                        active={openPanel === "tables"}
                        onClick={openTables}
                        canEdit={!!selectedDatabase}
                    />

                    <Chip
                        icon="Collection"
                        label={collectionName || "Our analytics"}
                        tooltip={`Collection: ${collectionName || "Our analytics"}`}
                        active={openPanel === "collection"}
                        onClick={openCollection}
                        canEdit={true}
                    />

                    {modelName && (
                        <Chip
                            icon="Modello"
                            label={modelName}
                            tooltip={`Modello AI: ${modelName}`}
                            active={openPanel === "model"}
                            onClick={openModel}
                            canEdit={!!onModelChange}
                        />
                    )}
                </div>
            </div>

            {openPanel === "database" && (
                <Panel onClose={closePanel} disableClickOutside={hasModalOpen}>
                    {loadingPanel
                        ? <div className="ctx-panel-loading">Caricamento database...</div>
                        : panelError
                            ? <div className="ctx-panel-loading">{panelError}</div>
                            : <DatabaseSelection databases={databases} onConfirm={handleDbConfirm} />
                    }
                </Panel>
            )}

            {openPanel === "tables" && allTables && allTables.length > 0 && (
                <Panel onClose={closePanel} disableClickOutside={hasModalOpen}>
                    <TableSelection
                        tables={allTables}
                        relatedTables={relatedTables || {}}
                        tableNameMap={tableNameMap || {}}
                        onConfirm={handleTablesConfirm}
                        onInfoClick={onTableInfoClick}
                    />
                </Panel>
            )}

            {openPanel === "collection" && (
                <Panel onClose={closePanel} disableClickOutside={hasModalOpen}>
                    {loadingPanel
                        ? <div className="ctx-panel-loading">Caricamento collections...</div>
                        : panelError
                            ? <div className="ctx-panel-loading">{panelError}</div>
                            : <CollectionSelection collections={collections} onConfirm={handleCollectionConfirm} />
                    }
                </Panel>
            )}

            {openPanel === "model" && (
                <Panel onClose={closePanel} disableClickOutside={hasModalOpen}>
                    <div className="model-picker-panel">
                        <div className="selection-title">Scegli modello AI</div>
                        <div className="selection-subtitle">Usato da Chat dati e Template dash.</div>
                        <div className="model-picker-options">
                            {[
                                { value: "openai", label: "OpenAI" },
                                { value: "claude", label: "Claude" },
                                { value: "ollama", label: "Ollama Cloud" },
                            ].map((item) => (
                                <button
                                    key={item.value}
                                    type="button"
                                    className={`model-picker-option${modelName === item.label || (modelName === "Ollama" && item.value === "ollama") ? " selected" : ""}`}
                                    onClick={() => {
                                        onModelChange?.(item.value as "openai" | "claude" | "ollama")
                                        closePanel()
                                    }}
                                >
                                    <span>{item.label}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                </Panel>
            )}
        </div>
    )
}

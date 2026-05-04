import { useState, useCallback } from "react"
import type { DashboardState } from "@/lib/types"

const INITIAL_STATE: DashboardState = {
    currentStep: "initial",
    dashboardId: null,
    dashboardName: "",
    collectionId: null,
    selectedDatabase: null,
    selectedTables: [],
    generatedSql: "",
    visualizationType: "table",
    question: "",
    goal: "",
    generatedCards: [],
    allTables: [],
    foreignKeys: [],
    tableNameMap: {},
    tableIdNameMap: {},
    dashboardTitle: "",
    dashboardSubtitle: "",
    autoTemplate: undefined,
}

function hasChanged<T extends Record<string, unknown>>(prev: T, partial: Partial<T>) {
    return Object.entries(partial).some(([key, value]) => prev[key as keyof T] !== value)
}

export type ContextLabels = {
    databaseName?: string
    tableNames?: string[]
    // Collection: unica fonte di verità — sopravvive a tutti i reset
    collectionName?: string
    collectionId?: number | null   // null = root collection di Metabase (valido!)
}

export function useDashboardState() {
    const [state, setState] = useState<DashboardState>(INITIAL_STATE)
    const [contextLabels, setContextLabels] = useState<ContextLabels>({})

    const update = useCallback((partial: Partial<DashboardState>) => {
        setState((prev) => (hasChanged(prev as unknown as Record<string, unknown>, partial as Record<string, unknown>)
            ? { ...prev, ...partial }
            : prev))
    }, [])

    const updateContextLabels = useCallback((labels: Partial<ContextLabels>) => {
        setContextLabels((prev) => (hasChanged(prev as Record<string, unknown>, labels as Record<string, unknown>)
            ? { ...prev, ...labels }
            : prev))
    }, [])

    // Full reset — azera tutto compreso i contextLabels
    const reset = useCallback(() => {
        setState(INITIAL_STATE)
        setContextLabels({})
    }, [])

    // Nuova dashboard — mantiene db/tabelle/collection e li sincronizza in contextLabels
    const resetKeepContext = useCallback((currentState: DashboardState, currentLabels: ContextLabels) => {
        setState({
            ...INITIAL_STATE,
            selectedDatabase: currentState.selectedDatabase,
            selectedTables: currentState.selectedTables,
            collectionId: currentState.collectionId,
            allTables: currentState.allTables,
            foreignKeys: currentState.foreignKeys,
            tableNameMap: currentState.tableNameMap,
            tableIdNameMap: currentState.tableIdNameMap,
            currentStep: "database_selection",
        })
        // Sincronizza collectionId dai labels (fonte di verità) o da ds come fallback
        setContextLabels({
            ...currentLabels,
            collectionId: currentLabels.collectionId !== undefined
                ? currentLabels.collectionId
                : currentState.collectionId,
        })
    }, [])

    return { state, update, reset, resetKeepContext, contextLabels, updateContextLabels }
}

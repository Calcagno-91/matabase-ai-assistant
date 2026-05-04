import { useRef } from "react"
import type { AutoTemplate } from "@/lib/types"

export function useStableCallbacks() {
    // -- Callback refs -------------------------------------------------------------
    const handleDatabaseSelection = useRef<(id: string, name: string) => Promise<void>>(async () => { })
    const handleCollectionSelection = useRef<(id: string, name: string) => Promise<void>>(async () => { })
    const handleTableSelection = useRef<(selected: Array<{ id: string; name: string; schema: string }>) => Promise<void>>(async () => { })
    const generateAutomaticDashboard = useRef<(args?: { goal?: string; template?: AutoTemplate }) => Promise<void>>(async () => { })
    const createDashboardWithMultipleCards = useRef<(collectionId: number | null, dashboardName?: string, dashboardTitle?: string, dashboardSubtitle?: string) => Promise<void>>(async () => { })

    // -- State refs ----------------------------------------------------------------
    const currentSql = useRef<string>("")
    const sqlMessageAdded = useRef<boolean>(false)
    const currentDashboardName = useRef<string>("")

    // Helper: reset di tutti i ref di sessione in un unico punto
    const resetSession = () => {
        currentSql.current = ""
        sqlMessageAdded.current = false
        currentDashboardName.current = ""
    }

    return {
        handleDatabaseSelection,
        handleCollectionSelection,
        handleTableSelection,
        generateAutomaticDashboard,
        createDashboardWithMultipleCards,
        currentSql,
        sqlMessageAdded,
        currentDashboardName,
        resetSession,
    }
}

export type StableCallbacks = ReturnType<typeof useStableCallbacks>

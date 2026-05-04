import React, { useCallback } from "react"
import type { MetabaseService } from "@/lib/services/metabase-service"
import type { AnalyticsService } from "@/lib/services/analytics-service"
import type { DashboardState } from "@/lib/types"
import { PRIORITY_MAP } from "@/lib/constants"
import { DashboardSuccessMessage } from "../ui/DashboardSuccessMessage"
import { LoadingMessage } from "../ui/Loadingmessage"

interface Deps {
    ds: DashboardState
    dsRef: React.MutableRefObject<DashboardState>
    metabaseService: AnalyticsService | MetabaseService
    callLLM: (prompt: string, platform?: string, systemPrompt?: string) => Promise<string>
    stripFences: (raw: string) => string
    addAssistantMessage: (content: string, id?: string) => void
    addAssistantComponent: (component: React.ReactNode, id?: string) => void
    updateAssistantComponent: (id: string, component: React.ReactNode) => void
    removeMessage: (id: string) => void
    updateDs: (patch: Partial<DashboardState>) => void
    setInputVisible: (v: boolean) => void
}

function normalizeGeneratedCard(cardData: any, dbEngine: string) {
    const formatted: Record<string, any> = {
        name: cardData.name,
        visualizationType: cardData.visualizationType || "table",
        dimensions: Array.isArray(cardData.dimensions) ? cardData.dimensions : [],
        metrics: Array.isArray(cardData.metrics) ? cardData.metrics : [],
    }

    if (dbEngine === "mongo") {
        formatted[`query ${dbEngine}`] = {
            query: cardData.mongoQuery,
            collection: cardData.collection,
        }
        formatted.collection = cardData.collection
        formatted.collectionName = cardData.collection
    } else {
        formatted[`query ${dbEngine}`] = cardData.sqlQuery
        formatted.sqlQuery = cardData.sqlQuery
    }

    return formatted
}

export function useDashboardCreation(deps: Deps) {
    const {
        dsRef,
        metabaseService,
        addAssistantMessage,
        addAssistantComponent,
        updateAssistantComponent,
        removeMessage,
        updateDs,
        setInputVisible,
    } = deps

    const createDashboardWithMultipleCards = useCallback(async (
        collectionId: number | null,
        dashboardName?: string,
        dashboardTitle?: string,
        dashboardSubtitle?: string,
    ) => {
        const svc = metabaseService as any
        const name = dashboardName || dsRef.current.dashboardName
        const title = dashboardTitle ?? dsRef.current.dashboardTitle ?? name
        const subtitle = dashboardSubtitle ?? dsRef.current.dashboardSubtitle ?? undefined
        const cards = [...(dsRef.current.generatedCards || [])].sort((a, b) =>
            (PRIORITY_MAP[a.priority || "secondary"] || 3) - (PRIORITY_MAP[b.priority || "secondary"] || 3)
        )

        if (!cards.length) {
            throw new Error("Nessuna card generata dal template.")
        }

        const loadingId = "creating-dashboard"
        const [dashboard, databases] = await Promise.all([
            svc.createDashboard(name, collectionId, title || dsRef.current.goal || undefined),
            svc.getDatabases(),
        ])

        if (dsRef.current.dashboardTitle) {
            try { await svc.addTextCardToDashboard(dashboard.id, dsRef.current.dashboardTitle, true) } catch { }
        }
        if (dsRef.current.dashboardSubtitle) {
            try { await svc.addTextCardToDashboard(dashboard.id, dsRef.current.dashboardSubtitle, false) } catch { }
        }

        const dbEngine = databases.find((db: any) => db.id === dsRef.current.selectedDatabase)?.engine || "h2"

        for (let i = 0; i < cards.length; i++) {
            const cardData = cards[i]
            updateAssistantComponent(
                loadingId,
                <LoadingMessage text={`Creo card ${i + 1} di ${cards.length}: "${cardData.name}"`} />,
            )

            try {
                const formatted = normalizeGeneratedCard(cardData, dbEngine)
                const card = await svc.createCard(
                    formatted,
                    cardData.databaseId ?? dsRef.current.selectedDatabase!,
                    collectionId,
                    {},
                )
                await svc.addCardToDashboard(dashboard.id, card.id, {}, cardData.priority)
            } catch (err: any) {
                const errMsg = err?.message || String(err)
                addAssistantMessage(`Errore nella card **"${cardData.name}"**: ${errMsg.slice(0, 250)}`)
            }
        }

        const dashboardUrl = dashboard.url || `${svc.getBaseUrl()}/dashboard/${dashboard.id}`
        removeMessage(loadingId)
        addAssistantComponent(
            <DashboardSuccessMessage
                dashboardName={name}
                dashboardUrl={dashboardUrl}
                dashboardTitle={title !== name ? title : undefined}
                dashboardSubtitle={subtitle || undefined}
                cards={cards}
            />,
        )
        updateDs({ dashboardId: dashboard.id, currentStep: "dashboard_complete" })
        setInputVisible(false)
    }, [
        dsRef,
        metabaseService,
        addAssistantMessage,
        addAssistantComponent,
        updateAssistantComponent,
        removeMessage,
        updateDs,
        setInputVisible,
    ])

    return { createDashboardWithMultipleCards }
}

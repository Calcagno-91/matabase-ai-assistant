import type { ReactNode } from "react"

export interface ChatMessage {
    role: "user" | "assistant"
    content: string
    timestamp: Date
    id?: string
    /**
     * Componente React opzionale. Se presente, ChatMessages lo renderizza
     * direttamente invece di usare dangerouslySetInnerHTML su `content`.
     * Usato dai componenti ui/ (DatabaseSelection, TableSelection, ecc.)
     */
    component?: ReactNode
}

export type CardPriority = "main" | "secondary" | "support"
export type VisualizationType =
    | "table" | "line" | "bar" | "pie" | "scalar" | "area"
    | "scatter" | "map" | "funnel" | "waterfall" | "combo"
    | "smartscalar" | "row"

export interface AutoTemplateCard {
    enabled: boolean
    priority: CardPriority
    visualizationType?: VisualizationType
    subGoal?: string
}

export interface AutoTemplate {
    generalGoal: string
    cards: AutoTemplateCard[]
}

export interface GeneratedCard {
    name: string
    visualizationType: VisualizationType
    priority: CardPriority
    databaseId: number
    dimensions: string[]
    metrics: string[]
    sqlQuery?: string
    mongoQuery?: any
    collection?: string
}

export interface DashboardState {
    currentStep: string
    dashboardId: number | null
    dashboardName: string
    collectionId: number | null
    selectedDatabase: number | null
    selectedTables: any[]
    generatedSql: string
    visualizationType: VisualizationType
    question: string
    goal: string
    generatedCards: GeneratedCard[]
    allTables: any[]
    foreignKeys: any
    tableNameMap: Record<string, string>
    tableIdNameMap: Record<number, string>
    dashboardTitle: string
    dashboardSubtitle: string
    autoTemplate?: AutoTemplate
}

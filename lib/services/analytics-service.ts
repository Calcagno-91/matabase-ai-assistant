/**
 * AnalyticsService — interfaccia usata dal flusso Metabase.
 */

export type PlatformType = "metabase"

export interface Database {
    id: number
    name: string
    engine: string   // "postgres", "mongo", "mysql", "bigquery", ecc.
}

export interface TableField {
    id?: number | string
    name: string
    base_type: string
    display_name?: string
    parent_id?: number | string | null
    semantic_type?: string   // "type/PK" | "type/FK" | undefined
}

export interface Table {
    id: number | string
    name: string
    schema?: string
    fields?: TableField[]
    db_id?: number
}

export interface Folder {
    id: number | null
    name: string
    slug?: string
}

export interface CardData {
    name: string
    visualizationType: string
    dimensions: string[]
    metrics: string[]
    sqlQuery?: string
    mongoQuery?: any
    collection?: string
    collectionName?: string   // alias
    databaseId?: number
    priority?: "main" | "secondary" | "support" | null
}

export interface CreatedCard {
    id: number
    name: string
}

export interface CreatedDashboard {
    id: number
    name: string
    url: string
}

export interface QueryResult {
    data: { rows: any[][] } | any[]
    columns?: string[]
    error?: string
}

export interface ForeignKeyResult {
    foreignKeys: string[]
    relatedTables: Record<string, Set<string>>
}

// ---- Interfaccia principale ------------------------------------------------

export interface AnalyticsService {
    readonly platform: PlatformType

    // -- Autenticazione
    getBaseUrl(): string
    getCurrentUser(): Promise<{ id: number; username?: string; email?: string }>

    // -- Datasource / Database
    getDatabases(): Promise<Database[]>

    // -- Tabelle / Collections (Mongo)
    getTables(databaseId: number): Promise<Table[]>
    getTableFields(tableId: number | string, tableName?: string, schema?: string): Promise<TableField[]>
    getForeignKeys(databaseId: number): Promise<ForeignKeyResult>

    // -- Collections / Folders (dove salvare la dashboard)
    getFolders(): Promise<Folder[]>
    supportsCollections(): boolean

    // -- Query
    runSqlQuery(query: any, databaseId: number, collectionName?: string): Promise<QueryResult>
    estimateCardinality(databaseId: number, tableName: string, columnName: string): Promise<number | null>
    getEngineById(databaseId: number): Promise<string>

    // -- Dashboard
    createDashboard(name: string, folderId: number | null, description?: string): Promise<CreatedDashboard>

    // -- Card / Chart
    createCard(card: CardData, databaseId: number, folderId: number | null, vizSettings: any): Promise<CreatedCard>
    addCardToDashboard(dashboardId: number, cardId: number, vizSettings: any, priority?: "main" | "secondary" | "support" | null): Promise<void>
    addTextCardToDashboard(dashboardId: number, text: string, isTitle?: boolean): Promise<void>

    // -- Finalizzazione dashboard
    finalizeDashboard(dashboardId: number, cardIds: number[], title: string, subtitle?: string): Promise<void>

    // -- Utilities
    formatErrorForLLM(err: any, maxLength?: number): string
}

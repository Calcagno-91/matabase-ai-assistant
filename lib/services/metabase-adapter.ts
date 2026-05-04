/**
 * MetabaseAdapter — adatta MetabaseService all'interfaccia AnalyticsService
 * Nessuna logica nuova — puro wrapping con traduzione dei tipi.
 */
import { MetabaseService } from "./metabase-service"
import type {
    AnalyticsService, PlatformType, Database, Table, TableField,
    Folder, CardData, CreatedCard, CreatedDashboard, QueryResult, ForeignKeyResult,
} from "./analytics-service"

export class MetabaseAdapter implements AnalyticsService {
    readonly platform: PlatformType = "metabase"
    private svc: MetabaseService

    constructor(metabaseService: MetabaseService) {
        this.svc = metabaseService
    }

    getBaseUrl() { return this.svc.getBaseUrl() }

    async getCurrentUser() {
        const u = await this.svc.getCurrentUser()
        return { id: u.id, username: u.common_name, email: u.email }
    }

    async getDatabases(): Promise<Database[]> {
        const dbs = await this.svc.getDatabases()
        return dbs.map((db: any) => ({ id: db.id, name: db.name, engine: db.engine }))
    }

    async getTables(databaseId: number): Promise<Table[]> {
        const result = await this.svc.getTablesWithFieldsAndForeignKeys(databaseId)
        return (result.tables || []).map((t: any) => ({
            id: t.id,
            name: t.name,
            schema: t.schema,
            fields: t.fields,
            db_id: databaseId,
        }))
    }

    async getTableFields(tableId: number | string): Promise<TableField[]> {
        const fields = await this.svc.getTableFields(tableId as number)
        return fields.map((f: any) => ({
            id: f.id,
            name: f.name,
            base_type: f.base_type,
            display_name: f.display_name,
            parent_id: f.parent_id ?? null,
        }))
    }

    async getForeignKeys(databaseId: number): Promise<ForeignKeyResult> {
        return this.svc.getForeignKeys(databaseId)
    }

    async getFolders(): Promise<Folder[]> {
        const cols = await this.svc.getCollections()
        return (cols || []).map((c: any) => ({
            id: c.id,  // può essere null per la root
            name: c.name,
            slug: c.slug,
        }))
    }

    // Esposto direttamente per showCollectionSelection in useDashboardFlow
    async getCollections() {
        return this.svc.getCollections()
    }

    supportsCollections() { return true }

    async runSqlQuery(query: any, databaseId: number, collectionName = ""): Promise<QueryResult> {
        const res = await this.svc.runSqlQuery(query, databaseId, collectionName)
        return res
    }

    async estimateCardinality(databaseId: number, tableName: string, columnName: string): Promise<number | null> {
        return this.svc.estimateCardinality(databaseId, tableName, columnName)
    }

    async getEngineById(databaseId: number): Promise<string> {
        return this.svc.getEngineById(databaseId)
    }

    async createDashboard(name: string, folderId: number | null, description?: string): Promise<CreatedDashboard> {
        const d = await this.svc.createDashboard(name, folderId, description)
        return {
            id: d.id,
            name: d.name,
            url: `${this.svc.getBaseUrl()}/dashboard/${d.id}`,
        }
    }

    async createCard(card: CardData, databaseId: number, folderId: number | null, vizSettings: any): Promise<CreatedCard> {
        const created = await this.svc.createCard(card, databaseId, folderId, vizSettings)
        return { id: created.id, name: created.name }
    }

    async addCardToDashboard(dashboardId: number, cardId: number, vizSettings: any, priority?: "main" | "secondary" | "support" | null): Promise<void> {
        await this.svc.addCardToDashboard(dashboardId, cardId, vizSettings, priority)
    }

    async addTextCardToDashboard(dashboardId: number, text: string, isTitle = false): Promise<void> {
        await this.svc.addTextCardToDashboard(dashboardId, text, isTitle)
    }

    async finalizeDashboard(_dashboardId: number, _cardIds: number[], _title: string, _subtitle?: string): Promise<void> {
        // Metabase non richiede finalizzazione esplicita
    }

    formatErrorForLLM(err: any, maxLength = 900): string {
        return this.svc.formatErrorForLLM(err, maxLength)
    }
}

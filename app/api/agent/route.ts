/**
 * /api/agent — Agent loop conversazionale con context-injection.
 *
 * Flusso:
 *  1. Riceve messages, databaseId, collectionId, tableIds
 *  2. Al primo turno (apiHistory vuota), il backend:
 *     a. carica metadata DB+tabelle scelte via MetabaseService
 *     b. costruisce un blocco <context> e lo inietta come PRIMO user message
 *     c. iniezione precede il vero primo messaggio dell'utente
 *  3. Chiama Claude con i tool MCP+locali abilitati
 *  4. Cicla sulle tool_use finché Claude non risponde con solo testo
 *  5. defaults applicati: se Claude omette database_id/collection_id nei tool
 *     args, usiamo quelli del contesto.
 */

import { type NextRequest, NextResponse } from "next/server"
import { cookies } from "next/headers"
import { requireMetabaseSessionInProd } from "@/lib/utils/api-auth-guard"
import { getMetabaseAuthContext } from "@/lib/utils/metabase-auth"
import {
    ALL_TOOLS,
    MCP_TOOL_REAL_NAME,
    isLocalTool,
    isMcpTool,
    type AnthropicToolDef,
} from "@/lib/services/agent-tools"
import { getSystemPrompt } from "@/lib/services/agent-prompts"
import {
    MetabaseMcpClient,
    McpAuthError,
    getMetabaseMcpClient,
} from "@/lib/services/mcp-client"
import { MetabaseServerService } from "@/lib/services/metabase-server-service"

// ----------------------------------------------------------------------------
// Tipi
// ----------------------------------------------------------------------------

interface TextBlock {
    type: "text"
    text: string
}
interface ToolUseBlock {
    type: "tool_use"
    id: string
    name: string
    input: Record<string, unknown>
}
interface ToolResultBlock {
    type: "tool_result"
    tool_use_id: string
    content: string | TextBlock[]
    is_error?: boolean
}
type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock

interface AnthropicMessage {
    role: "user" | "assistant"
    content: string | ContentBlock[]
}

interface AnthropicResponse {
    id: string
    role: "assistant"
    content: ContentBlock[]
    stop_reason: "end_turn" | "tool_use" | "max_tokens" | "stop_sequence"
    usage?: { input_tokens: number; output_tokens: number }
    error?: { message?: string; type?: string }
}

type AgentProvider = "claude" | "openai" | "ollama"

type OpenAIChatMessage =
    | { role: "system" | "user" | "assistant"; content: string | null; tool_calls?: OpenAIToolCall[] }
    | { role: "tool"; tool_call_id: string; content: string }

interface OpenAIToolCall {
    id: string
    type: "function"
    function: {
        name: string
        arguments: string
    }
}

interface OpenAIChatResponse {
    choices?: Array<{
        message?: {
            content?: string | null
            tool_calls?: OpenAIToolCall[]
        }
        finish_reason?: string
    }>
    error?: { message?: string }
}

interface OllamaChatResponse {
    message?: {
        content?: string
        tool_calls?: Array<{
            function?: {
                name?: string
                arguments?: Record<string, unknown> | string
            }
        }>
    }
    error?: string
}

interface AgentContext {
    databaseId: number
    databaseName: string
    databaseEngine: string
    collectionId: number | null
    collectionName: string
    activeDashboardId?: number
    activeDashboardName?: string
    tables: Array<{
        id: number
        name: string
        display_name?: string
        fields: Array<{
            id: number
            name: string
            base_type: string
            parent_id?: number | null
            semantic_type?: string | null
            target?: { table_id?: number; name?: string } | null
            cardinality?: number | null
        }>
    }>
    foreignKeys: string[]
}

type AgentEvent =
    | { type: "card_created"; card_id: number; name: string; url?: string }
    | { type: "dashboard_created"; dashboard_id: number; name: string; url?: string }
    | { type: "dashboard_updated"; dashboard_id: number; message: string; url?: string }
    | { type: "viz_updated"; card_id: number; visualization_type: string }
    | { type: "tool_error"; tool: string; message: string }

// ----------------------------------------------------------------------------
// Caricamento contesto iniziale
// ----------------------------------------------------------------------------

/**
 * Costruisce il context object caricando metadata da Metabase.
 * Limitato alle tabelle scelte dall'utente per non saturare il prompt.
 */
async function buildContext(
    metabase: MetabaseServerService,
    databaseId: number,
    collectionId: number | null,
    tableIds: number[],
): Promise<AgentContext> {
    // Le 3 chiamate iniziali sono indipendenti tra loro: parallelizziamo per
    // ridurre la latenza totale a max(t_db, t_collections, t_tables) invece
    // di t_db + t_collections + t_tables.
    const [dbResult, collectionsResult, tablesResult] = await Promise.all([
        metabase.getDatabaseById(databaseId),
        collectionId !== null
            ? metabase.getCollections().catch(() => null)
            : Promise.resolve(null),
        metabase.getTablesWithFieldsAndForeignKeys(databaseId, tableIds),
    ])

    const db = dbResult
    const databaseName = db?.name || `db-${databaseId}`
    const databaseEngine = db?.engine || "unknown"

    let collectionName = "Our analytics"
    if (collectionId !== null && Array.isArray(collectionsResult)) {
        const found = collectionsResult.find((c: any) => c.id === collectionId)
        if (found) collectionName = found.name
    }

    const { tables, foreignKeys } = tablesResult

    const normalizedTables = tables.map((t: any) => ({
        id: t.id,
        name: t.name,
        display_name: t.display_name,
        fields: (t.fields || []).map((f: any) => ({
            id: f.id,
            name: f.name,
            base_type: f.base_type || "unknown",
            parent_id: f.parent_id ?? null,
            semantic_type: f.semantic_type ?? null,
            target: f.target ?? null,
            cardinality: null,
        })),
    }))

    if (databaseEngine === "mongo") {
        const jobs: Array<{ tableIndex: number; fieldIndex: number; tableName: string; fieldName: string }> = []
        normalizedTables.forEach((table: AgentContext["tables"][number], tableIndex: number) => {
            table.fields.forEach((field, fieldIndex: number) => {
                if (/^type\/Text/i.test(field.base_type || "")) {
                    const fullPath = resolveMongoFieldPath(field, table.fields)
                    jobs.push({ tableIndex, fieldIndex, tableName: table.name, fieldName: fullPath })
                }
            })
        })
        const cardinalities = await Promise.allSettled(
            jobs.map((job) => metabase.estimateCardinality(databaseId, job.tableName, job.fieldName)),
        )
        jobs.forEach((job, index) => {
            const result = cardinalities[index]
            normalizedTables[job.tableIndex].fields[job.fieldIndex].cardinality =
                result.status === "fulfilled" ? result.value ?? null : null
        })
    }

    return {
        databaseId,
        databaseName,
        databaseEngine,
        collectionId,
        collectionName,
        tables: normalizedTables,
        foreignKeys: foreignKeys || [],
    }
}

function resolveMongoFieldPath(
    field: { id: number; name: string; base_type: string; parent_id?: number | null },
    allFields: Array<{ id: number; name: string; base_type: string; parent_id?: number | null }>,
): string {
    const idToField = new Map(allFields.map((f) => [f.id, f]))
    let path = field.name
    let current = field
    while (current.parent_id && idToField.has(current.parent_id)) {
        current = idToField.get(current.parent_id)!
        if (current.base_type === "type/Dictionary") path = `${current.name}.${path}`
        else break
    }
    return path
}

function getContextFields(
    table: AgentContext["tables"][number],
    databaseEngine: string,
): AgentContext["tables"][number]["fields"] {
    if (databaseEngine !== "mongo") return table.fields
    return table.fields
}

/**
 * Serializza il contesto come testo human-readable per Claude.
 * Compatto ma informativo: nome tabelle + colonne principali + FK.
 *
 * Limita campi a 30 per tabella per evitare prompt esagerati su tabelle con
 * 200+ colonne (raro ma possibile su warehouse complessi).
 */
function serializeContext(ctx: AgentContext): string {
    const isMongo = ctx.databaseEngine === "mongo"
    const tablesBlock = ctx.tables
        .map((t) => {
            const serializableFields = getContextFields(t, ctx.databaseEngine)
            if (isMongo) {
                const fieldList = serializableFields
                    .map((f) => {
                        const name = resolveMongoFieldPath(f, t.fields)
                        const cardinality =
                            f.cardinality !== null &&
                                f.cardinality !== undefined &&
                                f.cardinality > 25 &&
                                /^type\/Text/i.test(f.base_type)
                                ? `, alta cardinalita: ${f.cardinality}`
                                : ""
                        const pkMark = f.semantic_type === "type/PK" ? " [PK]" : ""
                        const fkMark = f.semantic_type === "type/FK" ? " [FK]" : ""
                        return `- ${name} [field_id=${f.id}] (${f.base_type}${cardinality})${pkMark}${fkMark}`
                    })
                    .join("\n")
                return `Collection: "${t.name}" [table_id=${t.id}]\nCampi:\n${fieldList || "- Nessun campo disponibile"}`
            }
            const fields = serializableFields.slice(0, 30)
            const fieldList = fields
                .map((f) => {
                    const name = ctx.databaseEngine === "mongo" ? resolveMongoFieldPath(f, t.fields) : f.name
                    return `${name} [field_id=${f.id}] (${f.base_type.replace("type/", "")})`
                })
                .join(", ")
            const truncated =
                serializableFields.length > 30 ? ` … +${serializableFields.length - 30} altri campi` : ""
            return `  • ${t.name}${t.display_name && t.display_name !== t.name ? ` ("${t.display_name}")` : ""} [id=${t.id}]
    Campi: ${fieldList}${truncated}`
        })
        .join("\n")

    const fkBlock = ctx.foreignKeys.length
        ? ctx.foreignKeys.map((fk) => `  • ${fk}`).join("\n")
        : "  (nessuna foreign key conosciuta)"
    const mongoIntro = isMongo ? `Tipo di database: ${ctx.databaseEngine}\n\nTabelle disponibili:\n\n` : ""
    const mongoCollections = isMongo
        ? `\nCollection disponibili: ${ctx.tables.map((table) => `"${table.name}"`).join(", ")}`
        : ""

    return `<context>
Database: "${ctx.databaseName}" (id=${ctx.databaseId}, engine=${ctx.databaseEngine})
Collection di salvataggio default: "${ctx.collectionName}" (id=${ctx.collectionId === null ? "root" : ctx.collectionId})
Dashboard attiva corrente: ${ctx.activeDashboardId ? `"${ctx.activeDashboardName || `dashboard-${ctx.activeDashboardId}`}" (id=${ctx.activeDashboardId})` : "(nessuna)"}

Tabelle pre-selezionate dall'utente (${ctx.tables.length}):
${mongoIntro}
${tablesBlock}
${mongoCollections}

Foreign keys note:
${fkBlock}

Quando salvi card o dashboard, usa gli ID di database e collection sopra come default.
Quando esegui query MCP, usa SEMPRE table_id delle tabelle sopra: per Mongo la collection "movies" e anche una tabella Metabase con table_id. Non chiedere mai l'ID della collection Mongo se table_id e presente.
Quando salvi card native Mongo, usa il nome collection sorgente da "Collection disponibili" nel campo collection; questo e diverso dalla collection di salvataggio Metabase.
Per modifiche successive a dashboard/card, usa la Dashboard attiva corrente come target se l'utente non indica esplicitamente un'altra dashboard. L'ultima dashboard creata sostituisce ogni ID dashboard citato in turni precedenti.
</context>

Sono pronto. Cosa vuoi esplorare?`
}

// ----------------------------------------------------------------------------
// Tool dispatcher
// ----------------------------------------------------------------------------

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value)
}

function numberFromUnknown(value: unknown): number | null {
    if (typeof value === "number" && Number.isFinite(value)) return value
    if (typeof value === "string" && value.trim() !== "") {
        const parsed = Number(value)
        return Number.isFinite(parsed) ? parsed : null
    }
    return null
}

function findLatestDashboardEvent(messages: AnthropicMessage[]): { id: number; name?: string } | null {
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i]
        const blocks = Array.isArray(message.content) ? message.content : []
        for (let j = blocks.length - 1; j >= 0; j--) {
            const block = blocks[j]
            if (!isPlainRecord(block) || block.type !== "tool_result") continue
            const content = typeof block.content === "string" ? block.content : ""
            const dashCreated = content.match(/Dashboard\s+"([^"]+)"\s+creata/i)
            const idMatch = content.match(/dashboard(?:\s|=| id=)(\d+)/i)
            if (dashCreated && idMatch) return { id: Number(idMatch[1]), name: dashCreated[1] }
            const generic = content.match(/Dashboard\s+"([^"]+)"\s+creata[\s\S]*?id=(\d+)/i)
            if (generic) return { id: Number(generic[2]), name: generic[1] }
        }
    }
    return null
}

function findTableId(ctx: AgentContext, value: unknown): number | null {
    const direct = numberFromUnknown(value)
    if (direct !== null) return direct
    if (typeof value !== "string") return null

    const normalized = value.trim().toLowerCase()
    const table = ctx.tables.find(
        (t) =>
            t.name.toLowerCase() === normalized ||
            (t.display_name || "").toLowerCase() === normalized,
    )
    return table?.id ?? null
}

function normalizeFieldRef(value: unknown): unknown {
    if (Array.isArray(value)) return value
    const direct = numberFromUnknown(value)
    if (direct !== null) return ["field", direct]
    if (isPlainRecord(value)) {
        const fieldId = numberFromUnknown(value.field_id ?? value.id)
        if (fieldId !== null) return ["field", fieldId]
        if (typeof value.name === "string") return ["field", value.name]
    }
    return value
}

function findFieldId(
    ctx: AgentContext,
    tableId: number | null,
    fieldNameOrId: unknown,
): number | null {
    const direct = numberFromUnknown(fieldNameOrId)
    if (direct !== null) return direct
    if (typeof fieldNameOrId !== "string") return null
    const normalized = fieldNameOrId.trim().toLowerCase()
    const tables = tableId !== null ? ctx.tables.filter((table) => table.id === tableId) : ctx.tables
    for (const table of tables) {
        const field = table.fields.find((f) => {
            const name = f.name.toLowerCase()
            const path = ctx.databaseEngine === "mongo" ? resolveMongoFieldPath(f, table.fields).toLowerCase() : name
            return name === normalized || path === normalized
        })
        if (field) return field.id
    }
    return null
}

function normalizeSource(input: Record<string, unknown>, ctx: AgentContext): Record<string, unknown> | null {
    const source = input.source

    if (isPlainRecord(source)) {
        const sourceType = typeof source.type === "string" ? source.type : undefined
        const tableId = findTableId(ctx, source.id ?? source.table_id ?? source.table ?? source.name)
        if (sourceType === "metric") {
            const metricId = numberFromUnknown(source.id ?? source.metric_id)
            return metricId !== null ? { type: "metric", metric_id: metricId } : source
        }
        if (tableId !== null) return { type: "table", table_id: tableId }
        return source
    }

    const tableId = findTableId(ctx, input.table_id ?? input.table ?? input.table_name ?? source)
    if (tableId !== null) return { type: "table", table_id: tableId }

    const metricId = numberFromUnknown(input.metric_id)
    if (metricId !== null) return { type: "metric", metric_id: metricId }

    if (ctx.tables.length === 1) return { type: "table", table_id: ctx.tables[0].id }
    return null
}

function normalizeAggregate(value: unknown): unknown[] | null {
    if (typeof value === "string") return ["aggregate", [value]]

    if (Array.isArray(value)) {
        if (value[0] === "aggregate") return value
        const op = typeof value[0] === "string" ? value[0] : "count"
        if (op === "count") return ["aggregate", ["count"]]
        return ["aggregate", [op, normalizeFieldRef(value[1])]]
    }

    if (isPlainRecord(value)) {
        const op = String(value.function ?? value.operation ?? value.type ?? value.operator ?? value.aggregation ?? "count")
        if (op === "count") return ["aggregate", ["count"]]
        return ["aggregate", [op, normalizeFieldRef(value.field_id ?? value.field ?? value.id)]]
    }

    return null
}

function normalizeBreakout(value: unknown): unknown[] {
    if (Array.isArray(value) && value[0] === "breakout") return value
    if (isPlainRecord(value)) {
        return [
            "breakout",
            {
                field: normalizeFieldRef(value.field_id ?? value.field ?? value.id),
                ...(typeof value.temporal_unit === "string" ? { temporal_unit: value.temporal_unit } : {}),
            },
        ]
    }
    return ["breakout", normalizeFieldRef(value)]
}

function errorDetails(err: unknown): string {
    if (!(err instanceof Error)) return String(err)
    const body = (err as any).bodyText
    if (typeof body === "string" && body.trim()) {
        return `${err.message}: ${body.replace(/\s+/g, " ").slice(0, 700)}`
    }
    return err.message
}

function userSafeError(err: unknown): string {
    const msg = errorDetails(err)
    if (/Metabase API error:\s*500/i.test(msg)) {
        return "Metabase ha rifiutato la query durante la validazione. La rimando al modello per correggerla."
    }
    return msg.replace(/\{[\s\S]*$/g, "").replace(/\s+/g, " ").trim().slice(0, 220)
}

function cleanAgentSql(sql: string): string {
    const aliasMap: Record<string, string> = {
        month: "period_label",
        year: "year_label",
        date: "date_label",
        count: "record_count",
        order: "order_label",
        group: "group_label",
        user: "user_label",
    }
    let cleaned = sql
        .replace(/```(?:sql)?/gi, "")
        .replace(/```/g, "")
        .trim()
        .replace(/;+$/g, "")

    // Per ogni alias riservato cerchiamo:
    //   - dichiarazioni `AS month`
    //   - `ORDER BY month`, `GROUP BY month`, `PARTITION BY month`, `HAVING month`
    // I pattern usano \b boundaries: riferimenti qualificati come `t.month` o
    // `"alias"."month"` NON vengono rinominati (sono colonne reali della tabella,
    // non l'alias generato dal modello).
    for (const [reserved, safe] of Object.entries(aliasMap)) {
        const quoted = `(?:"${reserved}"|\\[${reserved}\\]|\`${reserved}\`|${reserved})`
        const aliasPattern = new RegExp(`\\bAS\\s+${quoted}\\b`, "gi")
        const orderPattern = new RegExp(`\\bORDER\\s+BY\\s+${quoted}\\b`, "gi")
        const groupPattern = new RegExp(`\\bGROUP\\s+BY\\s+${quoted}\\b`, "gi")
        const partitionPattern = new RegExp(`\\bPARTITION\\s+BY\\s+${quoted}\\b`, "gi")
        const havingPattern = new RegExp(`\\bHAVING\\s+${quoted}\\b`, "gi")
        cleaned = cleaned
            .replace(aliasPattern, `AS ${safe}`)
            .replace(orderPattern, `ORDER BY ${safe}`)
            .replace(groupPattern, `GROUP BY ${safe}`)
            .replace(partitionPattern, `PARTITION BY ${safe}`)
            .replace(havingPattern, `HAVING ${safe}`)
    }
    return cleaned
}

function stringArray(value: unknown): string[] {
    return Array.isArray(value)
        ? value
            .map((item) => typeof item === "string" ? item : isPlainRecord(item) ? item.name ?? item.field : "")
            .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        : []
}

function colorArray(value: unknown): string[] {
    if (!Array.isArray(value)) return []
    return value
        .filter((c): c is string => typeof c === "string" && c.trim().length > 0)
        .map((c) => c.trim())
        .filter((c) => /^#?[0-9a-fA-F]{3,8}$/.test(c) || /^rgb/i.test(c))
        .map((c) => (c.startsWith("#") || c.startsWith("rgb") ? c : `#${c}`))
}

function resolveMongoCollection(input: Record<string, unknown>, ctx: AgentContext): string {
    const explicit = input.collection ?? input.collection_name ?? input.collectionName
    if (typeof explicit === "string" && explicit.trim()) return explicit.trim()

    const query = input.sql
    if (isPlainRecord(query) && typeof query.collection === "string" && query.collection.trim()) {
        return query.collection.trim()
    }

    const haystack = [
        typeof input.name === "string" ? input.name : "",
        typeof input.sql === "string" ? input.sql : JSON.stringify(input.sql ?? ""),
    ].join(" ").toLowerCase()

    const matched = ctx.tables.find((table) =>
        haystack.includes(table.name.toLowerCase()) ||
        (table.display_name ? haystack.includes(table.display_name.toLowerCase()) : false),
    )
    if (matched) return matched.name

    if (ctx.tables.length === 1) return ctx.tables[0].name
    return ""
}

function normalizeMongoPipeline(raw: unknown): { collection?: string; query: unknown[]; queryText: string } {
    const stripFences = (value: string) =>
        value
            .replace(/```(?:json|mongo|mongodb)?/gi, "")
            .replace(/```/g, "")
            .replace(/^\s*\/\/.*$/gm, "")
            .trim()
    const parseJsonish = (value: unknown): unknown => {
        if (typeof value !== "string") return value
        const cleaned = stripFences(value)
        try {
            return JSON.parse(cleaned)
        } catch {
            throw new Error("Pipeline Mongo non valida: usa JSON puro, senza commenti o testo extra.")
        }
    }

    const parsed = parseJsonish(raw)

    let collection: string | undefined
    let query: unknown = parsed
    if (isPlainRecord(parsed) && "query" in parsed) {
        query = parseJsonish(parsed.query)
        if (typeof parsed.collection === "string" && parsed.collection.trim()) {
            collection = parsed.collection.replace(/^["']+|["']+$/g, "").trim()
        }
    }

    // Auto-recovery per modelli deboli che dimenticano l'array wrapper:
    // se query e' un oggetto con chiavi $-prefixed, lo trattiamo come stage(s).
    // - 1 chiave $: wrap in array (singolo stage)
    // - N chiavi $: split in N stage separati (modello ha messo piu stage in
    //   un solo oggetto invece che come elementi distinti dell'array)
    if (isPlainRecord(query)) {
        const stageKeys = Object.keys(query as Record<string, unknown>).filter((k) => k.startsWith("$"))
        if (stageKeys.length === 1) {
            query = [query]
        } else if (stageKeys.length > 1) {
            const obj = query as Record<string, unknown>
            // Mantieni l'ordine canonico se possibile (match → unwind → group → project → sort → limit)
            const stageOrder = ["$match", "$unwind", "$lookup", "$group", "$project", "$sort", "$skip", "$limit"]
            const ordered: unknown[] = []
            for (const k of stageOrder) {
                if (k in obj) ordered.push({ [k]: obj[k] })
            }
            for (const k of stageKeys) {
                if (!stageOrder.includes(k)) ordered.push({ [k]: obj[k] })
            }
            query = ordered
        }
    }

    if (!Array.isArray(query)) {
        throw new Error("Pipeline Mongo non valida: la query deve essere un array di stage.")
    }

    const stageOrder = ["$match", "$group", "$project", "$sort", "$limit", "$skip", "$unwind", "$lookup"]
    const fixed: unknown[] = []
    for (const rawStage of query) {
        const stage = parseJsonish(rawStage)
        if (!isPlainRecord(stage)) {
            throw new Error("Pipeline Mongo non valida: ogni stage deve essere un oggetto.")
        }
        const stageKeys = Object.keys(stage).filter((key) => key.startsWith("$"))
        if (!stageKeys.length) continue
        if (stageKeys.length === 1) {
            fixed.push({ [stageKeys[0]]: stage[stageKeys[0]] })
            continue
        }
        for (const key of stageOrder) {
            if (key in stage) fixed.push({ [key]: stage[key] })
        }
        for (const key of stageKeys) {
            if (!stageOrder.includes(key)) fixed.push({ [key]: stage[key] })
        }
    }

    if (!fixed.length) throw new Error("Pipeline Mongo non valida: nessuno stage utilizzabile.")
    return { collection, query: fixed, queryText: JSON.stringify(fixed) }
}

async function validateNativeSql(
    metabase: MetabaseServerService,
    databaseId: number,
    sql: string,
): Promise<{ rows: unknown[]; cols: any[] }> {
    const result = await metabase.request("/dataset", {
        method: "POST",
        body: JSON.stringify({
            database: databaseId,
            type: "native",
            native: {
                query: sql,
                "template-tags": {},
            },
            parameters: [],
        }),
    })
    return {
        rows: Array.isArray(result?.data?.rows) ? result.data.rows : [],
        cols: Array.isArray(result?.data?.cols) ? result.data.cols : [],
    }
}

async function validateNativeMongo(
    metabase: MetabaseServerService,
    databaseId: number,
    collection: string,
    queryText: string,
): Promise<{ rows: unknown[]; cols: any[] }> {
    const result = await metabase.request("/dataset", {
        method: "POST",
        body: JSON.stringify({
            database: databaseId,
            type: "native",
            native: {
                collection,
                query: queryText,
                "template-tags": {},
            },
            parameters: [],
        }),
    })
    return {
        rows: Array.isArray(result?.data?.rows) ? result.data.rows : [],
        cols: Array.isArray(result?.data?.cols) ? result.data.cols : [],
    }
}

function parseAgentFieldId(value: unknown): { tableId: number; fieldId: number } | null {
    if (typeof value !== "string") return null
    const match = value.match(/^t(\d+)-(\d+)$/i)
    return match ? { tableId: Number(match[1]), fieldId: Number(match[2]) } : null
}

function findFieldInfoById(ctx: AgentContext, tableId: number, fieldId: number) {
    const table = ctx.tables.find((item) => item.id === tableId)
    const field = table?.fields.find((item) => item.id === fieldId)
    if (!table || !field) return null
    return {
        table,
        field,
        path: ctx.databaseEngine === "mongo" ? resolveMongoFieldPath(field, table.fields) : field.name,
    }
}

async function executeMongoArrayTopN(
    input: Record<string, unknown>,
    ctx: { metabase: MetabaseServerService; agentContext: AgentContext },
): Promise<string | null> {
    if (ctx.agentContext.databaseEngine !== "mongo") return null
    const tableId = numberFromUnknown(input.table_id)
    if (tableId === null) return null

    const groupBy = Array.isArray(input.group_by) ? input.group_by : []
    if (groupBy.length !== 1 || !isPlainRecord(groupBy[0])) return null
    const parsed = parseAgentFieldId(groupBy[0].field_id)
    if (!parsed || parsed.tableId !== tableId) return null

    const info = findFieldInfoById(ctx.agentContext, tableId, parsed.fieldId)
    if (!info || !/^type\/Array/i.test(info.field.base_type || "")) return null

    const limit = Math.max(1, Math.min(numberFromUnknown(input.limit) ?? 20, 100))
    const dimension = info.path.replace(/\./g, "_")
    const metric = "conteggio"
    const pipeline = [
        { $unwind: `$${info.path}` },
        { $match: { [info.path]: { $nin: [null, ""] } } },
        { $group: { _id: `$${info.path}`, [metric]: { $sum: 1 } } },
        { $project: { [dimension]: "$_id", [metric]: 1, _id: 0 } },
        { $sort: { [metric]: -1 } },
        { $limit: limit },
    ]

    const result = await validateNativeMongo(
        ctx.metabase,
        ctx.agentContext.databaseId,
        info.table.name,
        JSON.stringify(pipeline),
    )
    const cols = result.cols.map((col: any) => col.display_name || col.name || col.id).slice(0, 20)
    const rows = result.rows.slice(0, 20)
    return [
        "Query Mongo nativa eseguita correttamente con unwind del campo Array.",
        `Colonne: ${JSON.stringify(cols)}`,
        `Righe: ${JSON.stringify(rows)}`,
    ].join("\n")
}

function isMetricColumn(col: any): boolean {
    const name = String(col?.name || col?.display_name || "").toLowerCase()
    const baseType = String(col?.base_type || col?.effective_type || "")
    return (
        ["type/Integer", "type/BigInteger", "type/Float", "type/Decimal", "type/Number"].includes(baseType) ||
        /(^|_)(count|cnt|total|sum|avg|average|mean|min|max|rate|ratio|percent|percentage|score|rating|amount|value)($|_)/i.test(name)
    )
}

function buildVisualizationSettings(
    visualizationType: string,
    cols: any[],
    preferredDimensions: string[] = [],
    preferredMetrics: string[] = [],
    colors: string[] = [],
): Record<string, unknown> {
    const names = cols
        .map((col) => String(col?.name || col?.display_name || "").trim())
        .filter(Boolean)
    const haveCols = names.length > 0
    const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "")
    // Quando cols e disponibile, mappiamo l'alias passato al nome reale della colonna
    // (matching case-insensitive e snake/space tolerant). Quando NON e disponibile
    // (es. local_update_card senza nuova SQL, local_set_visualization), trustiamo
    // l'input dell'agent cosi com'e: e l'unica fonte di verita sui nomi alias.
    const resolve = (value: string): string => {
        if (!haveCols) return value
        const hit = names.find((name) => normalize(name) === normalize(value))
        return hit || ""
    }
    const metricNames = cols
        .filter(isMetricColumn)
        .map((col) => String(col?.name || col?.display_name || "").trim())
        .filter(Boolean)
    const dimensionNames = names.filter((name) => !metricNames.includes(name))
    const explicitDimensions = preferredDimensions.map(resolve).filter(Boolean)
    const explicitMetrics = preferredMetrics.map(resolve).filter(Boolean)

    // Per line/bar/area/row/combo Metabase supporta UN ASSE X + UN BREAKOUT SERIE
    // (graph.dimensions con 2 entry). Per pie, scalar, table ne basta una.
    const supportsSeriesBreakout = ["line", "bar", "row", "area", "combo"].includes(visualizationType)
    const maxDimensions = supportsSeriesBreakout ? 2 : 1

    const dimensions = explicitDimensions.length
        ? explicitDimensions.slice(0, maxDimensions)
        : haveCols
            ? (dimensionNames.length ? [dimensionNames[0]] : (names.find((n) => !metricNames.includes(n)) ? [names.find((n) => !metricNames.includes(n))!] : []))
            : []
    const firstDimension = dimensions[0] || ""
    const metrics = explicitMetrics.length
        ? explicitMetrics
        : haveCols
            ? (metricNames.length ? metricNames : names.filter((name) => name !== firstDimension).slice(0, 1))
            : []

    const settings: Record<string, unknown> = {
        column_settings: {},
        number_separators: ",.",
        "graph.show_values": true,
    }

    const numericTypes = new Set(["type/Float", "type/Decimal", "type/BigInteger", "type/Integer", "type/Number"])
    const columnSettings: Record<string, unknown> = {}
    for (const col of cols) {
        const name = String(col?.name || col?.display_name || "").trim()
        const baseType = String(col?.base_type || col?.effective_type || "")
        if (!name || !numericTypes.has(baseType)) continue
        const config: Record<string, unknown> = { number_separators: ",." }
        if (/percent|percentage|%/i.test(name)) config.display_style = "percentage"
        columnSettings[JSON.stringify(["name", name])] = config
    }
    settings.column_settings = columnSettings

    const normalizedColors = colorArray(colors)
    const pickColor = (i: number) =>
        normalizedColors.length ? normalizedColors[i % normalizedColors.length] : null

    if (["line", "bar", "row", "area", "combo"].includes(visualizationType)) {
        // graph.dimensions: 1 entry = solo asse X; 2 entry = asse X + series breakout
        // (es. una line per autore, una serie per ogni decade).
        settings["graph.dimensions"] = dimensions
        settings["graph.metrics"] = metrics
        settings["graph.x_axis.labels_enabled"] = false
        settings["graph.y_axis.labels_enabled"] = false
        settings["graph.y_axis.axis_enabled"] = false
        if (visualizationType === "combo") settings["graph.y_axis.columns"] = metrics
        if (normalizedColors.length) {
            const seriesColors: Record<string, string> = {}
            metrics.forEach((metric, i) => {
                const color = pickColor(i)
                if (color) seriesColors[metric] = color
            })
            settings["graph.series_colors"] = seriesColors
        }
    }

    if (visualizationType === "pie") {
        const metric = metrics[0]
        settings["graph.dimensions"] = firstDimension ? [firstDimension] : []
        settings["graph.metrics"] = metric ? [metric] : []
        if (firstDimension) settings["pie.dimension"] = firstDimension
        if (metric) settings["pie.metric"] = metric
        if (normalizedColors.length) {
            // Metabase 50+ usa "pie.colors" come oggetto {slice_label: color},
            // ma accetta anche array (legacy "graph.colors"). Settiamo entrambe.
            settings["graph.colors"] = normalizedColors
            settings["pie.colors"] = normalizedColors
        }
    }

    if (visualizationType === "scatter") {
        if (firstDimension) settings["graph.x_axis.field"] = `name::${firstDimension}`
        settings["graph.y_axis.fields"] = metrics.map((metric) => `name::${metric}`)
        settings["graph.x_axis.labels_enabled"] = false
        settings["graph.y_axis.labels_enabled"] = false
        settings["graph.y_axis.axis_enabled"] = false
        if (normalizedColors.length) {
            const seriesColors: Record<string, string> = {}
            metrics.forEach((metric, i) => {
                const color = pickColor(i)
                if (color) seriesColors[metric] = color
            })
            settings["graph.series_colors"] = seriesColors
        }
    }

    return settings
}

async function createNativeCardDirect(args: {
    metabase: MetabaseServerService
    databaseId: number
    collectionId: number | null
    name: string
    sql: string
    visualizationType: string
    cols?: any[]
    dimensions?: string[]
    metrics?: string[]
    colors?: string[]
}) {
    const created = await args.metabase.request("/card", {
        method: "POST",
        body: JSON.stringify({
            name: args.name,
            description: args.name,
            dataset_query: {
                database: args.databaseId,
                type: "native",
                native: {
                    query: args.sql,
                    "template-tags": {},
                },
            },
            display: args.visualizationType,
            collection_id: args.collectionId,
            visualization_settings: buildVisualizationSettings(
                args.visualizationType,
                args.cols || [],
                args.dimensions || [],
                args.metrics || [],
                args.colors || [],
            ),
        }),
    })

    return { id: Number(created.id), name: String(created.name || args.name) }
}

function toMbqlFieldRef(value: unknown): unknown {
    if (Array.isArray(value) && value[0] === "field") {
        const fieldId = numberFromUnknown(value[1])
        return fieldId !== null ? ["field", fieldId, null] : value
    }
    const fieldId = numberFromUnknown(value)
    if (fieldId !== null) return ["field", fieldId, null]
    return value
}

function toMbqlFieldRefForContext(
    value: unknown,
    ctx: AgentContext,
    sourceTableId: number,
    joinAliases: Map<number, string>,
): unknown {
    if (isPlainRecord(value)) {
        const ref = toMbqlFieldRefForContext(value.field_id ?? value.field ?? value.id, ctx, sourceTableId, joinAliases)
        if (typeof value.temporal_unit === "string" && Array.isArray(ref) && ref[0] === "field") {
            const existingOptions = isPlainRecord(ref[2]) ? ref[2] : {}
            return [
                "field",
                ref[1],
                {
                    ...existingOptions,
                    "temporal-unit": value.temporal_unit,
                },
            ]
        }
        return ref
    }

    if (typeof value === "string") {
        const agentField = value.match(/^t(\d+)-(\d+)$/i)
        if (agentField) {
            const tableId = Number(agentField[1])
            const fieldId = Number(agentField[2])
            const alias = tableId !== sourceTableId ? joinAliases.get(tableId) : undefined
            return ["field", fieldId, alias ? { "join-alias": alias } : null]
        }
    }

    if (Array.isArray(value) && value[0] === "field") {
        const tableId = numberFromUnknown(value[1])
        const fieldName = value[2]
        if (tableId !== null && typeof fieldName === "string") {
            const fieldId = findFieldId(ctx, tableId, fieldName)
            if (fieldId !== null) {
                const alias = tableId !== sourceTableId ? joinAliases.get(tableId) : undefined
                return ["field", fieldId, alias ? { "join-alias": alias } : null]
            }
        }
        const fieldId = numberFromUnknown(value[1])
        if (fieldId !== null) {
            const options = isPlainRecord(value[2]) ? value[2] : null
            return ["field", fieldId, options]
        }
        return value
    }

    if (typeof value === "string") {
        const fieldId = findFieldId(ctx, sourceTableId, value)
        return fieldId !== null ? ["field", fieldId, null] : ["field", value]
    }

    const fieldId = numberFromUnknown(value)
    if (fieldId !== null) return ["field", fieldId, null]
    return value
}

function normalizeMbqlCondition(
    value: unknown,
    ctx: AgentContext,
    sourceTableId: number,
    joinAliases: Map<number, string>,
): unknown {
    if (!Array.isArray(value)) return value
    if (value.length === 1 && Array.isArray(value[0])) {
        return normalizeMbqlCondition(value[0], ctx, sourceTableId, joinAliases)
    }
    const [op, ...rest] = value
    if (typeof op !== "string") return value
    return [op, ...rest.map((part) => toMbqlFieldRefForContext(part, ctx, sourceTableId, joinAliases))]
}

function normalizeMbqlExpression(
    value: unknown,
    ctx: AgentContext,
    sourceTableId: number,
    joinAliases: Map<number, string>,
): unknown {
    if (isPlainRecord(value)) {
        const fieldRef = toMbqlFieldRefForContext(value.field_id ?? value.field ?? value.id, ctx, sourceTableId, joinAliases)
        const operation = typeof value.operation === "string" ? value.operation : "="
        const mbqlOp =
            operation === "equals" ? "=" :
                operation === "not-equals" ? "!=" :
                    operation === "greater-than" ? ">" :
                        operation === "greater-than-or-equal" ? ">=" :
                            operation === "less-than" ? "<" :
                                operation === "less-than-or-equal" ? "<=" :
                                    operation
        if (Array.isArray(value.values)) return [mbqlOp, fieldRef, ...value.values]
        if ("value" in value) return [mbqlOp, fieldRef, value.value]
        return [mbqlOp, fieldRef]
    }

    if (!Array.isArray(value)) return value
    if (value.length === 1 && Array.isArray(value[0])) {
        return normalizeMbqlExpression(value[0], ctx, sourceTableId, joinAliases)
    }
    if (value[0] === "field") {
        return toMbqlFieldRefForContext(value, ctx, sourceTableId, joinAliases)
    }
    const [op, ...rest] = value
    if (typeof op !== "string") {
        return value.map((part) => normalizeMbqlExpression(part, ctx, sourceTableId, joinAliases))
    }
    return [op, ...rest.map((part) => normalizeMbqlExpression(part, ctx, sourceTableId, joinAliases))]
}

async function removeCardFromDashboard(
    metabase: MetabaseServerService,
    dashboardId: number,
    opts: { cardId: number | null; dashcardId: number | null },
) {
    const dash = await metabase.request(`/dashboard/${dashboardId}`)
    const layout = Array.isArray(dash.dashcards)
        ? dash.dashcards
        : Array.isArray(dash.cards)
            ? dash.cards
            : []

    const nextLayout = layout.filter((dashcard: any) => {
        const currentCardId = numberFromUnknown(dashcard?.card_id ?? dashcard?.card?.id)
        const currentDashcardId = numberFromUnknown(dashcard?.id)
        const cardMatches = opts.cardId !== null && currentCardId === opts.cardId
        const dashcardMatches = opts.dashcardId !== null && currentDashcardId === opts.dashcardId
        return !(cardMatches || dashcardMatches)
    })

    if (nextLayout.length === layout.length) {
        throw new Error("Card non trovata nella dashboard indicata.")
    }

    await metabase.request(`/dashboard/${dashboardId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            dashcards: nextLayout,
            parameters: Array.isArray(dash.parameters) ? dash.parameters : [],
        }),
    })
}

async function findDashboardCard(
    metabase: MetabaseServerService,
    dashboardId: number,
    opts: { cardId: number | null; cardName: string },
): Promise<{ cardId: number; dashcardId: number | null; priority: "main" | "support" | "secondary" | null }> {
    const dash = await metabase.request(`/dashboard/${dashboardId}`)
    const layout = Array.isArray(dash.dashcards)
        ? dash.dashcards
        : Array.isArray(dash.cards)
            ? dash.cards
            : []
    const normalizedName = opts.cardName.trim().toLowerCase()

    for (const dashcard of layout) {
        const cardId = numberFromUnknown(dashcard?.card_id ?? dashcard?.card?.id)
        if (cardId === null) continue
        const dashcardId = numberFromUnknown(dashcard?.id)
        const embeddedName = String(dashcard?.card?.name || dashcard?.name || "").trim().toLowerCase()
        const matchesId = opts.cardId !== null && cardId === opts.cardId
        const matchesEmbeddedName = !!normalizedName && embeddedName === normalizedName
        if (!matchesId && !matchesEmbeddedName) {
            if (!normalizedName) continue
            try {
                const card = await metabase.request(`/card/${cardId}`)
                const cardName = String(card?.name || "").trim().toLowerCase()
                if (cardName !== normalizedName) continue
            } catch {
                continue
            }
        }

        const sizeX = Number(dashcard?.size_x ?? 0)
        const priority =
            sizeX === 15 ? "main" :
                sizeX === 9 ? "support" :
                    sizeX === 12 ? "secondary" :
                        null
        return { cardId, dashcardId, priority }
    }

    throw new Error("Card da sostituire non trovata nella dashboard attiva.")
}

function toMbqlAggregation(value: unknown): unknown[] | null {
    if (!Array.isArray(value)) return null
    const expr = value[0] === "aggregate" ? value[1] : value
    if (!Array.isArray(expr)) return null

    const op = String(expr[0] ?? "count")
    if (op === "count") return ["count"]

    const fieldRef = toMbqlFieldRef(expr[1])
    return [op, fieldRef]
}

function toMbqlAggregationForContext(
    value: unknown,
    ctx: AgentContext,
    sourceTableId: number,
    joinAliases: Map<number, string>,
): unknown[] | null {
    if (!Array.isArray(value)) return null
    const expr = value[0] === "aggregate" ? value[1] : value
    if (!Array.isArray(expr)) return null

    const op = String(expr[0] ?? "count")
    if (op === "count") return ["count"]

    return [op, toMbqlFieldRefForContext(expr[1], ctx, sourceTableId, joinAliases)]
}

function toMbqlOrderByForContext(
    value: unknown,
    ctx: AgentContext,
    sourceTableId: number,
    joinAliases: Map<number, string>,
): unknown | null {
    if (isPlainRecord(value)) {
        const direction = String(value.direction || "asc").toLowerCase() === "desc" ? "desc" : "asc"
        const field = value.field
        if (isPlainRecord(field) && numberFromUnknown(field.aggregation_index) !== null) {
            return [direction, ["aggregation", numberFromUnknown(field.aggregation_index)]]
        }
        if (isPlainRecord(field) && field.field_id) {
            return [direction, toMbqlFieldRefForContext(field.field_id, ctx, sourceTableId, joinAliases)]
        }
        return null
    }

    if (Array.isArray(value)) {
        const direction = String(value[0] || "asc").toLowerCase() === "desc" ? "desc" : "asc"
        const field = value[1]
        if (isPlainRecord(field) && numberFromUnknown(field.aggregation_index) !== null) {
            return [direction, ["aggregation", numberFromUnknown(field.aggregation_index)]]
        }
        return [direction, toMbqlFieldRefForContext(field, ctx, sourceTableId, joinAliases)]
    }

    return null
}

async function executeMcpQueryFallback(
    input: Record<string, unknown>,
    ctx: {
        metabase: MetabaseServerService
        agentContext: AgentContext
    },
): Promise<string | null> {
    const source = isPlainRecord(input.source) ? input.source : null
    const tableId = numberFromUnknown(source?.table_id ?? source?.id)
    if (tableId === null) return null

    const query: Record<string, unknown> = { "source-table": tableId }
    const aggregations: unknown[] = []
    const breakouts: unknown[] = []
    const filters: unknown[] = []
    const orderBy: unknown[] = []
    const joins: Record<string, unknown>[] = []
    const joinAliases = new Map<number, string>()

    for (const operation of Array.isArray(input.operations) ? input.operations : []) {
        if (!Array.isArray(operation)) continue
        const [kind, value] = operation
        if (kind === "join") {
            if (!isPlainRecord(value)) {
                throw new Error("Join non valido nel fallback Metabase REST.")
            }
            const joinTableId = numberFromUnknown(value["source-table"] ?? value.source_table ?? value.table_id)
            if (joinTableId === null) {
                throw new Error("Join senza source-table nel fallback Metabase REST.")
            }
            const joinTable = ctx.agentContext.tables.find((table) => table.id === joinTableId)
            const alias = String(value.alias || joinTable?.name || `join_${joinTableId}`)
            joinAliases.set(joinTableId, alias)
            joins.push({
                "source-table": joinTableId,
                alias,
                condition: normalizeMbqlCondition(value.condition, ctx.agentContext, tableId, joinAliases),
                fields: "all",
            })
            continue
        }
        if (kind === "aggregate") {
            const aggregation = toMbqlAggregationForContext(operation, ctx.agentContext, tableId, joinAliases)
            if (aggregation) aggregations.push(aggregation)
            continue
        }
        if (kind === "breakout") {
            breakouts.push(toMbqlFieldRefForContext(value, ctx.agentContext, tableId, joinAliases))
            continue
        }
        if (kind === "filter") {
            filters.push(normalizeMbqlExpression(value, ctx.agentContext, tableId, joinAliases))
            continue
        }
        if (kind === "order-by") {
            const normalizedOrder = toMbqlOrderByForContext(value, ctx.agentContext, tableId, joinAliases)
            if (normalizedOrder) orderBy.push(normalizedOrder)
            continue
        }
        if (kind === "limit") {
            const limit = numberFromUnknown(value)
            if (limit !== null) query.limit = limit
        }
    }

    if (aggregations.length) query.aggregation = aggregations
    if (breakouts.length) query.breakout = breakouts
    if (joins.length) query.joins = joins
    if (filters.length === 1) query.filter = filters[0]
    if (filters.length > 1) query.filter = ["and", ...filters]
    if (orderBy.length) query["order-by"] = orderBy
    if (!query.aggregation && !query.breakout) query.aggregation = [["count"]]

    const response = await ctx.metabase.request("/dataset", {
        method: "POST",
        body: JSON.stringify({
            database: ctx.agentContext.databaseId,
            type: "query",
            query,
        }),
    })

    const rows = response?.data?.rows ?? response?.rows ?? []
    const cols = response?.data?.cols ?? response?.cols ?? []
    const compactRows = Array.isArray(rows) ? rows.slice(0, 20) : rows
    const compactCols = Array.isArray(cols)
        ? cols.map((col: any) => col.display_name || col.name || col.id).slice(0, 20)
        : cols

    return [
        "Query eseguita correttamente.",
        `Colonne: ${JSON.stringify(compactCols)}`,
        `Righe: ${JSON.stringify(compactRows)}`,
    ].join("\n")
}

function normalizeLegacyQueryInput(
    name: string,
    input: Record<string, unknown>,
    ctx: AgentContext,
): Record<string, unknown> {
    if (name !== "mcp_query" && name !== "mcp_construct_query") return input

    const normalized: Record<string, unknown> = { ...input }
    const source = normalizeSource(input, ctx)
    if (source) normalized.source = source

    const operations = Array.isArray(input.operations) ? [...input.operations] : []

    for (const aggregation of Array.isArray(input.aggregations) ? input.aggregations : []) {
        const op = normalizeAggregate(aggregation)
        if (op) operations.push(op)
    }

    for (const breakout of Array.isArray(input.breakouts) ? input.breakouts : []) {
        operations.push(normalizeBreakout(breakout))
    }

    for (const breakout of Array.isArray(input.group_by) ? input.group_by : []) {
        operations.push(normalizeBreakout(breakout))
    }

    for (const filter of Array.isArray(input.filters) ? input.filters : []) {
        operations.push(Array.isArray(filter) && filter[0] === "filter" ? filter : ["filter", filter])
    }

    for (const orderBy of Array.isArray(input.order_by) ? input.order_by : []) {
        operations.push(Array.isArray(orderBy) && orderBy[0] === "order-by" ? orderBy : ["order-by", orderBy])
    }

    const limit = numberFromUnknown(input.limit)
    if (limit !== null && !operations.some((op) => Array.isArray(op) && op[0] === "limit")) {
        operations.push(["limit", limit])
    }

    if (!operations.length && normalized.source) {
        operations.push(["aggregate", ["count"]])
    }
    if (operations.length) normalized.operations = operations

    delete normalized.table_id
    delete normalized.table
    delete normalized.table_name
    delete normalized.metric_id
    delete normalized.aggregations
    delete normalized.breakouts
    delete normalized.group_by
    delete normalized.filters
    delete normalized.order_by
    delete normalized.limit

    return normalized
}

function agentApiFieldId(tableId: number, fieldRef: unknown, ctx: AgentContext): string | null {
    if (isPlainRecord(fieldRef)) {
        return agentApiFieldId(tableId, fieldRef.field_id ?? fieldRef.field ?? fieldRef.id, ctx)
    }

    if (typeof fieldRef === "string") {
        const agentField = fieldRef.match(/^t(\d+)-(\d+)$/i)
        if (agentField) return `t${agentField[1]}-${agentField[2]}`
    }

    if (Array.isArray(fieldRef) && fieldRef[0] === "field") {
        const tableOrFieldId = numberFromUnknown(fieldRef[1])
        const fieldName = fieldRef[2]
        if (tableOrFieldId !== null && typeof fieldName === "string") {
            const fieldId = findFieldId(ctx, tableOrFieldId, fieldName)
            return fieldId !== null ? `t${tableOrFieldId}-${fieldId}` : null
        }
        if (tableOrFieldId !== null) return `t${tableId}-${tableOrFieldId}`
        if (typeof fieldRef[1] === "string") {
            const fieldId = findFieldId(ctx, tableId, fieldRef[1])
            return fieldId !== null ? `t${tableId}-${fieldId}` : null
        }
    }

    const fieldId = findFieldId(ctx, tableId, fieldRef)
    return fieldId !== null ? `t${tableId}-${fieldId}` : null
}

function toAgentApiOperation(op: string): string {
    const normalized = op.trim().toLowerCase().replace(/_/g, "-")
    if (normalized === "=") return "equals"
    if (normalized === "!=" || normalized === "<>") return "not-equals"
    if (normalized === ">") return "greater-than"
    if (normalized === ">=") return "greater-than-or-equal"
    if (normalized === "<") return "less-than"
    if (normalized === "<=") return "less-than-or-equal"
    if (normalized === "not-null" || normalized === "not-null?" || normalized === "is-not-null") return "is-not-null"
    if (normalized === "null" || normalized === "is-null") return "is-null"
    if (normalized === "not-empty" || normalized === "string-not-empty" || normalized === "string-is-not-empty") return "string-is-not-empty"
    if (normalized === "empty" || normalized === "string-empty" || normalized === "string-is-empty") return "string-is-empty"
    if (normalized === "contains" || normalized === "string-contains") return "string-contains"
    if (normalized === "not-contains" || normalized === "string-not-contains") return "string-not-contains"
    if (normalized === "starts-with" || normalized === "string-starts-with") return "string-starts-with"
    if (normalized === "ends-with" || normalized === "string-ends-with") return "string-ends-with"
    return normalized
}

function toAgentApiAggregationFunction(op: string): string {
    const normalized = op.trim().toLowerCase().replace(/_/g, "-")
    if (normalized === "count-distinct" || normalized === "distinct") return "distinct"
    if (normalized === "average") return "avg"
    return normalized
}

function toAgentApiFilter(expr: unknown, tableId: number, ctx: AgentContext): unknown | null {
    if (isPlainRecord(expr)) {
        const fieldId = agentApiFieldId(tableId, expr.field_id ?? expr.field ?? expr.id, ctx)
        const rawOperation = typeof expr.operation === "string" ? expr.operation : "equals"
        const filter: Record<string, unknown> = {
            ...(expr.segment_id ? { segment_id: expr.segment_id } : {}),
            ...(fieldId ? { field_id: fieldId } : {}),
            operation: toAgentApiOperation(rawOperation),
        }
        if (Array.isArray(expr.values)) filter.values = expr.values
        else if ("value" in expr) filter.value = expr.value
        return filter.field_id || filter.segment_id ? filter : null
    }
    if (!Array.isArray(expr)) return null
    if (expr.length === 1 && Array.isArray(expr[0])) return toAgentApiFilter(expr[0], tableId, ctx)

    const [rawOp, rawField, rawValue] = expr
    if (typeof rawOp !== "string") return null
    const fieldId = agentApiFieldId(tableId, rawField, ctx)
    if (!fieldId) return null

    const filter: Record<string, unknown> = {
        field_id: fieldId,
        operation: toAgentApiOperation(rawOp),
    }
    if (Array.isArray(rawValue)) filter.values = rawValue
    else if (rawValue !== undefined) filter.value = rawValue
    return filter
}

function toAgentApiOrderBy(value: unknown, tableId: number, ctx: AgentContext): unknown | null {
    if (isPlainRecord(value)) {
        const direction = String(value.direction || "asc").toLowerCase() === "desc" ? "desc" : "asc"
        const field = value.field
        if (isPlainRecord(field) && numberFromUnknown(field.aggregation_index) !== null) {
            return { field: { aggregation_index: numberFromUnknown(field.aggregation_index) }, direction }
        }
        if (isPlainRecord(field) && field.field_id) {
            const fieldId = agentApiFieldId(tableId, field.field_id, ctx)
            return fieldId ? { field: { field_id: fieldId }, direction } : null
        }
        const fieldId = agentApiFieldId(tableId, value.field_id ?? value.id, ctx)
        return fieldId ? { field: { field_id: fieldId }, direction } : null
    }
    if (!Array.isArray(value)) return null

    const direction = String(value[0] || "asc").toLowerCase() === "desc" ? "desc" : "asc"
    const field = value[1]
    if (isPlainRecord(field) && numberFromUnknown(field.aggregation_index) !== null) {
        return { field: { aggregation_index: numberFromUnknown(field.aggregation_index) }, direction }
    }
    const fieldId = agentApiFieldId(tableId, field, ctx)
    return fieldId ? { field: { field_id: fieldId }, direction } : null
}

function toAgentApiQueryInput(
    input: Record<string, unknown>,
    ctx: AgentContext,
): Record<string, unknown> | null {
    const source = isPlainRecord(input.source) ? input.source : null
    const tableId = numberFromUnknown(source?.table_id ?? source?.id ?? input.table_id)
    if (tableId === null) return null

    const out: Record<string, unknown> = { table_id: tableId }
    const filters: unknown[] = []
    const aggregations: unknown[] = []
    const groupBy: unknown[] = []
    const orderBy: unknown[] = []

    for (const operation of Array.isArray(input.operations) ? input.operations : []) {
        if (!Array.isArray(operation)) continue
        const [kind, value] = operation

        if (kind === "filter") {
            const filter = toAgentApiFilter(value, tableId, ctx)
            if (filter) filters.push(filter)
            continue
        }

        if (kind === "aggregate") {
            const expr = Array.isArray(value) ? value : []
            const fn = toAgentApiAggregationFunction(String(expr[0] ?? "count"))
            const aggregation: Record<string, unknown> = { function: fn }
            const fieldId = fn === "count" ? null : agentApiFieldId(tableId, expr[1], ctx)
            if (fieldId) aggregation.field_id = fieldId
            aggregations.push(aggregation)
            continue
        }

        if (kind === "breakout") {
            const fieldId = agentApiFieldId(tableId, value, ctx)
            if (fieldId) {
                groupBy.push({
                    field_id: fieldId,
                    ...(isPlainRecord(value) && typeof value.temporal_unit === "string"
                        ? { temporal_unit: value.temporal_unit }
                        : {}),
                })
            }
            continue
        }

        if (kind === "order-by") {
            const normalizedOrder = toAgentApiOrderBy(value, tableId, ctx)
            if (normalizedOrder) orderBy.push(normalizedOrder)
            continue
        }

        if (kind === "limit") {
            const limit = numberFromUnknown(value)
            if (limit !== null) out.limit = limit
        }
    }

    if (filters.length) out.filters = filters
    if (aggregations.length) out.aggregations = aggregations
    if (groupBy.length) out.group_by = groupBy
    if (orderBy.length) out.order_by = orderBy
    return out
}

function maybeSortMcpResultText(text: string, input: Record<string, unknown>): string {
    const orderBy = Array.isArray(input.order_by) ? input.order_by : []
    const sortsByFirstAggregationDesc = orderBy.some(
        (order) =>
            isPlainRecord(order) &&
            String(order.direction || "").toLowerCase() === "desc" &&
            isPlainRecord(order.field) &&
            numberFromUnknown(order.field.aggregation_index) === 0,
    )
    if (!sortsByFirstAggregationDesc) return text

    const rowsMatch = text.match(/Righe:\s*(\[[\s\S]*?\])(?:\n|$)/)
    if (!rowsMatch) return text
    try {
        const rows = JSON.parse(rowsMatch[1])
        if (!Array.isArray(rows) || !rows.every((row) => Array.isArray(row) && typeof row[row.length - 1] === "number")) {
            return text
        }
        const sortedRows = [...rows].sort((a, b) => Number(b[b.length - 1]) - Number(a[a.length - 1]))
        return text.replace(rowsMatch[1], JSON.stringify(sortedRows))
    } catch {
        return text
    }
}

function shouldUseRestForSortedAggregation(input: Record<string, unknown>): boolean {
    const orderBy = Array.isArray(input.order_by) ? input.order_by : []
    return orderBy.some(
        (order) =>
            isPlainRecord(order) &&
            isPlainRecord(order.field) &&
            numberFromUnknown(order.field.aggregation_index) !== null,
    )
}

async function dispatchTool(
    name: string,
    input: Record<string, unknown>,
    ctx: {
        mcp: MetabaseMcpClient | null
        metabase: MetabaseServerService
        agentContext: AgentContext
        events: AgentEvent[]
        toolFailures: Record<string, number>
    },
    toolUseId: string,
): Promise<ToolResultBlock> {
    try {
        // ----- MCP tools -----
        if (isMcpTool(name)) {
            const normalizedInput = normalizeLegacyQueryInput(name, input, ctx.agentContext)
            if (name === "mcp_query") {
                const mongoArrayResult = await executeMongoArrayTopN(normalizedInput, {
                    metabase: ctx.metabase,
                    agentContext: ctx.agentContext,
                })
                if (mongoArrayResult) {
                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: mongoArrayResult,
                    }
                }
            }
            if (name === "mcp_query" && shouldUseRestForSortedAggregation(normalizedInput)) {
                const fallbackText = await executeMcpQueryFallback(normalizedInput, {
                    metabase: ctx.metabase,
                    agentContext: ctx.agentContext,
                })
                if (fallbackText) {
                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: fallbackText,
                    }
                }
            }
            if (!ctx.mcp && name === "mcp_query") {
                const fallbackText = await executeMcpQueryFallback(normalizedInput, {
                    metabase: ctx.metabase,
                    agentContext: ctx.agentContext,
                })
                if (fallbackText) {
                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: fallbackText,
                    }
                }
            }
            if (!ctx.mcp) throw new McpAuthError("MCP non disponibile in questa sessione")
            const realName = MCP_TOOL_REAL_NAME[name]
            const mcpInput =
                (name === "mcp_query" || name === "mcp_construct_query")
                    ? toAgentApiQueryInput(normalizedInput, ctx.agentContext) || normalizedInput
                    : normalizedInput
            const result = await ctx.mcp.callTool(realName, mcpInput)
            const text = maybeSortMcpResultText(
                MetabaseMcpClient.toText(result) || JSON.stringify(result.content),
                mcpInput,
            )
            if (result.isError && name === "mcp_query") {
                const fallbackText = await executeMcpQueryFallback(normalizedInput, {
                    metabase: ctx.metabase,
                    agentContext: ctx.agentContext,
                }).catch((err) => {
                    const msg = err instanceof Error ? err.message : String(err)
                    return `Fallback Metabase REST fallito: ${msg}`
                })

                if (fallbackText && !fallbackText.startsWith("Fallback Metabase REST fallito")) {
                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: fallbackText,
                    }
                }
            }
            return {
                type: "tool_result",
                tool_use_id: toolUseId,
                content: result.isError
                    ? `${text}\n\nArgomenti MCP usati: ${JSON.stringify(mcpInput)}`
                    : text,
                is_error: result.isError,
            }
        }

        // ----- Local tools -----
        if (isLocalTool(name)) {
            switch (name) {
                case "local_save_card": {
                    // Default da contesto se non specificato
                    const dbId = Number(input.database_id ?? ctx.agentContext.databaseId)
                    const collId =
                        input.collection_id === undefined
                            ? ctx.agentContext.collectionId
                            : (input.collection_id as number | null)

                    const engine = await ctx.metabase.getEngineById(dbId)
                    const visualizationType = String(input.visualization_type || "table")
                    const cardName = String(input.name)
                    const sql = typeof input.sql === "string" ? cleanAgentSql(input.sql) : ""
                    if (!sql && engine !== "mongo") throw new Error("SQL mancante per la card")

                    const colors = colorArray(input.colors)
                    const created =
                        engine === "mongo"
                            ? await (async () => {
                                const normalized = normalizeMongoPipeline(input.sql)
                                const collection =
                                    normalized.collection || resolveMongoCollection(input, ctx.agentContext)
                                if (!collection) {
                                    throw new Error("Per Mongo e obbligatorio specificare la collection.")
                                }
                                await validateNativeMongo(ctx.metabase, dbId, collection, normalized.queryText)
                                return ctx.metabase.createCard(
                                    {
                                        name: cardName,
                                        visualizationType,
                                        [`query${engine.charAt(0).toUpperCase() + engine.slice(1)}`]: {
                                            collection,
                                            query: normalized.query,
                                        },
                                        collection,
                                        dimensions: stringArray(input.dimensions),
                                        metrics: stringArray(input.metrics),
                                    },
                                    dbId,
                                    collId as number,
                                    {},
                                    colors.length ? colors : undefined,
                                )
                            })()
                            : await (async () => {
                                const validation = await validateNativeSql(ctx.metabase, dbId, sql)
                                return createNativeCardDirect({
                                    metabase: ctx.metabase,
                                    databaseId: dbId,
                                    collectionId: collId,
                                    name: cardName,
                                    sql,
                                    visualizationType,
                                    cols: validation.cols,
                                    dimensions: stringArray(input.dimensions),
                                    metrics: stringArray(input.metrics),
                                    colors,
                                })
                            })()

                    ctx.events.push({
                        type: "card_created",
                        card_id: created.id,
                        name: created.name,
                    })

                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: `Card creata: id=${created.id}, name="${created.name}", display=${visualizationType}, collection=${collId ?? "root"}${colors.length ? `, colors=[${colors.join(",")}]` : ""}.`,
                    }
                }

                case "local_save_dashboard": {
                    const collId =
                        input.collection_id === undefined
                            ? ctx.agentContext.collectionId
                            : (input.collection_id as number | null)

                    const dash = await ctx.metabase.createDashboard(
                        String(input.name),
                        collId,
                        typeof input.description === "string" ? input.description : undefined,
                    )
                    const reused = Boolean((dash as any).__reused)

                    const cardIds = (input.card_ids as number[]) || []
                    for (let i = 0; i < cardIds.length; i++) {
                        const priority = i === 0 ? "main" : i <= 2 ? "support" : "secondary"
                        await ctx.metabase.addCardToDashboard(dash.id, cardIds[i], {}, priority)
                    }

                    ctx.events.push({
                        type: "dashboard_created",
                        dashboard_id: dash.id,
                        name: dash.name,
                        url: `${ctx.metabase.getBaseUrl()}/dashboard/${dash.id}`,
                    })
                    ctx.agentContext.activeDashboardId = dash.id
                    ctx.agentContext.activeDashboardName = dash.name

                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: reused
                            ? `Dashboard "${dash.name}" gia esistente con id=${dash.id}: ho aggiunto ${cardIds.length} card a quella esistente invece di crearne una nuova. Questa e ora la dashboard attiva. Avvisa l'utente che non e una dashboard nuova.`
                            : `Dashboard "${dash.name}" creata con id=${dash.id} e ${cardIds.length} card. Questa e ora la dashboard attiva.`,
                    }
                }

                case "local_create_dashboard_from_cards": {
                    const dbId = Number(input.database_id ?? ctx.agentContext.databaseId)
                    const collId =
                        input.collection_id === undefined
                            ? ctx.agentContext.collectionId
                            : (input.collection_id as number | null)
                    const cards = Array.isArray(input.cards) ? input.cards : []
                    if (!cards.length) {
                        throw new Error("Nessuna card specificata per la dashboard")
                    }
                    const engine = await ctx.metabase.getEngineById(dbId)

                    const dashboardPalette = colorArray(input.colors)
                    const preparedCards: Array<{
                        name: string
                        sql: string
                        mongoQuery?: unknown[]
                        mongoCollection?: string
                        visualizationType: string
                        priority: "main" | "support" | "secondary"
                        cols: any[]
                        dimensions: string[]
                        metrics: string[]
                        colors: string[]
                    }> = []
                    const skippedCards: string[] = []
                    for (let i = 0; i < cards.length; i++) {
                        const rawCard = cards[i]
                        if (!isPlainRecord(rawCard)) continue
                        const sql = typeof rawCard.sql === "string" ? cleanAgentSql(rawCard.sql) : ""
                        if (!sql && engine !== "mongo") continue

                        const cardName = String(rawCard.name || `Card ${i + 1}`)
                        try {
                            const mongo =
                                engine === "mongo"
                                    ? normalizeMongoPipeline(rawCard.sql)
                                    : null
                            const mongoCollection =
                                mongo?.collection ||
                                (engine === "mongo" ? resolveMongoCollection(rawCard, ctx.agentContext) : "")
                            if (engine === "mongo" && !mongoCollection) {
                                throw new Error("Per Mongo e obbligatorio specificare la collection.")
                            }
                            const validation =
                                engine === "mongo" && mongo
                                    ? await validateNativeMongo(ctx.metabase, dbId, mongoCollection, mongo.queryText)
                                    : await validateNativeSql(ctx.metabase, dbId, sql)
                            const priority =
                                rawCard.priority === "main" ||
                                    rawCard.priority === "support" ||
                                    rawCard.priority === "secondary"
                                    ? rawCard.priority
                                    : preparedCards.length === 0
                                        ? "main"
                                        : preparedCards.length <= 2
                                            ? "support"
                                            : "secondary"
                            const cardColors = colorArray(rawCard.colors)
                            preparedCards.push({
                                name: cardName,
                                sql,
                                mongoQuery: mongo?.query,
                                mongoCollection: mongoCollection || undefined,
                                visualizationType: String(rawCard.visualization_type || "table"),
                                priority,
                                cols: validation.cols,
                                dimensions: stringArray(rawCard.dimensions),
                                metrics: stringArray(rawCard.metrics),
                                colors: cardColors.length ? cardColors : dashboardPalette,
                            })
                        } catch (err) {
                            skippedCards.push(`${cardName}: ${errorDetails(err)}`)
                        }
                    }

                    if (!preparedCards.length) {
                        throw new Error(
                            `Nessuna card valida creata per la dashboard. Errori: ${skippedCards.join(" | ")}`,
                        )
                    }
                    if (skippedCards.length) {
                        throw new Error(
                            `Alcune card del template hanno SQL non valida; non creo dashboard parziali. Errori: ${skippedCards.join(" | ")}`,
                        )
                    }

                    const dash = await ctx.metabase.createDashboard(
                        String(input.name),
                        collId,
                        typeof input.description === "string" ? input.description : undefined,
                    )
                    const reusedDash = Boolean((dash as any).__reused)

                    const createdCards: Array<{ id: number; name: string }> = []
                    for (const prepared of preparedCards) {
                        const card =
                            engine === "mongo"
                                ? await ctx.metabase.createCard(
                                    {
                                        name: prepared.name,
                                        visualizationType: prepared.visualizationType,
                                        queryMongo: {
                                            collection: prepared.mongoCollection,
                                            query: prepared.mongoQuery,
                                        },
                                        collection: prepared.mongoCollection,
                                        dimensions: prepared.dimensions,
                                        metrics: prepared.metrics,
                                    },
                                    dbId,
                                    collId,
                                    {},
                                    prepared.colors.length ? prepared.colors : undefined,
                                )
                                : await createNativeCardDirect({
                                    metabase: ctx.metabase,
                                    databaseId: dbId,
                                    collectionId: collId,
                                    name: prepared.name,
                                    visualizationType: prepared.visualizationType,
                                    sql: prepared.sql,
                                    cols: prepared.cols,
                                    dimensions: prepared.dimensions,
                                    metrics: prepared.metrics,
                                    colors: prepared.colors,
                                })
                        createdCards.push({ id: card.id, name: card.name })
                        await ctx.metabase.addCardToDashboard(dash.id, card.id, {}, prepared.priority)
                    }

                    ctx.events.push({
                        type: "dashboard_created",
                        dashboard_id: dash.id,
                        name: dash.name,
                        url: `${ctx.metabase.getBaseUrl()}/dashboard/${dash.id}`,
                    })
                    ctx.agentContext.activeDashboardId = dash.id
                    ctx.agentContext.activeDashboardName = dash.name

                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: `${reusedDash ? `Dashboard "${dash.name}" gia esistente (id=${dash.id}): ho aggiunto card a quella esistente invece di crearne una nuova` : `Dashboard "${dash.name}" creata con id=${dash.id}`} e popolata con ${createdCards.length} card: ${createdCards
                            .map((card) => `${card.name} (id=${card.id})`)
                            .join(", ")}.${skippedCards.length
                                ? ` Card saltate per SQL non valida: ${skippedCards.join(" | ")}`
                                : ""} Questa e ora la dashboard attiva.${reusedDash ? " Avvisa l'utente che non e una dashboard nuova." : ""}`,
                    }
                }

                case "local_add_card_to_dashboard": {
                    const dashboardId = numberFromUnknown(input.dashboard_id) ?? ctx.agentContext.activeDashboardId
                    const cardId = Number(input.card_id)
                    if (dashboardId === undefined || !Number.isFinite(dashboardId) || !Number.isFinite(cardId)) {
                        throw new Error("Nessuna dashboard attiva: serve dashboard_id per aggiungere una card alla dashboard.")
                    }
                    const priority =
                        input.priority === "main" ||
                            input.priority === "support" ||
                            input.priority === "secondary"
                            ? input.priority
                            : null

                    await ctx.metabase.addCardToDashboard(dashboardId, cardId, {}, priority)
                    const url = `${ctx.metabase.getBaseUrl()}/dashboard/${dashboardId}`
                    ctx.events.push({
                        type: "dashboard_updated",
                        dashboard_id: dashboardId,
                        message: `Card ${cardId} aggiunta alla dashboard.`,
                        url,
                    })
                    ctx.agentContext.activeDashboardId = dashboardId
                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: `Card ${cardId} aggiunta alla dashboard ${dashboardId}.`,
                    }
                }

                case "local_create_card_and_add_to_dashboard": {
                    const dashboardId = numberFromUnknown(input.dashboard_id) ?? ctx.agentContext.activeDashboardId
                    if (dashboardId === undefined || !Number.isFinite(dashboardId)) {
                        throw new Error("Nessuna dashboard attiva: serve dashboard_id per creare e aggiungere una card.")
                    }

                    const dbId = Number(input.database_id ?? ctx.agentContext.databaseId)
                    const collId =
                        input.collection_id === undefined
                            ? ctx.agentContext.collectionId
                            : (input.collection_id as number | null)
                    const engine = await ctx.metabase.getEngineById(dbId)
                    const visualizationType = String(input.visualization_type || "table")
                    const cardName = String(input.name)
                    const sql = typeof input.sql === "string" ? cleanAgentSql(input.sql) : ""
                    if (!sql && engine !== "mongo") throw new Error("SQL mancante per la card")

                    const colors = colorArray(input.colors)
                    const created =
                        engine === "mongo"
                            ? await (async () => {
                                const normalized = normalizeMongoPipeline(input.sql)
                                const collection =
                                    normalized.collection || resolveMongoCollection(input, ctx.agentContext)
                                if (!collection) {
                                    throw new Error("Per Mongo e obbligatorio specificare la collection.")
                                }
                                await validateNativeMongo(ctx.metabase, dbId, collection, normalized.queryText)
                                return ctx.metabase.createCard(
                                    {
                                        name: cardName,
                                        visualizationType,
                                        [`query${engine.charAt(0).toUpperCase() + engine.slice(1)}`]: {
                                            collection,
                                            query: normalized.query,
                                        },
                                        collection,
                                        dimensions: stringArray(input.dimensions),
                                        metrics: stringArray(input.metrics),
                                    },
                                    dbId,
                                    collId as number,
                                    {},
                                    colors.length ? colors : undefined,
                                )
                            })()
                            : await (async () => {
                                const validation = await validateNativeSql(ctx.metabase, dbId, sql)
                                return createNativeCardDirect({
                                    metabase: ctx.metabase,
                                    databaseId: dbId,
                                    collectionId: collId,
                                    name: cardName,
                                    sql,
                                    visualizationType,
                                    cols: validation.cols,
                                    dimensions: stringArray(input.dimensions),
                                    metrics: stringArray(input.metrics),
                                    colors,
                                })
                            })()

                    const priority =
                        input.priority === "main" ||
                            input.priority === "support" ||
                            input.priority === "secondary"
                            ? input.priority
                            : null

                    await ctx.metabase.addCardToDashboard(dashboardId, created.id, {}, priority)
                    const url = `${ctx.metabase.getBaseUrl()}/dashboard/${dashboardId}`
                    ctx.events.push({
                        type: "card_created",
                        card_id: created.id,
                        name: created.name,
                    })
                    ctx.events.push({
                        type: "dashboard_updated",
                        dashboard_id: dashboardId,
                        message: `Card "${created.name}" aggiunta alla dashboard.`,
                        url,
                    })
                    ctx.agentContext.activeDashboardId = dashboardId

                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: `Card creata e aggiunta alla dashboard ${dashboardId}: "${created.name}" (id=${created.id}).`,
                    }
                }

                case "local_remove_card_from_dashboard": {
                    const dashboardId = Number(input.dashboard_id)
                    const cardId = numberFromUnknown(input.card_id)
                    const dashcardId = numberFromUnknown(input.dashcard_id)
                    if (!Number.isFinite(dashboardId)) {
                        throw new Error("dashboard_id e obbligatorio.")
                    }
                    if (cardId === null && dashcardId === null) {
                        throw new Error("Serve card_id o dashcard_id per rimuovere una card dalla dashboard.")
                    }

                    await removeCardFromDashboard(ctx.metabase, dashboardId, { cardId, dashcardId })
                    const url = `${ctx.metabase.getBaseUrl()}/dashboard/${dashboardId}`
                    const removedLabel = cardId !== null ? `card ${cardId}` : `dashcard ${dashcardId}`
                    ctx.events.push({
                        type: "dashboard_updated",
                        dashboard_id: dashboardId,
                        message: `${removedLabel} rimossa dalla dashboard.`,
                        url,
                    })
                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: `${removedLabel} rimossa dalla dashboard ${dashboardId}.`,
                    }
                }

                case "local_replace_dashboard_card": {
                    const dashboardId = numberFromUnknown(input.dashboard_id) ?? ctx.agentContext.activeDashboardId
                    if (!dashboardId) {
                        throw new Error("Nessuna dashboard attiva: serve dashboard_id per sostituire una card.")
                    }
                    const newCardInput = isPlainRecord(input.new_card) ? input.new_card : null
                    if (!newCardInput) throw new Error("new_card mancante per la sostituzione.")

                    const oldCard = await findDashboardCard(ctx.metabase, dashboardId, {
                        cardId: numberFromUnknown(input.old_card_id ?? input.card_id),
                        cardName: typeof input.old_card_name === "string" ? input.old_card_name : "",
                    })

                    const dbId = Number(input.database_id ?? ctx.agentContext.databaseId)
                    const collId =
                        input.collection_id === undefined
                            ? ctx.agentContext.collectionId
                            : (input.collection_id as number | null)
                    const engine = await ctx.metabase.getEngineById(dbId)
                    const visualizationType = String(newCardInput.visualization_type || "table")
                    const cardName = String(newCardInput.name || "Nuova card")
                    const sql = typeof newCardInput.sql === "string" ? cleanAgentSql(newCardInput.sql) : ""
                    if (!sql && engine !== "mongo") throw new Error("SQL mancante per la nuova card.")

                    const newCardColors = colorArray(newCardInput.colors)
                    const created =
                        engine === "mongo"
                            ? await (async () => {
                                const normalized = normalizeMongoPipeline(newCardInput.sql)
                                const collection =
                                    normalized.collection || resolveMongoCollection(newCardInput, ctx.agentContext)
                                if (!collection) {
                                    throw new Error("Per Mongo e obbligatorio specificare la collection.")
                                }
                                await validateNativeMongo(ctx.metabase, dbId, collection, normalized.queryText)
                                return ctx.metabase.createCard(
                                    {
                                        name: cardName,
                                        visualizationType,
                                        queryMongo: {
                                            collection,
                                            query: normalized.query,
                                        },
                                        collection,
                                        dimensions: stringArray(newCardInput.dimensions),
                                        metrics: stringArray(newCardInput.metrics),
                                    },
                                    dbId,
                                    collId,
                                    {},
                                    newCardColors.length ? newCardColors : undefined,
                                )
                            })()
                            : await (async () => {
                                const validation = await validateNativeSql(ctx.metabase, dbId, sql)
                                return createNativeCardDirect({
                                    metabase: ctx.metabase,
                                    databaseId: dbId,
                                    collectionId: collId,
                                    name: cardName,
                                    sql,
                                    visualizationType,
                                    cols: validation.cols,
                                    dimensions: stringArray(newCardInput.dimensions),
                                    metrics: stringArray(newCardInput.metrics),
                                    colors: newCardColors,
                                })
                            })()

                    await removeCardFromDashboard(ctx.metabase, dashboardId, {
                        cardId: oldCard.cardId,
                        dashcardId: oldCard.dashcardId,
                    })
                    const priority =
                        newCardInput.priority === "main" ||
                            newCardInput.priority === "support" ||
                            newCardInput.priority === "secondary"
                            ? newCardInput.priority
                            : oldCard.priority
                    await ctx.metabase.addCardToDashboard(dashboardId, created.id, {}, priority)

                    const url = `${ctx.metabase.getBaseUrl()}/dashboard/${dashboardId}`
                    ctx.events.push({
                        type: "card_created",
                        card_id: created.id,
                        name: created.name,
                    })
                    ctx.events.push({
                        type: "dashboard_updated",
                        dashboard_id: dashboardId,
                        message: `Card ${oldCard.cardId} sostituita con "${created.name}".`,
                        url,
                    })
                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: `Card sostituita nella dashboard ${dashboardId}: rimossa card ${oldCard.cardId}, aggiunta "${created.name}" (id=${created.id}).`,
                    }
                }

                case "local_set_visualization": {
                    const cardId = Number(input.card_id)
                    const display = String(input.visualization_type)
                    const dimensions = stringArray(input.dimensions)
                    const metrics = stringArray(input.metrics)
                    const colors = colorArray(input.colors)
                    const payload: Record<string, unknown> = { display }
                    if (dimensions.length || metrics.length || colors.length) {
                        const current = await ctx.metabase.request(`/card/${cardId}`)
                        payload.visualization_settings = {
                            ...(isPlainRecord(current.visualization_settings) ? current.visualization_settings : {}),
                            ...buildVisualizationSettings(display, [], dimensions, metrics, colors),
                        }
                    }
                    await ctx.metabase.request(`/card/${cardId}`, {
                        method: "PUT",
                        body: JSON.stringify(payload),
                    })
                    ctx.events.push({
                        type: "viz_updated",
                        card_id: cardId,
                        visualization_type: display,
                    })
                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: `Visualizzazione card ${cardId} aggiornata a "${display}"${colors.length ? ` con colors=[${colors.join(",")}]` : ""}.`,
                    }
                }

                case "local_update_card": {
                    const cardId = Number(input.card_id)
                    if (!Number.isFinite(cardId)) {
                        throw new Error("card_id e obbligatorio per aggiornare una card.")
                    }
                    const current = await ctx.metabase.request(`/card/${cardId}`)
                    const dbId = Number(input.database_id ?? current?.dataset_query?.database ?? ctx.agentContext.databaseId)
                    const engine = await ctx.metabase.getEngineById(dbId)
                    const display = String(input.visualization_type || current?.display || "table")
                    const name = typeof input.name === "string" && input.name.trim()
                        ? input.name.trim()
                        : String(current?.name || `Card ${cardId}`)
                    const dimensions = stringArray(input.dimensions)
                    const metrics = stringArray(input.metrics)
                    const colors = colorArray(input.colors)
                    const payload: Record<string, unknown> = {
                        name,
                        display,
                        description: typeof input.description === "string" ? input.description : current?.description,
                    }

                    const hasNewQuery = typeof input.sql === "string" && input.sql.trim().length > 0
                    if (hasNewQuery) {
                        if (engine === "mongo") {
                            const normalized = normalizeMongoPipeline(input.sql)
                            const collection =
                                normalized.collection || resolveMongoCollection(input, ctx.agentContext)
                            if (!collection) {
                                throw new Error("Per Mongo e obbligatorio specificare la collection.")
                            }
                            const validation = await validateNativeMongo(ctx.metabase, dbId, collection, normalized.queryText)
                            payload.dataset_query = {
                                database: dbId,
                                type: "native",
                                native: {
                                    collection,
                                    query: normalized.queryText,
                                    "template-tags": {},
                                },
                            }
                            payload.visualization_settings = buildVisualizationSettings(
                                display,
                                validation.cols,
                                dimensions,
                                metrics,
                                colors,
                            )
                        } else {
                            const sql = cleanAgentSql(String(input.sql))
                            const validation = await validateNativeSql(ctx.metabase, dbId, sql)
                            payload.dataset_query = {
                                database: dbId,
                                type: "native",
                                native: {
                                    query: sql,
                                    "template-tags": {},
                                },
                            }
                            payload.visualization_settings = buildVisualizationSettings(
                                display,
                                validation.cols,
                                dimensions,
                                metrics,
                                colors,
                            )
                        }
                    } else if (dimensions.length || metrics.length || colors.length || input.visualization_type) {
                        payload.visualization_settings = {
                            ...(isPlainRecord(current.visualization_settings) ? current.visualization_settings : {}),
                            ...buildVisualizationSettings(display, [], dimensions, metrics, colors),
                        }
                    }

                    await ctx.metabase.request(`/card/${cardId}`, {
                        method: "PUT",
                        body: JSON.stringify(payload),
                    })
                    ctx.events.push({
                        type: "viz_updated",
                        card_id: cardId,
                        visualization_type: display,
                    })
                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: `Card aggiornata: id=${cardId}, name="${name}", display=${display}.`,
                    }
                }

                case "local_archive_card": {
                    const cardId = Number(input.card_id)
                    if (!Number.isFinite(cardId)) {
                        throw new Error("card_id e obbligatorio per archiviare una card.")
                    }
                    await ctx.metabase.request(`/card/${cardId}`, {
                        method: "PUT",
                        body: JSON.stringify({ archived: true }),
                    })
                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: `Card ${cardId} archiviata. Per ripristinarla puoi de-archiviarla dall'interfaccia Metabase.`,
                    }
                }

                case "local_archive_dashboard": {
                    const dashboardId =
                        numberFromUnknown(input.dashboard_id) ?? ctx.agentContext.activeDashboardId
                    if (!dashboardId || !Number.isFinite(dashboardId)) {
                        throw new Error(
                            "dashboard_id e obbligatorio (o serve una dashboard attiva) per archiviare una dashboard.",
                        )
                    }
                    await ctx.metabase.request(`/dashboard/${dashboardId}`, {
                        method: "PUT",
                        body: JSON.stringify({ archived: true }),
                    })
                    if (ctx.agentContext.activeDashboardId === dashboardId) {
                        ctx.agentContext.activeDashboardId = undefined
                        ctx.agentContext.activeDashboardName = undefined
                    }
                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: `Dashboard ${dashboardId} archiviata. Le card sottostanti restano disponibili in collection.`,
                    }
                }

                case "local_update_dashcard_layout": {
                    const dashboardId =
                        numberFromUnknown(input.dashboard_id) ?? ctx.agentContext.activeDashboardId
                    if (!dashboardId || !Number.isFinite(dashboardId)) {
                        throw new Error(
                            "dashboard_id obbligatorio (o serve una dashboard attiva) per aggiornare il layout.",
                        )
                    }
                    const targetCardId = numberFromUnknown(input.card_id)
                    const targetDashcardId = numberFromUnknown(input.dashcard_id)
                    if (targetCardId === null && targetDashcardId === null) {
                        throw new Error("Serve card_id o dashcard_id per identificare la dashcard da aggiornare.")
                    }

                    const dash = await ctx.metabase.request(`/dashboard/${dashboardId}`)
                    const layout: any[] = Array.isArray(dash.dashcards)
                        ? dash.dashcards
                        : Array.isArray(dash.cards)
                            ? dash.cards
                            : []

                    const matchIdx = layout.findIndex((dashcard: any) => {
                        const currentCardId = numberFromUnknown(dashcard?.card_id ?? dashcard?.card?.id)
                        const currentDashcardId = numberFromUnknown(dashcard?.id)
                        return (
                            (targetDashcardId !== null && currentDashcardId === targetDashcardId) ||
                            (targetCardId !== null && currentCardId === targetCardId)
                        )
                    })
                    if (matchIdx === -1) {
                        throw new Error("Dashcard non trovata nella dashboard indicata.")
                    }

                    const dashcard = layout[matchIdx]
                    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
                    const newSizeX = numberFromUnknown(input.size_x)
                    const newSizeY = numberFromUnknown(input.size_y)
                    const newRow = numberFromUnknown(input.row)
                    const newCol = numberFromUnknown(input.col)

                    const updated = { ...dashcard }
                    if (newSizeX !== null) updated.size_x = clamp(Math.round(newSizeX), 1, 24)
                    if (newSizeY !== null) updated.size_y = Math.max(1, Math.round(newSizeY))
                    if (newRow !== null) updated.row = Math.max(0, Math.round(newRow))
                    if (newCol !== null) updated.col = clamp(Math.round(newCol), 0, 23)

                    // Verifica che la card non esca dalla griglia 24-col
                    if ((updated.col ?? 0) + (updated.size_x ?? 1) > 24) {
                        throw new Error(
                            `Layout invalido: col(${updated.col}) + size_x(${updated.size_x}) > 24. Riduci size_x o col.`,
                        )
                    }

                    const newLayout = [...layout]
                    newLayout[matchIdx] = updated

                    await ctx.metabase.request(`/dashboard/${dashboardId}`, {
                        method: "PUT",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            dashcards: newLayout,
                            parameters: Array.isArray(dash.parameters) ? dash.parameters : [],
                        }),
                    })

                    const url = `${ctx.metabase.getBaseUrl()}/dashboard/${dashboardId}`
                    ctx.events.push({
                        type: "dashboard_updated",
                        dashboard_id: dashboardId,
                        message: `Layout dashcard aggiornato (row=${updated.row}, col=${updated.col}, size=${updated.size_x}x${updated.size_y}).`,
                        url,
                    })
                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: `Dashcard aggiornata: row=${updated.row}, col=${updated.col}, size=${updated.size_x}x${updated.size_y}.`,
                    }
                }

                case "local_add_text_card_to_dashboard": {
                    const dashboardId =
                        numberFromUnknown(input.dashboard_id) ?? ctx.agentContext.activeDashboardId
                    if (!dashboardId || !Number.isFinite(dashboardId)) {
                        throw new Error(
                            "dashboard_id obbligatorio (o serve una dashboard attiva) per aggiungere una text card.",
                        )
                    }
                    const text = String(input.text || "").trim()
                    if (!text) throw new Error("text obbligatorio per la card di testo.")
                    const isTitle = Boolean(input.is_title)

                    await ctx.metabase.addTextCardToDashboard(dashboardId, text, isTitle)

                    const url = `${ctx.metabase.getBaseUrl()}/dashboard/${dashboardId}`
                    ctx.events.push({
                        type: "dashboard_updated",
                        dashboard_id: dashboardId,
                        message: `${isTitle ? "Titolo" : "Nota"} aggiunto/a alla dashboard.`,
                        url,
                    })
                    return {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: `${isTitle ? "Titolo" : "Nota"} aggiunto/a alla dashboard ${dashboardId}: "${text.slice(0, 80)}${text.length > 80 ? "..." : ""}".`,
                    }
                }

            }
        }

        return {
            type: "tool_result",
            tool_use_id: toolUseId,
            content: `Tool "${name}" non implementato.`,
            is_error: true,
        }
    } catch (err) {
        const msg = errorDetails(err)
        const failures = (ctx.toolFailures[name] ?? 0) + 1
        ctx.toolFailures[name] = failures
        ctx.events.push({ type: "tool_error", tool: name, message: userSafeError(err) })
        if (name === "local_create_dashboard_from_cards" && failures > 2) {
            return {
                type: "tool_result",
                tool_use_id: toolUseId,
                content:
                    `Errore eseguendo ${name}: ${msg}\n\n` +
                    "Limite raggiunto: ho gia rimandato l'errore al modello per 2 rigenerazioni. " +
                    "Non riprovo per evitare duplicati o loop.",
            }
        }
        return {
            type: "tool_result",
            tool_use_id: toolUseId,
            content:
                `Errore eseguendo ${name}: ${msg}` +
                (name === "local_create_dashboard_from_cards"
                    ? `\n\nRigenera le SQL usando questo errore. Tentativo di correzione ${failures}/2.`
                    : ""),
            is_error: true,
        }
    }
}

// ----------------------------------------------------------------------------
// Anthropic Messages API
// ----------------------------------------------------------------------------

/**
 * Applica cache_control breakpoints sull'array tools (ultimo tool) e
 * sul primo user message contenente <context>. Tutto il resto della
 * conversazione resta inalterato. Cosi il prefisso stabile
 * [system + tools + context] viene cached e le successive call API
 * costano ~10% del prezzo normale su quei tokens.
 *
 * Anthropic permette fino a 4 cache breakpoints. Qui ne usiamo 3:
 *   - system prompt (gestito a parte in callClaude)
 *   - tools array (ultimo tool)
 *   - primo user msg con <context>
 *
 * NB: la trasformazione e applicata solo al payload Anthropic; la
 * conversation passata in giro nel resto del codice resta in formato
 * "stringa" cosi tutti i check tipo content.startsWith("<context>")
 * continuano a funzionare.
 */
function applyCacheBreakpoints(
    tools: AnthropicToolDef[],
    messages: AnthropicMessage[],
): {
    tools: any[]
    messages: AnthropicMessage[]
} {
    // ---- Tools: cache_control sull'ultimo elemento ----
    const cachedTools: any[] = tools.map((tool, idx) => {
        if (idx === tools.length - 1) {
            return { ...tool, cache_control: { type: "ephemeral" } }
        }
        return tool
    })

    // ---- Messages: cache_control sul primo user msg con <context> ----
    let contextCached = false
    const cachedMessages: AnthropicMessage[] = messages.map((msg) => {
        if (contextCached || msg.role !== "user") return msg

        // Caso: content e una stringa che inizia con <context>
        if (typeof msg.content === "string" && msg.content.startsWith("<context>")) {
            contextCached = true
            return {
                ...msg,
                content: [
                    {
                        type: "text",
                        text: msg.content,
                        cache_control: { type: "ephemeral" },
                    } as any,
                ],
            }
        }

        // Caso: content e gia un array di blocchi e il primo blocco e <context>
        if (Array.isArray(msg.content) && msg.content.length > 0) {
            const first = msg.content[0]
            if (
                first.type === "text" &&
                typeof first.text === "string" &&
                first.text.startsWith("<context>")
            ) {
                contextCached = true
                const newBlocks = msg.content.map((b, i) =>
                    i === 0 ? ({ ...b, cache_control: { type: "ephemeral" } } as any) : b,
                )
                return { ...msg, content: newBlocks }
            }
        }

        return msg
    })

    return { tools: cachedTools, messages: cachedMessages }
}

async function callClaude(
    apiKey: string,
    model: string,
    messages: AnthropicMessage[],
): Promise<AnthropicResponse> {
    const baseUrl = process.env.CLAUDE_BASE_URL || "https://api.anthropic.com"

    // Applica breakpoint per cachare [system + tools + context]
    const { tools: cachedTools, messages: cachedMessages } =
        applyCacheBreakpoints(ALL_TOOLS, messages)

    const res = await fetch(`${baseUrl}/v1/messages`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01",
            // Cache su system + tools + context (input statico per tutta la conversazione)
            "anthropic-beta": "prompt-caching-2024-07-31",
        },
        body: JSON.stringify({
            model,
            max_tokens: 4096,
            temperature: 0.2,
            // Breakpoint 1: system prompt (statico, ~5KB)
            system: [
                {
                    type: "text",
                    text: getSystemPrompt("claude"),
                    cache_control: { type: "ephemeral" },
                },
            ],
            // Breakpoint 2: tools (cache_control sull'ultimo)
            tools: cachedTools,
            // Breakpoint 3: primo user message con <context>
            messages: cachedMessages,
        }),
    })

    const json = (await res.json().catch(() => ({}))) as AnthropicResponse
    if (!res.ok) {
        const err = json?.error?.message || res.statusText
        throw new Error(`Anthropic API error: ${err}`)
    }
    return json
}

function contentToText(content: string | ContentBlock[]): string {
    if (typeof content === "string") return content
    return content
        .map((block) => {
            if (block.type === "text") return block.text
            if (block.type === "tool_result") {
                return typeof block.content === "string"
                    ? block.content
                    : block.content.map((b) => b.text).join("\n")
            }
            return ""
        })
        .filter(Boolean)
        .join("\n")
}

function toOpenAITools() {
    return ALL_TOOLS.map((tool) => ({
        type: "function" as const,
        function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.input_schema,
        },
    }))
}

function toOpenAIMessages(messages: AnthropicMessage[]): OpenAIChatMessage[] {
    const out: OpenAIChatMessage[] = [
        { role: "system", content: getSystemPrompt("openai") },
    ]

    for (const msg of messages) {
        if (typeof msg.content === "string") {
            out.push({ role: msg.role, content: msg.content })
            continue
        }

        if (msg.role === "assistant") {
            const text = msg.content
                .filter((b): b is TextBlock => b.type === "text")
                .map((b) => b.text)
                .join("\n")
            const toolCalls = msg.content
                .filter((b): b is ToolUseBlock => b.type === "tool_use")
                .map((b) => ({
                    id: b.id,
                    type: "function" as const,
                    function: {
                        name: b.name,
                        arguments: JSON.stringify(b.input || {}),
                    },
                }))

            out.push({
                role: "assistant",
                content: text || null,
                ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
            })
            continue
        }

        for (const block of msg.content) {
            if (block.type === "tool_result") {
                out.push({
                    role: "tool",
                    tool_call_id: block.tool_use_id,
                    content: contentToText([block]),
                })
            } else if (block.type === "text") {
                out.push({ role: "user", content: block.text })
            }
        }
    }

    return out
}

function safeParseToolArgs(raw: string | Record<string, unknown> | undefined): Record<string, unknown> {
    if (!raw) return {}
    if (typeof raw === "object") return raw
    try {
        const parsed = JSON.parse(raw)
        return parsed && typeof parsed === "object" ? parsed : {}
    } catch {
        return {}
    }
}

async function callOpenAI(
    apiKey: string,
    baseUrl: string,
    model: string,
    messages: AnthropicMessage[],
    enableTools = true,
): Promise<AnthropicResponse> {
    const useCompletionTokens = /^(o\d|gpt-5|gpt-4\.1|gpt-4o)/i.test(model)
    const body: Record<string, unknown> = {
        model,
        temperature: 0.2,
        ...(useCompletionTokens ? { max_completion_tokens: 4096 } : { max_tokens: 4096 }),
        messages: toOpenAIMessages(messages),
    }
    if (enableTools) {
        body.tools = toOpenAITools()
        body.tool_choice = "auto"
    }

    const call = async (requestBody: Record<string, unknown>) => {
        const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/chat/completions`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify(requestBody),
        })
        const json = (await res.json().catch(() => ({}))) as OpenAIChatResponse & {
            error?: { message?: string; param?: string; code?: string }
        }
        return { res, json }
    }

    let { res, json } = await call(body)
    const unsupportedParam = json?.error?.code === "unsupported_parameter" ? json.error.param : undefined
    const unsupportedTemperature =
        !res.ok &&
        typeof json?.error?.message === "string" &&
        /temperature/i.test(json.error.message) &&
        /default|1/i.test(json.error.message)
    if (!res.ok && (unsupportedParam || unsupportedTemperature)) {
        const retryBody = { ...body }
        if (unsupportedParam) delete retryBody[unsupportedParam]
        if (unsupportedParam === "max_tokens") {
            delete retryBody.max_tokens
            retryBody.max_completion_tokens = 4096
        }
        if (unsupportedTemperature) {
            delete retryBody.temperature
        }
        ; ({ res, json } = await call(retryBody))
    }
    if (!res.ok) {
        throw new Error(`OpenAI API error: ${json?.error?.message || res.statusText}`)
    }

    const message = json.choices?.[0]?.message || {}
    const content: ContentBlock[] = []
    if (message.content) content.push({ type: "text", text: message.content })
    for (const call of message.tool_calls || []) {
        content.push({
            type: "tool_use",
            id: call.id,
            name: call.function.name,
            input: safeParseToolArgs(call.function.arguments),
        })
    }

    return {
        id: "openai",
        role: "assistant",
        content,
        stop_reason: message.tool_calls?.length ? "tool_use" : "end_turn",
    }
}

function isOllamaDotComHost(host: string) {
    const h = host.toLowerCase()
    return h === "https://ollama.com" || h.startsWith("https://ollama.com/")
}

async function callOllama(
    host: string,
    apiKey: string | undefined,
    model: string,
    messages: AnthropicMessage[],
    enableTools = true,
): Promise<AnthropicResponse> {
    const normalizedHost = host.replace(/\/+$/, "")
    const headers: Record<string, string> = { "Content-Type": "application/json" }
    if (isOllamaDotComHost(normalizedHost)) {
        if (!apiKey) throw new Error("OLLAMA_API_KEY non configurata")
        headers.Authorization = `Bearer ${apiKey}`
    }

    const body: Record<string, unknown> = {
        model,
        stream: false,
        messages: toOllamaMessages(messages),
        options: { temperature: 0.2 },
    }
    if (enableTools) body.tools = toOpenAITools()

    const res = await fetch(`${normalizedHost}/api/chat`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
    })

    const json = (await res.json().catch(() => ({}))) as OllamaChatResponse
    if (!res.ok) {
        throw new Error(`Ollama API error: ${json?.error || res.statusText}`)
    }

    const content: ContentBlock[] = []
    if (json.message?.content) content.push({ type: "text", text: json.message.content })

    for (const [index, call] of (json.message?.tool_calls || []).entries()) {
        const fn = call.function
        if (!fn?.name) continue
        content.push({
            type: "tool_use",
            id: `ollama_tool_${Date.now()}_${index}`,
            name: fn.name,
            input: safeParseToolArgs(fn.arguments),
        })
    }

    return {
        id: "ollama",
        role: "assistant",
        content,
        stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
    }
}

function toOllamaMessages(messages: AnthropicMessage[]) {
    const out: any[] = [
        { role: "system", content: getSystemPrompt("ollama") },
    ]

    for (const msg of messages) {
        if (typeof msg.content === "string") {
            out.push({ role: msg.role, content: msg.content })
            continue
        }

        if (msg.role === "assistant") {
            const text = msg.content
                .filter((b): b is TextBlock => b.type === "text")
                .map((b) => b.text)
                .join("\n")
            const toolCalls = msg.content
                .filter((b): b is ToolUseBlock => b.type === "tool_use")
                .map((b) => ({
                    function: {
                        name: b.name,
                        arguments: b.input || {},
                    },
                }))
            out.push({
                role: "assistant",
                content: text || "",
                ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
            })
            continue
        }

        for (const block of msg.content) {
            if (block.type === "tool_result") {
                out.push({
                    role: "user",
                    content: `Risultato tool ${block.tool_use_id}:\n${contentToText([block])}`,
                })
            } else if (block.type === "text") {
                out.push({ role: "user", content: block.text })
            }
        }
    }

    return out
}

async function callAgentModel(args: {
    provider: AgentProvider
    messages: AnthropicMessage[]
    aiSettings: any
    enableTools?: boolean
}): Promise<AnthropicResponse> {
    const { provider, messages, aiSettings, enableTools = true } = args

    if (provider === "openai") {
        const apiKey = process.env.OPENAI_API_KEY
        if (!apiKey) throw new Error("OpenAI API key not configured")
        return callOpenAI(
            apiKey,
            process.env.OPENAI_BASE_URL || aiSettings?.openai?.baseUrl || "https://api.openai.com/v1",
            process.env.OPENAI_MODEL || aiSettings?.openai?.model || "gpt-4o-mini",
            messages,
            enableTools,
        )
    }

    if (provider === "ollama") {
        return callOllama(
            process.env.OLLAMA_BASE_URL || aiSettings?.ollama?.baseUrl || "http://localhost:11434",
            process.env.OLLAMA_API_KEY,
            process.env.OLLAMA_MODEL || aiSettings?.ollama?.model || "gpt-oss:120b-cloud",
            messages,
            enableTools,
        )
    }

    const apiKey = process.env.CLAUDE_API_KEY || process.env.ANTHROPIC_API_KEY
    if (!apiKey) throw new Error("Claude API key not configured")
    return callClaude(apiKey, process.env.CLAUDE_MODEL || "claude-sonnet-4-20250514", messages)
}

async function synthesizeFinalAnswer(args: {
    provider: AgentProvider
    conversation: AnthropicMessage[]
    aiSettings: any
}): Promise<string> {
    const { provider, conversation, aiSettings } = args
    const synthesisConversation: AnthropicMessage[] = [
        ...conversation,
        {
            role: "user",
            content:
                "Usa i risultati dei tool gia ricevuti e rispondi ora all'utente in italiano. " +
                "Non chiamare altri tool. Rispondi in massimo 3 frasi brevi. " +
                "Niente tabelle markdown, niente elenchi lunghi, niente sezioni 'prossimi passi' se non richieste. " +
                "Se hai creato o modificato qualcosa, indica solo nome, id e cosa e cambiato. " +
                "Se i dati non bastano, spiega cosa manca in modo sintetico.",
        },
    ]

    const resp = await callAgentModel({
        provider,
        messages: synthesisConversation,
        aiSettings,
        enableTools: false,
    })

    return resp.content
        .filter((b): b is TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim()
}

// ----------------------------------------------------------------------------
// Route handler
// ----------------------------------------------------------------------------

const MAX_AGENT_ITERATIONS = 8
const INTERNAL_AGENT_INSTRUCTION_PREFIX = "[internal-agent-instruction]"

function isInternalAgentInstruction(content: unknown): boolean {
    if (typeof content !== "string") return false
    const trimmed = content.trim()
    return (
        trimmed.startsWith(INTERNAL_AGENT_INSTRUCTION_PREFIX) ||
        trimmed.startsWith("La richiesta dell'utente") ||
        trimmed.startsWith("Hai di nuovo") ||
        trimmed.startsWith("L'utente ha confermato") ||
        trimmed.startsWith("Il tool ha restituito") ||
        trimmed.startsWith("La domanda riguarda")
    )
}

function pushInternalAgentInstruction(conversation: AnthropicMessage[], content: string) {
    conversation.push({
        role: "user",
        content: `${INTERNAL_AGENT_INSTRUCTION_PREFIX} ${content}`,
    })
}

function stripInternalAgentMessages(messages: AnthropicMessage[]): AnthropicMessage[] {
    return messages.filter((message) => !isInternalAgentInstruction(message.content))
}

function isChartCreationRequest(messages: AnthropicMessage[]): boolean {
    const lastUser = [...messages].reverse().find((message) => message.role === "user")
    const content = typeof lastUser?.content === "string" ? lastUser.content.toLowerCase() : ""
    return /\b(grafico|visualizza|visualizzazione|fammi\s+il\s+grafico|crea\s+grafico|fammi\s+una\s+card|salva\s+.*card|genera(?:mi)?\s+.*card|crea\s+.*card|generalo)\b/i.test(content)
}

function isStandaloneCardRequest(messages: AnthropicMessage[]): boolean {
    const lastUser = [...messages].reverse().find((message) => message.role === "user")
    const content = typeof lastUser?.content === "string" ? lastUser.content.toLowerCase() : ""
    if (!content) return false
    if (/\b(report|dashboard|dash)\b/i.test(content)) return false
    if (/\b(aggiungi|aggiungere|inserisci|inserire)\b/i.test(content)) return false
    return /\b(solo\s+una\s+card|una\s+card|card|grafico|visualizzazione|generalo|genera(?:mi)?\b|crea(?:mi)?\b)\b/i.test(content)
}

function isDashboardCreationRequest(messages: AnthropicMessage[]): boolean {
    const lastUser = [...messages].reverse().find((message) => message.role === "user")
    const content = typeof lastUser?.content === "string" ? lastUser.content.toLowerCase() : ""
    if (/\b(aggiungi|aggiungere|inserisci|inserire)\b.*\b(card|grafico|visualizzazione|kpi)\b/i.test(content)) {
        return false
    }
    return /\b(report|dashboard|dash|fatti\s+una\s+dash|creami\s+una\s+dashboard|crea\s+.*dashboard)\b/i.test(content)
}

function isDashboardAddCardRequest(messages: AnthropicMessage[]): boolean {
    const lastUser = [...messages].reverse().find((message) => message.role === "user")
    const content = typeof lastUser?.content === "string" ? lastUser.content.toLowerCase() : ""
    return /\b(aggiungi|aggiungere|inserisci|inserire)\b.*\b(card|grafico|visualizzazione|kpi)\b|\b(card|grafico|visualizzazione|kpi)\b.*\b(alla|nella|al|nel)\s+(dashboard|dash|report)\b/i.test(content)
}

function isProceedConfirmation(messages: AnthropicMessage[]): boolean {
    const lastUser = [...messages].reverse().find((message) => message.role === "user")
    const content = typeof lastUser?.content === "string" ? lastUser.content.trim().toLowerCase() : ""
    return /^(procedi|s[iì]|ok|va bene|certo|fallo)$/i.test(content)
}

function isDeferringInsteadOfProceeding(text: string): boolean {
    return /sarebbe utile|sarebbe necessario|per capire meglio.*analizz|posso analizz|potremmo analizz|utile analizzare/i.test(text)
}

function isRevenueQuestion(messages: AnthropicMessage[]): boolean {
    const relevantUserTexts = [...messages]
        .reverse()
        .filter((message) => message.role === "user" && typeof message.content === "string")
        .map((message) => (message.content as string).trim())
        .filter((content) => {
            if (!content || content.startsWith("<context>")) return false
            if (isInternalAgentInstruction(content)) return false
            return true
        })
        .slice(0, 4)
        .join("\n")
        .toLowerCase()
    return /\b(fatturato|ricav[io]|vendit[ae]|incass[io]|revenue|sales)\b/i.test(relevantUserTexts)
}

function isCountOnlyRevenueText(text: string): boolean {
    const normalized = text.toLowerCase()
    if (!/\b(conteggio|count|numero di fatture|numero fatture|numero transazioni)\b/i.test(normalized)) {
        return false
    }
    return !/\b(payment|pagament[io]|importo|amount|fatturato|ricav[io]|revenue|sales|sum|somma|totale_pagamenti|total_payment)\b/i.test(normalized)
}

function hasRevenueMonetarySignal(text: string): boolean {
    return /\b(payment|pagament[io]|importo|amount|fatturato|ricav[io]|revenue|sales|sum|somma|avg|media|totale_pagamenti|total_payment)\b|SUM\s*\(/i.test(text)
}

function hasCountOnlyRevenueToolResult(results: ToolResultBlock[]): boolean {
    const combinedText = results.map((result) => contentToText([result])).join("\n")
    if (hasRevenueMonetarySignal(combinedText)) return false

    return results.some((result) => {
        const text = contentToText([result])
        return /Colonne:\s*\[[^\]]*Conteggio/i.test(text) && isCountOnlyRevenueText(text)
    })
}

function isRevenueMetricDeferral(text: string): boolean {
    return /conteggio.*non.*somma|metrica.*conteggio|risultato.*sbagliat|non possiamo fidarci/i.test(text)
}

export async function POST(request: NextRequest) {
    try {
        const guard = await requireMetabaseSessionInProd()
        if (guard) return guard

        const body = await request.json().catch(() => ({}))
        const aiSettings = body?.aiSettings || {}
        const provider: AgentProvider =
            aiSettings?.model === "ollama"
                ? "ollama"
                : aiSettings?.model === "claude"
                    ? "claude"
                    : "openai"
        const incomingMessages: AnthropicMessage[] = Array.isArray(body?.messages)
            ? body.messages
            : []
        const databaseId = Number(body?.databaseId)
        const collectionId =
            body?.collectionId === undefined || body?.collectionId === null
                ? null
                : Number(body.collectionId)
        const tableIds: number[] = Array.isArray(body?.tableIds)
            ? body.tableIds.map((x: unknown) => Number(x)).filter((x: number) => !Number.isNaN(x))
            : []
        const activeDashboard =
            isPlainRecord(body?.activeDashboard) && numberFromUnknown(body.activeDashboard.id) !== null
                ? {
                    id: numberFromUnknown(body.activeDashboard.id) as number,
                    name: typeof body.activeDashboard.name === "string" ? body.activeDashboard.name : undefined,
                }
                : findLatestDashboardEvent(incomingMessages)

        if (!databaseId || Number.isNaN(databaseId)) {
            return NextResponse.json(
                { error: "databaseId mancante o invalido" },
                { status: 400 },
            )
        }
        if (tableIds.length === 0) {
            return NextResponse.json(
                {
                    error:
                        "tableIds richiesti: l'agent ha bisogno di sapere su quali tabelle lavorare. " +
                        "Seleziona almeno una tabella nello step di setup.",
                },
                { status: 400 },
            )
        }

        // ---- Auth Metabase: API key preferita, sessione browser come fallback ----
        const auth = await getMetabaseAuthContext()

        if (!auth) {
            return NextResponse.json(
                { error: "Autenticazione Metabase mancante", code: "AUTH_REQUIRED" },
                { status: 401 },
            )
        }

        const oauthToken = auth.mcpOauthToken
        const sessionCookie = auth.sessionCookie
        const metabase = new MetabaseServerService({
            metabaseUrl: auth.metabaseUrl,
            auth,
        })

        // ---- Determina se è il primo turno e costruisci contesto ----
        // Il frontend ci passa `messages` come array che NON contiene mai il
        // blocco <context>: lo aggiungiamo qui all'inizio se è la prima volta.
        const isFirstTurn = !incomingMessages.some(
            (m) =>
                m.role === "user" &&
                typeof m.content === "string" &&
                m.content.startsWith("<context>"),
        )

        let agentContext: AgentContext
        try {
            agentContext = await buildContext(metabase, databaseId, collectionId, tableIds)
            if (activeDashboard) {
                agentContext.activeDashboardId = activeDashboard.id
                agentContext.activeDashboardName = activeDashboard.name
            }
        } catch (err) {
            return NextResponse.json(
                {
                    error: `Errore nel caricare il contesto Metabase: ${err instanceof Error ? err.message : err}`,
                },
                { status: 500 },
            )
        }

        // ---- Setup MCP client ----
        let mcp: MetabaseMcpClient | null = null
        try {
            mcp = getMetabaseMcpClient({ oauthToken, sessionCookie })
            await mcp.connect()
        } catch (err) {
            console.warn("[agent] MCP non disponibile:", err)
            mcp = null
        }

        // ---- Costruisci la conversazione iniziale ----
        let conversation: AnthropicMessage[]
        if (isFirstTurn) {
            const contextText = serializeContext(agentContext)
            conversation = [
                { role: "user", content: contextText },
                {
                    role: "assistant",
                    content:
                        "Ricevuto il contesto. Sono pronto, dimmi cosa vuoi esplorare nel database.",
                },
                ...incomingMessages,
            ]
        } else {
            conversation = stripInternalAgentMessages(incomingMessages)
        }

        // ---- Loop ----
        const events: AgentEvent[] = []
        const toolFailures: Record<string, number> = {}
        let finalText = ""
        const proceedConfirmation = provider === "ollama" && isProceedConfirmation(conversation)
        let proceedDeferralRetries = 0
        let revenueMetricRetries = 0

        if (isDashboardAddCardRequest(conversation)) {
            pushInternalAgentInstruction(
                conversation,
                "La richiesta e di aggiungere una card/grafico alla dashboard attiva. " +
                    "Crea prima la nuova card con local_save_card, poi aggiungila con local_add_card_to_dashboard. " +
                    "Non creare una nuova dashboard e non sostituire card esistenti, salvo richiesta esplicita di sostituzione.",
            )
        }

        if (isStandaloneCardRequest(conversation)) {
            pushInternalAgentInstruction(
                conversation,
                "La richiesta e di creare una card/grafico standalone. Usa local_save_card. " +
                    "Non usare local_create_dashboard_from_cards, local_save_dashboard, local_create_card_and_add_to_dashboard o local_replace_dashboard_card, " +
                    "salvo richiesta esplicita di dashboard, aggiunta alla dashboard o sostituzione.",
            )
        }

        if (proceedConfirmation) {
            conversation.push({
                role: "user",
                content:
                    "L'utente ha confermato con 'procedi/ok/sì'. Devi eseguire l'approfondimento o la query proposta nel tuo messaggio precedente. " +
                    "Non ripetere la metrica iniziale se avevi proposto un'analisi diversa (es. piani account, cancellazioni, importo medio per fattura, segmenti, paesi, coorti). " +
                    "Non rispondere con 'sarebbe utile': chiama i tool ora.",
            })
        }

        for (let iter = 0; iter < MAX_AGENT_ITERATIONS; iter++) {
            const resp = await callAgentModel({ provider, messages: conversation, aiSettings })

            conversation.push({ role: "assistant", content: resp.content })

            if (resp.stop_reason === "end_turn" || resp.stop_reason === "stop_sequence") {
                finalText = resp.content
                    .filter((b): b is TextBlock => b.type === "text")
                    .map((b) => b.text)
                    .join("\n")
                if (
                    isRevenueQuestion(conversation) &&
                    revenueMetricRetries < 2 &&
                    (isCountOnlyRevenueText(finalText) || isRevenueMetricDeferral(finalText))
                ) {
                    revenueMetricRetries += 1
                    conversation.push({
                        role: "user",
                        content:
                            "La domanda riguarda fatturato/ricavi/vendite. Non sintetizzare da un conteggio come metrica principale. " +
                            "Esegui ora una query con somma del campo monetario disponibile nel contesto (es. PAYMENT, amount, total, revenue). " +
                            "Se stai spiegando un calo, usa il conteggio solo come metrica di supporto insieme a somma e valore medio.",
                    })
                    finalText = ""
                    continue
                }
                if (proceedConfirmation && proceedDeferralRetries < 2 && isDeferringInsteadOfProceeding(finalText)) {
                    proceedDeferralRetries += 1
                    conversation.push({
                        role: "user",
                        content:
                            "Hai di nuovo proposto un approfondimento invece di eseguirlo. " +
                            "Ora devi chiamare mcp_query o gli altri tool necessari per analizzare concretamente la causa proposta " +
                            "(piani, cancellazioni, importo medio per fattura o segmenti). Non produrre solo testo.",
                    })
                    finalText = ""
                    continue
                }
                if (provider === "ollama" && isChartCreationRequest(conversation) && !events.some((event) => event.type === "card_created")) {
                    conversation.push({
                        role: "user",
                        content:
                            "La richiesta dell'utente e' di creare/salvare un grafico in Metabase. " +
                            "Non rispondere solo con testo: chiama ora local_save_card usando la stessa analisi/query precedente, " +
                            "con visualization_type coerente, dimensions e metrics. " +
                            "Non cambiare granularita, filtri, metrica, ordinamento o periodo della query precedente.",
                    })
                    finalText = ""
                    continue
                }
                if (provider === "ollama" && isDashboardCreationRequest(conversation) && !events.some((event) => event.type === "dashboard_created")) {
                    conversation.push({
                        role: "user",
                        content:
                            "La richiesta dell'utente e' di creare una dashboard/report Metabase. " +
                            "Non rispondere solo con testo e non creare card isolate: chiama ora local_create_dashboard_from_cards. " +
                            "Se hai gia creato card in questa conversazione, puoi usare local_save_dashboard con i loro ID.",
                    })
                    finalText = ""
                    continue
                }
                break
            }

            if (resp.stop_reason === "tool_use") {
                const toolUses = resp.content.filter(
                    (b): b is ToolUseBlock => b.type === "tool_use",
                )

                if (
                    isDashboardAddCardRequest(conversation) &&
                    toolUses.some((toolUse) =>
                        toolUse.name === "local_create_dashboard_from_cards" ||
                        toolUse.name === "local_replace_dashboard_card"
                    )
                ) {
                    pushInternalAgentInstruction(
                        conversation,
                        "La richiesta e di aggiungere una card alla dashboard attiva. " +
                            "Non usare local_create_dashboard_from_cards e non usare local_replace_dashboard_card. " +
                            "Usa local_create_card_and_add_to_dashboard, oppure local_save_card seguito da local_add_card_to_dashboard.",
                    )
                    continue
                }

                if (
                    isStandaloneCardRequest(conversation) &&
                    toolUses.some((toolUse) =>
                        toolUse.name === "local_create_dashboard_from_cards" ||
                        toolUse.name === "local_save_dashboard" ||
                        toolUse.name === "local_create_card_and_add_to_dashboard" ||
                        toolUse.name === "local_replace_dashboard_card"
                    )
                ) {
                    pushInternalAgentInstruction(
                        conversation,
                        "La richiesta e di creare una card/grafico standalone. " +
                            "Non creare dashboard, non aggiungere alla dashboard e non sostituire card. Usa local_save_card.",
                    )
                    continue
                }

                const dashboardUpdatesBefore = events.filter((event) => event.type === "dashboard_updated").length
                const cardEventsBefore = events.filter((event) => event.type === "card_created").length
                const toolResults = await Promise.all(
                    toolUses.map((tu) =>
                        dispatchTool(
                            tu.name,
                            tu.input,
                            { mcp, metabase, agentContext, events, toolFailures },
                            tu.id,
                        ),
                    ),
                )

                conversation.push({ role: "user", content: toolResults })

                const hasToolError = toolResults.some((result) => result.is_error)
                if (!hasToolError && isDashboardAddCardRequest(conversation)) {
                    const newCardEvents = events
                        .filter((event): event is Extract<AgentEvent, { type: "card_created" }> => event.type === "card_created")
                        .slice(cardEventsBefore)
                    const newDashboardUpdates = events
                        .filter((event) => event.type === "dashboard_updated")
                        .slice(dashboardUpdatesBefore)
                    if (newCardEvents.length && !newDashboardUpdates.length) {
                        const latestCard = newCardEvents[newCardEvents.length - 1]
                        pushInternalAgentInstruction(
                            conversation,
                            `Hai creato la card ${latestCard.card_id} ma non l'hai ancora aggiunta alla dashboard attiva. ` +
                                "Ora chiama local_add_card_to_dashboard con card_id appena creato. Non produrre solo testo.",
                        )
                        continue
                    }
                }
                if (
                    isRevenueQuestion(conversation) &&
                    revenueMetricRetries < 2 &&
                    hasCountOnlyRevenueToolResult(toolResults)
                ) {
                    revenueMetricRetries += 1
                    conversation.push({
                        role: "user",
                        content:
                            "Il tool ha restituito un Conteggio, ma la domanda e' su fatturato/ricavi/vendite. " +
                            "Correggi la metrica: chiama mcp_query con aggregazione sum sul campo monetario disponibile (PAYMENT/amount/total/revenue). " +
                            "Non rispondere finche' non hai almeno la somma degli importi.",
                    })
                    continue
                }
                const hasDashboardRequestWithoutDashboard =
                    provider === "ollama" &&
                    isDashboardCreationRequest(conversation) &&
                    !events.some((event) => event.type === "dashboard_created")
                if (provider === "ollama" && !hasToolError) {
                    if (hasDashboardRequestWithoutDashboard) {
                        conversation.push({
                            role: "user",
                            content:
                                "Hai usato tool ma non hai creato la dashboard richiesta. " +
                                "Devi chiamare local_create_dashboard_from_cards oppure local_save_dashboard; non fermarti a card isolate.",
                        })
                        continue
                    }
                    finalText = await synthesizeFinalAnswer({
                        provider,
                        conversation,
                        aiSettings,
                    }).catch(() => "")
                    if (finalText) break
                }
                continue
            }

            finalText = resp.content
                .filter((b): b is TextBlock => b.type === "text")
                .map((b) => b.text)
                .join("\n")
            break
        }

        if (mcp) await mcp.close().catch(() => undefined)

        if (!finalText) {
            finalText = await synthesizeFinalAnswer({
                provider,
                conversation,
                aiSettings,
            }).catch(() => "")
        }

        if (!finalText) {
            finalText = events.length
                ? "Ho eseguito le operazioni richieste, ma il modello non ha restituito una sintesi finale. Puoi chiedermi di riassumere i risultati o procedere con un'altra analisi."
                : "(L'agent ha raggiunto il limite di iterazioni senza una risposta finale.)"
        }

        const hasSuccessfulEvents = events.some((event) => event.type !== "tool_error")
        if (hasSuccessfulEvents && finalText.length > 450) {
            const compact = await synthesizeFinalAnswer({
                provider,
                conversation,
                aiSettings,
            }).catch(() => "")
            if (compact) finalText = compact
        }

        const visibleConversation = stripInternalAgentMessages(conversation)
        const latestCardEvent = [...events]
            .reverse()
            .find((event): event is Extract<AgentEvent, { type: "card_created" }> => event.type === "card_created")

        return NextResponse.json({
            reply: finalText,
            messages: visibleConversation,
            events,
            mcp_available: mcp !== null,
            agent_state: {
                active_dashboard_id: agentContext.activeDashboardId ?? null,
                active_dashboard_name: agentContext.activeDashboardName ?? null,
                last_card_id: latestCardEvent?.card_id ?? null,
            },
            context_summary: {
                database: agentContext.databaseName,
                collection: agentContext.collectionName,
                tables_count: agentContext.tables.length,
            },
        })
    } catch (error) {
        console.error("[/api/agent] error:", error)
        return NextResponse.json(
            { error: error instanceof Error ? error.message : "Unknown error" },
            { status: 500 },
        )
    }
}

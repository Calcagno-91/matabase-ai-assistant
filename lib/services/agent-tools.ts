/**
 * Tool definitions per l'agent loop conversazionale.
 *
 * Filosofia:
 * - I tool dichiarano WHAT fanno e WHEN usarli (in 1-2 frasi).
 * - Le CONVENZIONI condivise (dimensions/metrics/colors, vincoli viz, regole
 *   SQL/Mongo, scelta tool family) vivono nel system prompt
 *   `agent-prompts.ts:OPENAI_CLAUDE_SYSTEM_PROMPT`. Non vengono ripetute qui.
 * - Costanti condivise (VIZ_TYPES, PRIORITY_TYPES, descrittori brevi) sono
 *   estratte per evitare duplicazione cross-tool.
 *
 * Schema: Anthropic Tool Use
 *   https://docs.claude.com/en/docs/build-with-claude/tool-use
 */

export interface AnthropicToolDef {
    name: string
    description: string
    input_schema: {
        type: "object"
        properties: Record<string, unknown>
        required?: string[]
    }
}

// ----------------------------------------------------------------------------
// Costanti condivise
// ----------------------------------------------------------------------------

const VIZ_TYPES = [
    "table",
    "scalar",
    "smartscalar",
    "line",
    "bar",
    "row",
    "area",
    "pie",
    "combo",
    "scatter",
    "waterfall",
    "map",
] as const

const PRIORITY_TYPES = ["main", "support", "secondary"] as const

// Descrizioni param brevi: la regola completa e nel system prompt.
const D_DIMENSIONS = "Alias dimensione dalla query. Solo temporali/categoriali."
const D_METRICS = "Alias metrica numerica aggregata dalla query."
const D_COLORS = "Array HEX (#RRGGBB), uno per metrica/slice."
const D_SQL = "SQL nativa; per Mongo: pipeline JSON serializzata come stringa."
const D_MONGO_COLLECTION = "Solo Mongo: nome collection sorgente dal context."
const D_PRIORITY = "Peso layout dashboard: main (1 card sola), support  (2 card KPI piccoli, principalmente scalar, smartscalar, pie), secondary (2 card contesto)."
const D_DASHBOARD_ID_OPT = "Opzionale se esiste una dashboard attiva nel context."
const D_DEFAULT_DB_COLL = "Opzionale, default = context."

// Schema body riusabile per tool che creano una card native (SQL o Mongo).
function cardCreationProps(): Record<string, unknown> {
    return {
        name: { type: "string", description: "Titolo card." },
        sql: { type: "string", description: D_SQL },
        database_id: { type: "number", description: D_DEFAULT_DB_COLL },
        collection_id: { type: ["number", "null"], description: D_DEFAULT_DB_COLL },
        collection: { type: "string", description: D_MONGO_COLLECTION },
        visualization_type: { type: "string", enum: VIZ_TYPES },
        dimensions: { type: "array", items: { type: "string" }, description: D_DIMENSIONS },
        metrics: { type: "array", items: { type: "string" }, description: D_METRICS },
        colors: { type: "array", items: { type: "string" }, description: D_COLORS },
        description: { type: "string" },
    }
}

// Schema query MCP Agent API riusabile (mcp_query e mcp_construct_query).
const AGENT_API_QUERY_PROPS: Record<string, unknown> = {
    table_id: {
        type: ["number", "string"],
        description: "ID tabella dal context.",
    },
    filters: {
        type: "array",
        items: {},
        description:
            'Agent API: [{field_id, operation, value|values}]. Op testo: equals/not-equals/string-contains/string-not-contains/string-starts-with/string-ends-with. Senza valore: is-null/is-not-null/string-is-empty/string-is-not-empty. field_id formato t<table_id>-<field_id>.',
    },
    aggregations: {
        type: "array",
        items: {},
        description:
            'Agent API: [{function, field_id?}]. Funzioni: count, sum, avg, distinct, min, max. Per fatturato/ricavi usa sum su campo monetario.',
    },
    group_by: {
        type: "array",
        items: {},
        description: 'Agent API: [{field_id, temporal_unit?}].',
    },
    order_by: {
        type: "array",
        items: {},
        description:
            'Agent API: [{field:{field_id}, direction}] oppure [{field:{aggregation_index:0}, direction}].',
    },
    limit: { type: "number" },
    // Compat legacy
    source: {
        type: "object",
        description: "Compat legacy: preferisci table_id top-level.",
        properties: {
            type: { type: "string" },
            table_id: { type: ["number", "string"] },
            metric_id: { type: ["number", "string"] },
        },
    },
    operations: {
        type: "array",
        items: {},
        description: "Compat legacy: preferisci filters/aggregations/group_by top-level.",
    },
}

// ----------------------------------------------------------------------------
// MCP tools (read-only)
// ----------------------------------------------------------------------------

export const MCP_TOOL_NAMES = [
    "mcp_search",
    "mcp_get_table",
    "mcp_get_table_field_values",
    "mcp_get_metric",
    "mcp_get_metric_field_values",
    "mcp_construct_query",
    "mcp_execute_query",
    "mcp_query",
] as const

export type McpToolName = (typeof MCP_TOOL_NAMES)[number]

export const MCP_TOOL_REAL_NAME: Record<McpToolName, string> = {
    mcp_search: "search",
    mcp_get_table: "get_table",
    mcp_get_table_field_values: "get_table_field_values",
    mcp_get_metric: "get_metric",
    mcp_get_metric_field_values: "get_metric_field_values",
    mcp_construct_query: "construct_query",
    mcp_execute_query: "execute_query",
    mcp_query: "query",
}

const MCP_TOOLS: AnthropicToolDef[] = [
    {
        name: "mcp_search",
        description:
            "Cerca tabelle/metriche nel semantic layer Metabase. Usa SOLO se le tabelle nel context non coprono la richiesta.",
        input_schema: {
            type: "object",
            properties: {
                query: { type: "string", description: "Keyword o linguaggio naturale." },
            },
            required: ["query"],
        },
    },
    {
        name: "mcp_get_table",
        description:
            "Dettaglio tabella: campi, tipi, relazioni, metriche associate. Usa table_id dal context quando possibile.",
        input_schema: {
            type: "object",
            properties: { table_id: { type: ["number", "string"] } },
            required: ["table_id"],
        },
    },
    {
        name: "mcp_get_table_field_values",
        description: "Sample values di un campo. Utile prima di filtrare.",
        input_schema: {
            type: "object",
            properties: {
                table_id: { type: ["number", "string"] },
                field_id: { type: ["number", "string"] },
            },
            required: ["table_id", "field_id"],
        },
    },
    {
        name: "mcp_get_metric",
        description:
            "Dettaglio metrica Metabase definita nel modello. Preferisci metriche esistenti a SQL ad-hoc.",
        input_schema: {
            type: "object",
            properties: { metric_id: { type: ["number", "string"] } },
            required: ["metric_id"],
        },
    },
    {
        name: "mcp_get_metric_field_values",
        description: "Sample values per un campo di una metrica.",
        input_schema: {
            type: "object",
            properties: {
                metric_id: { type: ["number", "string"] },
                field_id: { type: ["number", "string"] },
            },
            required: ["metric_id", "field_id"],
        },
    },
    {
        name: "mcp_construct_query",
        description:
            "Costruisce (senza eseguire) una query Agent API. Usa formato top-level: table_id, filters, aggregations, group_by, order_by, limit. Restituisce stringa opaca per mcp_execute_query.",
        input_schema: {
            type: "object",
            properties: AGENT_API_QUERY_PROPS,
            required: [],
        },
    },
    {
        name: "mcp_execute_query",
        description: "Esegue una query costruita con mcp_construct_query.",
        input_schema: {
            type: "object",
            properties: {
                query: { type: "string", description: "Stringa opaca da mcp_construct_query." },
            },
            required: ["query"],
        },
    },
    {
        name: "mcp_query",
        description:
            "Costruisce ED esegue una query Agent API in un solo step. Scorciatoia preferita per la maggior parte delle analisi read-only. Stesso formato di mcp_construct_query.",
        input_schema: {
            type: "object",
            properties: AGENT_API_QUERY_PROPS,
            required: [],
        },
    },
]

// ----------------------------------------------------------------------------
// Local tools (write)
// ----------------------------------------------------------------------------

export const LOCAL_TOOL_NAMES = [
    "local_save_card",
    "local_save_dashboard",
    "local_create_dashboard_from_cards",
    "local_create_card_and_add_to_dashboard",
    "local_add_card_to_dashboard",
    "local_remove_card_from_dashboard",
    "local_replace_dashboard_card",
    "local_update_card",
    "local_set_visualization",
    "local_archive_card",
    "local_archive_dashboard",
    "local_update_dashcard_layout",
    "local_add_text_card_to_dashboard",
] as const

export type LocalToolName = (typeof LOCAL_TOOL_NAMES)[number]

const LOCAL_TOOLS: AnthropicToolDef[] = [
    {
        name: "local_save_card",
        description:
            "Crea una NUOVA card standalone (no dashboard, senza collegamento a oggetti esistenti). " +
            "Usa quando l'intento e generare una card nuova non riferita ad altre. " +
            "Se la richiesta opera su una card esistente preferisci local_update_card o local_replace_dashboard_card.",
        input_schema: {
            type: "object",
            properties: cardCreationProps(),
            required: ["name", "sql", "visualization_type"],
        },
    },
    {
        name: "local_save_dashboard",
        description:
            "Crea una dashboard a partire da card gia salvate (passa solo gli ID). Usa quando le card esistono gia.",
        input_schema: {
            type: "object",
            properties: {
                name: { type: "string" },
                collection_id: { type: ["number", "null"], description: D_DEFAULT_DB_COLL },
                description: { type: "string" },
                card_ids: { type: "array", items: { type: "number" } },
            },
            required: ["name", "card_ids"],
        },
    },
    {
        name: "local_create_dashboard_from_cards",
        description:
            "Crea una dashboard end-to-end: salva le card native indicate e le aggiunge alla dashboard. Tool primario per richieste di dashboard/report completi (3-6 card coerenti).",
        input_schema: {
            type: "object",
            properties: {
                name: { type: "string" },
                database_id: { type: "number", description: D_DEFAULT_DB_COLL },
                collection_id: { type: ["number", "null"], description: D_DEFAULT_DB_COLL },
                description: { type: "string" },
                cards: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            name: { type: "string" },
                            sql: { type: "string", description: D_SQL },
                            collection: { type: "string", description: D_MONGO_COLLECTION },
                            visualization_type: { type: "string", enum: VIZ_TYPES },
                            priority: { type: "string", enum: PRIORITY_TYPES, description: D_PRIORITY },
                            dimensions: { type: "array", items: { type: "string" }, description: D_DIMENSIONS },
                            metrics: { type: "array", items: { type: "string" }, description: D_METRICS },
                            colors: { type: "array", items: { type: "string" }, description: D_COLORS },
                            description: { type: "string" },
                        },
                        required: ["name", "sql", "visualization_type"],
                    },
                },
                colors: {
                    type: "array",
                    items: { type: "string" },
                    description: "Palette HEX dashboard-level: fallback per le card senza colors propri.",
                },
            },
            required: ["name", "cards"],
        },
    },
    {
        name: "local_create_card_and_add_to_dashboard",
        description:
            "Crea una nuova card E la aggiunge alla dashboard attiva (o indicata) in un solo step. Usa quando l'intento e estendere una dashboard esistente con una card nuova. Non crea una dashboard nuova.",
        input_schema: {
            type: "object",
            properties: {
                ...cardCreationProps(),
                dashboard_id: { type: "number", description: D_DASHBOARD_ID_OPT },
                priority: { type: "string", enum: PRIORITY_TYPES, description: D_PRIORITY },
            },
            required: ["name", "sql", "visualization_type"],
        },
    },
    {
        name: "local_add_card_to_dashboard",
        description:
            "Aggiunge una card GIA esistente (per ID) al layout di una dashboard. Usa quando la card e' gia stata creata in precedenza; per creazione e aggiunta in un solo step preferisci local_create_card_and_add_to_dashboard.",
        input_schema: {
            type: "object",
            properties: {
                dashboard_id: { type: "number", description: D_DASHBOARD_ID_OPT },
                card_id: { type: "number" },
                priority: { type: "string", enum: PRIORITY_TYPES, description: D_PRIORITY },
            },
            required: ["card_id"],
        },
    },
    {
        name: "local_remove_card_from_dashboard",
        description:
            "Rimuove una card dal layout di una dashboard preservando la card stessa in collection. Usa quando l'intento e disaccoppiare una card dalla dashboard senza eliminarla. Per eliminare anche la card archiviarla con local_archive_card.",
        input_schema: {
            type: "object",
            properties: {
                dashboard_id: { type: "number" },
                card_id: { type: "number" },
                dashcard_id: { type: "number" },
            },
            required: ["dashboard_id"],
        },
    },
    {
        name: "local_replace_dashboard_card",
        description:
            "Rimuove una card esistente dalla dashboard e la sostituisce con una NUOVA card nello stesso slot, preservando il layout. " +
            "Usa quando l'intento e' RIMPIAZZARE una card identificabile (per nome o id) con un'analisi diversa, non quando si vuole modificare l'analisi esistente in-place. " +
            "Identifica la card target via old_card_id o old_card_name (matching case-insensitive).",
        input_schema: {
            type: "object",
            properties: {
                dashboard_id: { type: "number", description: D_DASHBOARD_ID_OPT },
                old_card_id: { type: "number" },
                old_card_name: { type: "string" },
                new_card: {
                    type: "object",
                    properties: {
                        name: { type: "string" },
                        sql: { type: "string", description: D_SQL },
                        collection: { type: "string", description: D_MONGO_COLLECTION },
                        visualization_type: { type: "string", enum: VIZ_TYPES },
                        priority: { type: "string", enum: PRIORITY_TYPES, description: D_PRIORITY },
                        dimensions: { type: "array", items: { type: "string" }, description: D_DIMENSIONS },
                        metrics: { type: "array", items: { type: "string" }, description: D_METRICS },
                        colors: { type: "array", items: { type: "string" }, description: D_COLORS },
                    },
                    required: ["name", "sql", "visualization_type"],
                },
            },
            required: ["new_card"],
        },
    },
    {
        name: "local_update_card",
        description:
            "Aggiorna IN-PLACE una card esistente preservando il suo card_id (cambia titolo, SQL, viz, dimensions/metrics, colors). " +
            "Usa quando l'intento e' modificare o arricchire una card mantenendone l'identita, non sostituirla con un'altra. " +
            "Per sola modifica del tipo viz preferisci local_set_visualization. Per rimpiazzare con una card concettualmente diversa preferisci local_replace_dashboard_card.",
        input_schema: {
            type: "object",
            properties: {
                card_id: { type: "number" },
                name: { type: "string" },
                sql: { type: "string", description: D_SQL },
                collection: { type: "string", description: D_MONGO_COLLECTION },
                visualization_type: { type: "string", enum: VIZ_TYPES },
                dimensions: { type: "array", items: { type: "string" }, description: D_DIMENSIONS },
                metrics: { type: "array", items: { type: "string" }, description: D_METRICS },
                colors: { type: "array", items: { type: "string" }, description: D_COLORS },
                description: { type: "string" },
            },
            required: ["card_id"],
        },
    },
    {
        name: "local_set_visualization",
        description:
            "Cambia SOLO tipo viz / dimensions / metrics / colors di una card esistente, senza rieseguire la query. Usa quando l'intento e' modificare l'aspetto visuale (tipo grafico, palette, mapping assi) preservando la query. Se serve modificare anche la query usa local_update_card.",
        input_schema: {
            type: "object",
            properties: {
                card_id: { type: "number" },
                visualization_type: { type: "string", enum: VIZ_TYPES },
                dimensions: { type: "array", items: { type: "string" }, description: D_DIMENSIONS },
                metrics: { type: "array", items: { type: "string" }, description: D_METRICS },
                colors: { type: "array", items: { type: "string" }, description: D_COLORS },
            },
            required: ["card_id", "visualization_type"],
        },
    },
    {
        name: "local_archive_card",
        description:
            "Archivia (soft-delete) una card. Metabase non ha hard-delete: l'archiviazione la rimuove dalle viste attive. Non rimuove i riferimenti dalle dashboard: per quello usa anche local_remove_card_from_dashboard.",
        input_schema: {
            type: "object",
            properties: { card_id: { type: "number" } },
            required: ["card_id"],
        },
    },
    {
        name: "local_archive_dashboard",
        description:
            "Archivia (soft-delete) una dashboard. Le card sottostanti restano in collection (non vengono archiviate).",
        input_schema: {
            type: "object",
            properties: { dashboard_id: { type: "number", description: D_DASHBOARD_ID_OPT } },
            required: [],
        },
    },
    {
        name: "local_update_dashcard_layout",
        description:
            "Modifica posizione e/o dimensione di una dashcard nel layout. Coordinate su griglia 24 colonne (col 0-23, size_x 1-24, row >=0, size_y >=1).",
        input_schema: {
            type: "object",
            properties: {
                dashboard_id: { type: "number", description: D_DASHBOARD_ID_OPT },
                card_id: { type: "number", description: "Alternativa a dashcard_id." },
                dashcard_id: { type: "number", description: "Preferito quando noto." },
                row: { type: "number" },
                col: { type: "number" },
                size_x: { type: "number" },
                size_y: { type: "number" },
            },
            required: [],
        },
    },
    {
        name: "local_add_text_card_to_dashboard",
        description:
            "Aggiunge una card di testo a una dashboard (nota o intestazione). is_title=true rende il testo come H1 in cima, scalando le card esistenti verso il basso.",
        input_schema: {
            type: "object",
            properties: {
                dashboard_id: { type: "number", description: D_DASHBOARD_ID_OPT },
                text: { type: "string", description: "Senza '#': lo aggiunge il backend per i titoli." },
                is_title: { type: "boolean" },
            },
            required: ["text"],
        },
    },
]

// ----------------------------------------------------------------------------
// Esportazione finale
// ----------------------------------------------------------------------------

export const ALL_TOOLS: AnthropicToolDef[] = [...MCP_TOOLS, ...LOCAL_TOOLS]

export function isMcpTool(name: string): name is McpToolName {
    return (MCP_TOOL_NAMES as readonly string[]).includes(name)
}
export function isLocalTool(name: string): name is LocalToolName {
    return (LOCAL_TOOL_NAMES as readonly string[]).includes(name)
}

/**
 * MCP client per il Metabase MCP Server (Metabase 60+).
 *
 * Si connette a `<MB_URL>/api/mcp` via Streamable HTTP transport e usa
 * l'SDK ufficiale `@modelcontextprotocol/sdk`.
 *
 * AUTENTICAZIONE
 * --------------
 * Metabase 60 supporta DUE metodi di auth sull'MCP server:
 *
 *   1. OAuth 2.0 Bearer token (raccomandato in produzione, scope limitabili)
 *   2. Cookie di sessione browser `metabase.SESSION` (scope illimitati)
 *
 * Questo client supporta entrambi tramite il discriminatore `auth.kind`.
 * Per l'hackathon usiamo la modalità "session" perché il microservice
 * Next.js fa già da proxy autenticato con cookie verso Metabase, quindi
 * abbiamo già tutto quello che serve. La modalità "oauth" è un drop-in
 * per quando si vuole passare a deployment multi-utente con scope.
 *
 * Tool esposti dal Metabase MCP server v60:
 *  - search, get_table, get_table_field_values
 *  - get_metric, get_metric_field_values
 *  - construct_query, execute_query, query
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"

export type MetabaseMcpAuth =
    | { kind: "oauth"; accessToken: string }
    | { kind: "session"; sessionCookie: string } // valore RAW del cookie metabase.SESSION

export interface MetabaseMcpConfig {
    /** URL base di Metabase, es. "https://mb.example.com" (senza /api/mcp) */
    metabaseUrl: string
    /** Credenziali di autenticazione */
    auth: MetabaseMcpAuth
    clientName?: string
    clientVersion?: string
}

export interface McpToolResult {
    content: Array<{ type: string; text?: string;[k: string]: unknown }>
    isError?: boolean
}

export class McpAuthError extends Error {
    constructor(message = "MCP non autenticato") {
        super(message)
        this.name = "McpAuthError"
    }
}

export class MetabaseMcpClient {
    private client: Client
    private transport: StreamableHTTPClientTransport
    private connected = false

    constructor(private cfg: MetabaseMcpConfig) {
        const endpoint = new URL("/api/mcp", cfg.metabaseUrl)

        const headers: Record<string, string> = {}
        if (cfg.auth.kind === "oauth") {
            headers["Authorization"] = `Bearer ${cfg.auth.accessToken}`
        } else {
            // fetch server-side in Next.js NON propaga automaticamente i cookie:
            // dobbiamo passare esplicitamente l'header Cookie.
            headers["Cookie"] = `metabase.SESSION=${cfg.auth.sessionCookie}`
        }

        this.transport = new StreamableHTTPClientTransport(endpoint, {
            requestInit: { headers },
        })

        this.client = new Client(
            {
                name: cfg.clientName || "metabase-assistant",
                version: cfg.clientVersion || "1.0.0",
            },
            { capabilities: {} },
        )
    }

    async connect(): Promise<void> {
        if (this.connected) return
        try {
            await this.client.connect(this.transport)
            this.connected = true
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            if (/401|403|unauthor|forbidden/i.test(msg)) {
                throw new McpAuthError(`MCP auth fallita: ${msg}`)
            }
            throw err
        }
    }

    async close(): Promise<void> {
        if (!this.connected) return
        try {
            await this.client.close()
        } finally {
            this.connected = false
        }
    }

    async listTools() {
        await this.connect()
        return this.client.listTools()
    }

    async callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
        await this.connect()
        const res = await this.client.callTool({ name, arguments: args })
        return {
            content: (res.content as McpToolResult["content"]) ?? [],
            isError: Boolean(res.isError),
        }
    }

    /** Estrae testo concatenato dai blocchi `text` di un risultato MCP. */
    static toText(result: McpToolResult): string {
        return result.content
            .filter((b) => b.type === "text" && typeof b.text === "string")
            .map((b) => b.text as string)
            .join("\n\n")
    }
}

/**
 * Factory: preferisce OAuth se disponibile, altrimenti fallback a session.
 */
export function getMetabaseMcpClient(opts: {
    oauthToken?: string
    sessionCookie?: string
}): MetabaseMcpClient {
    const metabaseUrl = process.env.METABASE_URL || process.env.NEXT_PUBLIC_METABASE_URL
    if (!metabaseUrl) {
        throw new Error("METABASE_URL non configurata in env")
    }

    let auth: MetabaseMcpAuth
    if (opts.oauthToken) {
        auth = { kind: "oauth", accessToken: opts.oauthToken }
    } else if (opts.sessionCookie) {
        auth = { kind: "session", sessionCookie: opts.sessionCookie }
    } else {
        throw new McpAuthError("Nessun token MCP né cookie di sessione disponibile")
    }

    return new MetabaseMcpClient({
        metabaseUrl,
        auth,
        clientName: "metabase-assistant-conversational",
        clientVersion: "1.0.0",
    })
}

/**
 * MetabaseServerService — versione del MetabaseService usabile da route
 * handlers Next.js (server-side).
 *
 * Il fetch va direttamente all'API Metabase (METABASE_URL/api/...) usando
 * una sola credenziale scelta dal contesto auth: API key se disponibile,
 * altrimenti cookie/session token Metabase.
 */

import { MetabaseService } from "./metabase-service"
import type { MetabaseAuthContext } from "@/lib/utils/metabase-auth"
import { metabaseAuthHeaders } from "@/lib/utils/metabase-auth"

export interface MetabaseServerServiceOpts {
    metabaseUrl: string
    apiKey?: string
    sessionCookie?: string
    sessionToken?: string
    auth?: MetabaseAuthContext
}

export class MetabaseServerService extends MetabaseService {
    private metabaseUrl: string
    private auth: MetabaseAuthContext

    constructor(opts: MetabaseServerServiceOpts) {
        super(opts.metabaseUrl)
        this.metabaseUrl = opts.metabaseUrl.replace(/\/+$/, "")
        this.auth = opts.auth ?? (
            opts.apiKey
                ? { metabaseUrl: this.metabaseUrl, apiKey: opts.apiKey, method: "api-key" as const }
                : {
                    metabaseUrl: this.metabaseUrl,
                    sessionToken: opts.sessionToken || opts.sessionCookie,
                    sessionCookie: opts.sessionCookie,
                    method: "session" as const,
                }
        )
    }

    async request(endpoint: string, options: RequestInit = {}): Promise<any> {
        const path = endpoint.startsWith("/") ? endpoint : `/${endpoint}`
        const url = `${this.metabaseUrl}/api${path}`

        const headers: HeadersInit = {
            "Content-Type": "application/json",
            ...metabaseAuthHeaders(this.auth),
            ...(options.headers as Record<string, string>),
        }

        try {
            const response = await fetch(url, {
                ...options,
                headers,
                cache: "no-store",
            })

            if (!response.ok) {
                const errorText = await response.text().catch(() => "")
                const err = new Error(`Metabase API error: ${response.status} ${response.statusText}`)
                ; (err as any).status = response.status
                ; (err as any).statusText = response.statusText
                ; (err as any).bodyText = errorText
                throw err
            }

            const text = await response.text()
            if (!text) return null
            try {
                return JSON.parse(text)
            } catch {
                return text
            }
        } catch (error) {
            console.error(
                `[MetabaseServerService] error on ${path}:`,
                error instanceof Error ? error.message : "Unknown error",
            )
            throw error
        }
    }
}

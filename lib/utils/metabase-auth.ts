import { NextResponse } from "next/server"
import { cookies } from "next/headers"

export type MetabaseAuthMethod = "api-key" | "session"

export interface MetabaseAuthContext {
    metabaseUrl: string
    apiKey?: string
    sessionToken?: string
    sessionCookie?: string
    userId?: number | null
    mcpOauthToken?: string
    method: MetabaseAuthMethod
}

const COOKIE_OPTIONS = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
}

export function getCookieOptions(maxAge?: number) {
    return typeof maxAge === "number" ? { ...COOKIE_OPTIONS, maxAge } : COOKIE_OPTIONS
}

export function normalizeMetabaseUrl(value: string) {
    const trimmed = String(value || "").trim()
    const parsed = new URL(trimmed)
    if (!["http:", "https:"].includes(parsed.protocol)) {
        throw new Error("Invalid Metabase URL protocol")
    }
    parsed.pathname = parsed.pathname.replace(/\/+$/, "")
    parsed.search = ""
    parsed.hash = ""
    return parsed.toString().replace(/\/+$/, "")
}

export function getAllowedMetabaseOrigins() {
    const rawAllowlist = process.env.METABASE_ALLOWED_ORIGINS
    const envAllowlist = rawAllowlist
        ? rawAllowlist.split(",").map((s) => s.trim()).filter(Boolean)
        : []
    const fallbackAllowed = [process.env.METABASE_URL, process.env.NEXT_PUBLIC_METABASE_URL].filter(Boolean) as string[]

    return (envAllowlist.length > 0 ? envAllowlist : fallbackAllowed)
        .map((url) => {
            try {
                return new URL(normalizeMetabaseUrl(url)).origin
            } catch {
                return null
            }
        })
        .filter(Boolean) as string[]
}

export function assertAllowedMetabaseUrl(metabaseUrl: string) {
    const normalized = normalizeMetabaseUrl(metabaseUrl)
    const allowedOrigins = getAllowedMetabaseOrigins()
    if (process.env.NODE_ENV === "production" && allowedOrigins.length === 0) {
        throw new Error("Metabase URL allowlist not configured")
    }
    if (allowedOrigins.length > 0 && !allowedOrigins.includes(new URL(normalized).origin)) {
        throw new Error("Metabase URL not allowed")
    }
    return normalized
}

export async function getMetabaseAuthContext(): Promise<MetabaseAuthContext | null> {
    const cookieStore = await cookies()
    const rawMetabaseUrl =
        cookieStore.get("metabase_url")?.value ||
        process.env.METABASE_URL ||
        process.env.NEXT_PUBLIC_METABASE_URL

    if (!rawMetabaseUrl) return null

    let metabaseUrl: string
    try {
        metabaseUrl = assertAllowedMetabaseUrl(rawMetabaseUrl)
    } catch {
        return null
    }

    const apiKey = cookieStore.get("metabase_api_key")?.value?.trim()
    const legacySession = cookieStore.get("metabase_session")?.value?.trim()
    const browserSession = cookieStore.get("metabase.SESSION")?.value?.trim()
    const sessionToken = legacySession || browserSession
    const userIdRaw = cookieStore.get("metabase_user_id")?.value
    const userId = userIdRaw ? Number.parseInt(userIdRaw, 10) : null
    const mcpOauthToken = cookieStore.get("mb_mcp_token")?.value?.trim()

    if (apiKey) {
        return { metabaseUrl, apiKey, sessionToken, sessionCookie: browserSession, userId, mcpOauthToken, method: "api-key" }
    }
    if (sessionToken) {
        return { metabaseUrl, sessionToken, sessionCookie: browserSession || legacySession, userId, mcpOauthToken, method: "session" }
    }
    return null
}

export function metabaseAuthHeaders(auth: MetabaseAuthContext): Record<string, string> {
    if (auth.method === "api-key" && auth.apiKey) return { "x-api-key": auth.apiKey }

    if (auth.sessionCookie) {
        return { Cookie: `metabase.SESSION=${auth.sessionCookie}` }
    }
    if (auth.sessionToken) {
        return { "X-Metabase-Session": auth.sessionToken }
    }
    return {}
}

export async function requireMetabaseAuthInProd() {
    if (process.env.NODE_ENV !== "production") return null
    const auth = await getMetabaseAuthContext()
    if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    return null
}

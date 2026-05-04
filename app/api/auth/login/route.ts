import { type NextRequest, NextResponse } from "next/server"
import { cookies } from "next/headers"
import { assertAllowedMetabaseUrl, getCookieOptions } from "@/lib/utils/metabase-auth"

export async function POST(request: NextRequest) {
    try {
        const { metabaseUrl, apiKey } = await request.json()

        if (!metabaseUrl || !apiKey) {
            return NextResponse.json({ error: "Missing required fields" }, { status: 400 })
        }

        let normalizedMetabaseUrl: string
        try {
            normalizedMetabaseUrl = assertAllowedMetabaseUrl(metabaseUrl)
        } catch (error) {
            const message = error instanceof Error ? error.message : "Invalid Metabase URL"
            const isAllowlistError = message === "Metabase URL not allowed" || message === "Metabase URL allowlist not configured"
            return NextResponse.json(
                { error: isAllowlistError ? message : "Invalid Metabase URL" },
                { status: isAllowlistError ? 403 : 400 },
            )
        }

        const userResponse = await fetch(`${normalizedMetabaseUrl}/api/user/current`, {
            headers: {
                "Content-Type": "application/json",
                "x-api-key": String(apiKey),
            },
            cache: "no-store",
        })

        if (!userResponse.ok) {
            return NextResponse.json({ error: "Invalid API key" }, { status: 401 })
        }

        const userData = await userResponse.json()
        const userId = userData?.id ?? null
        const cookieStore = await cookies()

        for (const name of ["metabase_session", "metabase.SESSION"] as const) {
            cookieStore.set(name, "", { ...getCookieOptions(), maxAge: 0 })
        }

        cookieStore.set("metabase_api_key", String(apiKey), getCookieOptions(60 * 60 * 24 * 30))
        cookieStore.set("metabase_url", normalizedMetabaseUrl, getCookieOptions(60 * 60 * 24 * 30))

        if (userId) {
            cookieStore.set("metabase_user_id", userId.toString(), getCookieOptions(60 * 60 * 24 * 30))
        }

        return NextResponse.json({ success: true, userId })
    } catch (error) {
        console.error("[Auth] Connect error:", error instanceof Error ? error.message : "Unknown error")
        return NextResponse.json({ error: "Internal server error" }, { status: 500 })
    }
}

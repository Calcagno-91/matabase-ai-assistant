import { type NextRequest, NextResponse } from "next/server"
import { cookies } from "next/headers"
import { getCookieOptions } from "@/lib/utils/metabase-auth"

const SESSION_COOKIES = [
    "metabase_session",
    "metabase.SESSION",
    "metabase_url",
    "metabase_user_id",
    "metabase_api_key",
    "mb_mcp_token",
] as const

export async function POST(_request: NextRequest) {
    try {
        const cookieStore = await cookies()

        for (const name of SESSION_COOKIES) {
            cookieStore.set(name, "", { ...getCookieOptions(), maxAge: 0 })
        }

        return NextResponse.json({ success: true })
    } catch (error) {
        console.error("[Auth] Logout error:", error instanceof Error ? error.message : "Unknown error")
        return NextResponse.json({ error: "Internal server error" }, { status: 500 })
    }
}

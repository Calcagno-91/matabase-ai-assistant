import { type NextRequest, NextResponse } from "next/server"
import { getMetabaseAuthContext } from "@/lib/utils/metabase-auth"

export async function GET(_request: NextRequest) {
    try {
        const auth = await getMetabaseAuthContext()
        if (!auth) {
            return NextResponse.json({ authenticated: false }, { status: 401 })
        }

        return NextResponse.json({
            authenticated: true,
            platform: "metabase",
            platformUrl: auth.metabaseUrl,
            metabaseUrl: auth.metabaseUrl,
            authMethod: auth.method,
            userId: auth.userId ?? null,
        })
    } catch (error) {
        console.error("[Auth] Session check error:", error instanceof Error ? error.message : "Unknown error")
        return NextResponse.json({ error: "Internal server error" }, { status: 500 })
    }
}

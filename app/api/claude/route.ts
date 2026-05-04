import { type NextRequest, NextResponse } from "next/server"
import { ClaudeService } from "@/lib/services/claude-service"
import { requireMetabaseSessionInProd } from "@/lib/utils/api-auth-guard"

export async function POST(request: NextRequest) {
    try {
        const guard = await requireMetabaseSessionInProd()
        if (guard) return guard

        const body = await request.json().catch(() => ({}))
        const { action, ...params } = body || {}

        const apiKey = process.env.CLAUDE_API_KEY || process.env.ANTHROPIC_API_KEY
        if (!apiKey) {
            return NextResponse.json({ error: "Claude API key not configured" }, { status: 500 })
        }

        const baseUrl = process.env.CLAUDE_BASE_URL || process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com"
        const model = params?.model || process.env.CLAUDE_MODEL || "claude-sonnet-4-20250514"
        const claudeService = new ClaudeService(apiKey, baseUrl, model)

        switch (action) {
            case "generateCompletion": {
                const prompt = params?.prompt || params?.userMessage || ""
                const systemPrompt = params?.systemPrompt ? String(params.systemPrompt) : undefined
                const result = await claudeService.generateCompletion(String(prompt), systemPrompt)
                return NextResponse.json({ result })
            }
            default:
                return NextResponse.json({ error: "Invalid action" }, { status: 400 })
        }
    } catch (error) {
        console.error("Claude API error:", error)
        return NextResponse.json({ error: error instanceof Error ? error.message : "Unknown error" }, { status: 500 })
    }
}

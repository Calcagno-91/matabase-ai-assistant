import { type NextRequest, NextResponse } from "next/server"
import { OpenAIService } from "@/lib/services/openai-service"
import { requireMetabaseSessionInProd } from "@/lib/utils/api-auth-guard"

export async function POST(request: NextRequest) {
    try {
        const guard = await requireMetabaseSessionInProd()
        if (guard) return guard

        const body = await request.json()
        const { action, ...params } = body

        const apiKey = process.env.OPENAI_API_KEY
        const model = process.env.OPENAI_MODEL || "gpt-3.5-turbo"
        const baseUrl = process.env.OPENAI_BASE_URL || "https://api.openai.com/v1"

        if (!apiKey) {
            console.error("[v0] OpenAI API key not configured")
            return NextResponse.json({ error: "OpenAI API key not configured" }, { status: 500 })
        }

        const openaiService = new OpenAIService(apiKey, baseUrl, model)

        switch (action) {
            case "generateCompletion": {
                const systemPrompt = params?.systemPrompt ? String(params.systemPrompt) : undefined
                const completionResult = await openaiService.generateCompletion(params.prompt, systemPrompt)
                return NextResponse.json({ result: completionResult })
            }
            default:
                return NextResponse.json({ error: "Invalid action" }, { status: 400 })
        }
    } catch (error) {
        console.error("[v0] OpenAI API error:", error instanceof Error ? error.message : "Unknown error")
        return NextResponse.json(
            { error: error instanceof Error ? error.message : "Unknown error" },
            { status: 500 },
        )
    }
}

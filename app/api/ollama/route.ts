import { type NextRequest, NextResponse } from "next/server"
import { isProd, requireMetabaseSessionInProd } from "@/lib/utils/api-auth-guard"

function normalizeBaseUrl(url: string) {
    return (url || "").trim().replace(/\/+$/, "")
}

function isOllamaDotComHost(host: string) {
    const h = host.toLowerCase()
    return h === "https://ollama.com" || h.startsWith("https://ollama.com/")
}

async function ollamaChat(args: { host: string; apiKey?: string; model: string; prompt: string; systemPrompt?: string }) {
    const { host, apiKey, model, prompt, systemPrompt } = args

    const headers: Record<string, string> = { "Content-Type": "application/json" }
    if (isOllamaDotComHost(host)) {
        if (!apiKey) throw new Error("OLLAMA_API_KEY non configurata (necessaria per https://ollama.com)")
        headers.Authorization = `Bearer ${apiKey}`
    }

    const messages = [
        ...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []),
        { role: "user", content: prompt },
    ]

    const res = await fetch(`${host}/api/chat`, {
        method: "POST",
        headers,
        body: JSON.stringify({
            model,
            stream: false,
            messages,
            options: { temperature: 0.3 },
        }),
    })

    const json = await res.json().catch(() => ({}))
    if (!res.ok) {
        throw new Error(json?.error || res.statusText || "Ollama request failed")
    }

    const out = json?.message?.content ?? json?.response
    if (typeof out !== "string") throw new Error("Unexpected Ollama response format")
    return out
}

async function ollamaTags(args: { host: string; apiKey?: string }) {
    const { host, apiKey } = args

    const headers: Record<string, string> = {}
    if (isOllamaDotComHost(host)) {
        if (!apiKey) throw new Error("OLLAMA_API_KEY non configurata (necessaria per https://ollama.com)")
        headers.Authorization = `Bearer ${apiKey}`
    }

    const res = await fetch(`${host}/api/tags`, { headers })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) {
        throw new Error(json?.error || res.statusText || "Ollama tags request failed")
    }
    return json
}

export async function POST(request: NextRequest) {
    try {
        const guard = await requireMetabaseSessionInProd()
        if (guard) return guard

        const body = await request.json().catch(() => ({}))
        const { action, prompt, systemPrompt, baseUrl, model } = body || {}

        // sicurezza: in PROD non accetto host/model dal client (evita SSRF)
        const host = normalizeBaseUrl(
            (isProd() ? process.env.OLLAMA_BASE_URL : baseUrl) ||
            process.env.OLLAMA_BASE_URL ||
            "http://localhost:11434",
        )

        const chosenModel =
            ((isProd() ? process.env.OLLAMA_MODEL : model) || process.env.OLLAMA_MODEL || "gpt-oss:120b-cloud").trim()

        const apiKey = process.env.OLLAMA_API_KEY

        if (action === "generateCompletion") {
            if (!prompt) return NextResponse.json({ error: "Missing prompt" }, { status: 400 })
            const result = await ollamaChat({ host, apiKey, model: chosenModel, prompt: String(prompt), systemPrompt: systemPrompt ? String(systemPrompt) : undefined })
            return NextResponse.json({ result })
        }

        // opzionale, utile se vuoi mostrare i modelli disponibili
        if (action === "listModels") {
            const result = await ollamaTags({ host, apiKey })
            return NextResponse.json(result)
        }

        return NextResponse.json({ error: "Invalid action" }, { status: 400 })
    } catch (error) {
        console.error("[v0] Ollama API error:", error)
        return NextResponse.json(
            { error: error instanceof Error ? error.message : "Unknown error" },
            { status: 500 },
        )
    }
}
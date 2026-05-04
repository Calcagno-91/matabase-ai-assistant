interface ClaudeContentBlock {
    type: string
    text?: string
}

interface ClaudeResponse {
    content?: ClaudeContentBlock[]
    error?: { message?: string }
}

export class ClaudeService {
    private apiKey?: string
    private baseUrl: string
    private model: string

    constructor(apiKey?: string, baseUrl?: string, model?: string) {
        this.apiKey = apiKey
        this.baseUrl = baseUrl || "https://api.anthropic.com"
        this.model = model || "claude-sonnet-4-20250514"
    }

    private async callAnthropic(prompt: string, systemPrompt: string | null = null, cacheSystem = false): Promise<string> {
        if (!this.apiKey) throw new Error("Claude API key not configured")

        const systemBlock = systemPrompt
            ? cacheSystem
                ? [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }]
                : systemPrompt
            : undefined

        const response = await fetch(`${this.baseUrl}/v1/messages`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-api-key": this.apiKey,
                "anthropic-version": "2023-06-01",
                ...(cacheSystem ? { "anthropic-beta": "prompt-caching-2024-07-31" } : {}),
            },
            body: JSON.stringify({
                model: this.model,
                max_tokens: 4500,
                temperature: 0.3,
                messages: [{ role: "user", content: prompt }],
                ...(systemBlock ? { system: systemBlock } : {}),
            }),
        })

        const json = (await response.json().catch(() => ({}))) as ClaudeResponse
        if (!response.ok) {
            throw new Error(json?.error?.message || response.statusText || "Anthropic API error")
        }

        const contentBlock = json?.content?.[0]
        if (contentBlock?.type === "text" && typeof contentBlock.text === "string") {
            return contentBlock.text
        }

        return "[Claude] Risposta non testuale."
    }

    async generateCompletion(prompt: string, systemPrompt?: string): Promise<string> {
        try {
            if (this.apiKey) {
                return await this.callAnthropic(prompt, systemPrompt ?? null, !!systemPrompt)
            }

            const res = await fetch("/api/claude", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "generateCompletion", prompt, systemPrompt }),
            })

            if (!res.ok) {
                const err = await res.json().catch(() => ({}))
                throw new Error(err?.error || err?.message || "Claude API request failed")
            }

            const data = await res.json().catch(() => ({}))
            return (data?.result ?? data?.text ?? "").toString()
        } catch (error) {
            console.error("[Claude] Errore:", error)
            return "[Claude] Errore nella richiesta."
        }
    }
}

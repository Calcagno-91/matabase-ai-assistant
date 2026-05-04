interface OpenAIMessage {
    role: "system" | "user" | "assistant"
    content: string
}

interface OpenAIResponse {
    choices?: Array<{
        message?: {
            content?: string
        }
    }>
}

export class OpenAIService {
    private apiKey: string
    private baseUrl: string
    private model: string

    constructor(apiKey?: string, baseUrl?: string, model?: string) {
        this.apiKey = apiKey || ""
        this.baseUrl = baseUrl || "https://api.openai.com/v1"
        this.model = model || "gpt-3.5-turbo"
    }

    async generateCompletion(prompt: string, systemPrompt?: string): Promise<string> {
        const resolvedSystem = systemPrompt ||
            "Sei un assistente esperto in analisi dati e visualizzazione che aiuta a generare dashboard per Metabase."

        const isReasoningModel = /^o\d/i.test(this.model)

        type CallParams = {
            useCompletionTokens: boolean
            includeTemperature: boolean
            includeTopP: boolean
        }

        const callWithParams = async (p: CallParams): Promise<string> => {
            const temperature = (isReasoningModel || p.useCompletionTokens) ? 1 : 0.3
            const messages: OpenAIMessage[] = [
                { role: "system", content: resolvedSystem },
                { role: "user", content: prompt },
            ]
            const requestBody: Record<string, any> = {
                model: this.model,
                messages,
                ...(p.includeTemperature ? { temperature } : {}),
                ...(p.includeTopP ? { top_p: 0.95 } : {}),
                ...(p.useCompletionTokens ? { max_completion_tokens: 4000 } : { max_tokens: 4000 }),
            }

            const response = await fetch(`${this.baseUrl}/chat/completions`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${this.apiKey}`,
                },
                body: JSON.stringify(requestBody),
            })

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}))
                const unsupportedParam: string | undefined = errorData?.error?.code === "unsupported_parameter"
                    ? errorData?.error?.param
                    : undefined
                if (unsupportedParam) throw new Error(`UNSUPPORTED:${unsupportedParam}`)
                throw new Error(`OpenAI API error: ${errorData?.error?.message || response.statusText}`)
            }

            const data: OpenAIResponse = await response.json()
            return data.choices?.[0]?.message?.content?.trim() || ""
        }

        const attempts: CallParams[] = [
            { useCompletionTokens: isReasoningModel, includeTemperature: true, includeTopP: true },
            { useCompletionTokens: true, includeTemperature: true, includeTopP: true },
            { useCompletionTokens: true, includeTemperature: false, includeTopP: true },
            { useCompletionTokens: true, includeTemperature: false, includeTopP: false },
            { useCompletionTokens: false, includeTemperature: true, includeTopP: true },
            { useCompletionTokens: false, includeTemperature: false, includeTopP: true },
            { useCompletionTokens: false, includeTemperature: false, includeTopP: false },
        ]

        let lastError: unknown
        for (const attempt of attempts) {
            try {
                return await callWithParams(attempt)
            } catch (err) {
                lastError = err
                if (!(err instanceof Error) || !err.message.startsWith("UNSUPPORTED:")) {
                    throw err
                }
            }
        }

        throw lastError instanceof Error ? lastError : new Error("OpenAI API error")
    }
}

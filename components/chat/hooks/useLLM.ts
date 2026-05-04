import { useCallback, useMemo } from "react"
import { ClaudeService } from "@/lib/services/claude-service"

/**
 * Gestisce tutto cio che riguarda il modello linguistico:
 * - routing tra OpenAI / Claude / Ollama
 * - utilita per parsing e descrizione schema
 *
 * Nessuna dipendenza da stato UI o messaggi -- testabile in isolamento.
 */
export function useLLM() {
    const claudeService = useMemo(() => new ClaudeService(), [])

    const callLLM = useCallback(async (
        prompt: string,
        _platform = "metabase",
        systemPrompt?: string
    ): Promise<string> => {
        const aiSettings = JSON.parse(localStorage.getItem("aiSettings") || '{"model":"openai"}')

        if (aiSettings.model === "claude") {
            return claudeService.generateCompletion(prompt, systemPrompt)
        }

        if (aiSettings.model === "ollama") {
            const res = await fetch("/api/ollama", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    action: "generateCompletion",
                    prompt,
                    systemPrompt,
                    baseUrl: aiSettings?.ollama?.baseUrl,
                    model: aiSettings?.ollama?.model,
                }),
            })
            if (!res.ok) throw new Error("Failed to generate completion with Ollama")
            return (await res.json()).result
        }

        const response = await fetch("/api/openai", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "generateCompletion", prompt, systemPrompt }),
        })
        if (!response.ok) throw new Error("Failed to generate completion with OpenAI")
        return (await response.json()).result
    }, [claudeService])

    const stripFences = useCallback((raw: string) =>
        raw.replace(/^```(?:json|sql)?\s*/i, "").replace(/```$/, "").trim()
        , [])

    const resolveMongoPath = useCallback((field: any, allFields: any[]): string => {
        const idToField = Object.fromEntries(allFields.map((f) => [f.id, f]))
        let path = field.name
        let current = field
        while (current.parent_id && idToField[current.parent_id]) {
            current = idToField[current.parent_id]
            if (current.base_type === "type/Dictionary") path = `${current.name}.${path}`
            else break
        }
        return path
    }, [])

    return { callLLM, stripFences, resolveMongoPath }
}

/**
 * Prompt puro per la correzione automatica di una query che fallisce in Metabase.
 */

export interface RepairPromptParams {
    dbEngine: string
    cardName: string
    visualizationType: string
    currentQuery: any
    metabaseErr: string
    tablesDescription?: string
    foreignKeysDesc?: string
    dimensions?: string[]
    metrics?: string[]
    previousAttempts?: Array<{ query: any; error: string }>
    emptyResult?: boolean
    sampleValues?: Record<string, any[]>
}

export function buildRepairPrompt(params: RepairPromptParams): string {
    const {
        dbEngine, cardName, visualizationType, currentQuery,
        metabaseErr, tablesDescription, foreignKeysDesc, dimensions, metrics,
        previousAttempts, emptyResult, sampleValues,
    } = params

    const isMongo = dbEngine === "mongo"
    const outputRules = isMongo
        ? `Restituisci SOLO JSON valido:\n{\n  "collection": "nome_collection",\n  "query": [ ...pipeline... ]\n}`
        : "Restituisci SOLO la query SQL, senza commenti."

    const queryStr = isMongo
        ? JSON.stringify(currentQuery, null, 2)
        : String(currentQuery)

    const prevSection = previousAttempts && previousAttempts.length > 0
        ? `\nTentativi precedenti falliti (NON ripetere le stesse modifiche):\n${previousAttempts.map((a, i) =>
            `Tentativo ${i + 1}:\n${typeof a.query === "string" ? a.query : JSON.stringify(a.query, null, 2)}\nErrore: ${a.error}`
        ).join("\n---\n")}\n`
        : ""

    const sampleSection = sampleValues && Object.keys(sampleValues).length > 0
        ? `\nValori reali campione dai dati (usa questi per correggere filtri e confronti):\n${Object.entries(sampleValues).map(([field, vals]) =>
            `- ${field}: ${vals.slice(0, 5).map(v => JSON.stringify(v)).join(", ")}`
        ).join("\n")
        }\n`
        : ""

    const problemDescription = emptyResult
        ? `La query esegue senza errori ma restituisce ZERO righe.
Possibili cause: filtro troppo restrittivo, confronto case-sensitive, formato data errato, campo sbagliato.
${sampleSection}Semplifica o rimuovi i filtri problematici. Se il filtro e essenziale, correggilo in base ai valori campione sopra.`
        : `Errore Metabase: ${metabaseErr}`

    return `Sei un assistente esperto di ${isMongo ? "mongo" : "SQL"}. Correggi questa query per la card Metabase.

Card: "${cardName}" (${visualizationType})
${dimensions?.length ? `Dimensions attese: ${dimensions.join(", ")}` : ""}
${metrics?.length ? `Metrics attese: ${metrics.join(", ")}` : ""}

Schema disponibile:
${tablesDescription ?? "(non disponibile)"}
${foreignKeysDesc ? `Foreign keys:\n${foreignKeysDesc}` : ""}

Query attuale:
${queryStr}

Problema: ${problemDescription}
${prevSection}
Regole:
- Non inventare colonne non presenti nello schema
- Mantieni l'intento originale della card
- Usa sintassi, funzioni data e keyword compatibili con ${dbEngine}
- Per H2 usa FORMATDATETIME(campo_data, 'yyyy-MM') per periodi mensili; non usare DATE_TRUNC
- Evita alias riservati come month/year/date/count/order/group/user; usa period_label/year_label/record_count
- Se dopo 2 tentativi la query e ancora complessa, semplificala drasticamente
- Per zero risultati: rimuovi o allarga i filtri, non aggiungerne di nuovi
${outputRules}`
}

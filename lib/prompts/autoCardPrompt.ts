import type { AutoTemplate } from "@/lib/types"
const DEFAULT_TEMPLATELESS_CARD_COUNT = 5

export interface AutoCardPromptParams {
    dbEngine: string
    isMongo: boolean
    tablesDescription: string
    foreignKeys: string[]
    userGoal: string
    templateCards: AutoTemplate["cards"]
    includeVizGuidelines: boolean
    collectionNames?: string[]
}

// ---- Viz guidelines --------------------------------------------------------
// STATICO — finisce nel system prompt, candidato al caching

const VIZ_GUIDELINES_METABASE = `VIZ Metabase — scegli in base alla struttura query, non all'intento.

scalar       | 1 riga, 1 metrica numerica esatta
smartscalar  | ≥2 righe, 1 metrica, 1 dim temporale DATE/TIMESTAMP reale, righe ordinate per tempo → usa la funzione data corretta per l'engine SQL; $group._id con oggetto nominato in Mongo; stringa "2024-01" → VIETATO
line         | 1 dim temporale, 1+ metriche → trend nel tempo (default per serie temporali)
area         | come line + più serie cumulative o sovrapposte; volumi > precisione
bar          | 1 dim categoriale, 1+ metriche con scale simili → confronto categorie
row          | come bar ma etichette lunghe o molte categorie
pie          | 1 dim categoriale cardinalità ≤7, 1 metrica, significato = quota/%; NON per temporali
combo        | esattamente 2 metriche con scale/unità diverse sulla stessa dim
waterfall    | valori = incrementi/decrementi con ordine semantico
map          | colonne geo standardizzate (country/state/region); NON lat/lon; NON TOPN
table        | dati dettagliati, molte colonne, o nessun tipo applicabile`

// ---- Parte statica del system prompt ---------------------------------------
// Tutto ciò che NON dipende da tabelle, FK, goal, template

function buildSystemPrompt(
    isMongo: boolean,
    includeVizGuidelines: boolean
): string {
    const vizGuidelines = includeVizGuidelines ? VIZ_GUIDELINES_METABASE : ""

    const supportVizTypes = `"smartscalar" | "scalar" | "pie"`

    const engineLabel = isMongo ? "MongoDB" : "Metabase"

    const queryRules = isMongo
        ? `- Usa pipeline di aggregazione MongoDB
- NON usare alias (AS) — usa $project per rinominare i campi
- $project finale rimuove sempre _id: { _id: 0 }
- "collection" = solo nome senza schema (es: "orders" non "public.orders")
- Raggruppa date con $dateToString o $dateTrunc`
        : `- Join tra tabelle dove utile; alias colonne con virgolette doppie (AS "nome")
- Date: raggruppa con la funzione corretta per ${engineLabel}; H2 usa FORMATDATETIME(campo_data, 'yyyy-MM'), PostgreSQL usa DATE_TRUNC, MySQL usa DATE_FORMAT
- Evita alias SQL riservati: non usare month/year/date/count/order/group/user; usa period_label/year_label/record_count
- Ordine SELECT: temporale → dimensione → metrica`

    return `Sei un esperto di analisi dati che genera dashboard strutturate in JSON per ${engineLabel}.

QUERY — regole generali:
${queryRules}
- Usa SOLO colonne esistenti nelle tabelle descritte — non inventare nomi
- Evita ID nei grafici, usa colonne descrittive
- Alta cardinalità → TOPN

Campo "priority":
- "main"      → visualizzazione principale, la più importante → AL PIU' UNA
- "secondary" → utile per il contesto
- "support"   → usa ${supportVizTypes}

CONTEGGI:
- Se nel messaggio utente e' presente un blocco "TEMPLATE UTENTE", segui ESATTAMENTE le card elencate (numero, priority, viz). Non aggiungere card extra, non saltare card.
- Se NON c'e' template utente, default: 1 main + 2 secondary + 2 support (totale 5 card).

${vizGuidelines}`
}

// ---- Template block --------------------------------------------------------

function buildTemplateBlock(templateCards: AutoTemplate["cards"], generalGoal: string): string {
    const enabled = templateCards.filter((c) => c.enabled)
    if (enabled.length === 0) return ""

    const lines = enabled
        .map((c, i) => {
            const viz = (c.visualizationType ?? "").trim() || "SCEGLI_LA_MIGLIORE"
            const goal = (c.subGoal ?? "").trim() || "-"
            return `${i + 1}. priority=${c.priority} viz=${viz} goal=${goal}`
        })
        .join("\n")

    return `TEMPLATE UTENTE (OBBLIGATORIO):
Obiettivo: ${generalGoal}
Card da generare nell'ordine esatto:
${lines}

Regole TASSATIVE:
- NON generare card extra o diverse da quelle elencate
- Rispetta priority e visualizationType indicati per ogni card
- Se visualizationType = SCEGLI_LA_MIGLIORE → scegli in base alla struttura query`
}

// ---- Main builder ----------------------------------------------------------
// Ritorna { system, user } invece di una stringa unica.
// - system: parte statica → va nel system prompt, candidata al caching
// - user: parte dinamica → cambia ogni chiamata (tabelle, FK, goal, template)

export function buildAutoCardPrompt(params: AutoCardPromptParams): { system: string; user: string } {
    const {
        dbEngine, isMongo, tablesDescription, foreignKeys, userGoal,
        templateCards, includeVizGuidelines, collectionNames,
    } = params

    const enabledCards = templateCards.filter((c) => c.enabled)
    const cardsToGenerate = enabledCards.length > 0 ? enabledCards.length : DEFAULT_TEMPLATELESS_CARD_COUNT
    const templateBlock = enabledCards.length > 0 ? buildTemplateBlock(templateCards, userGoal) : ""

    const fkSection = foreignKeys.length > 0
        ? `FK: ${foreignKeys.join("; ")}`
        : ""

    // Viz guidelines: ON se almeno una card non ha viz definita, o se non c'è template
    const hasGoal = (s?: string) => {
        const t = (s ?? "").trim()
        return t.length > 0 && t !== "-"
    }
    const allHaveVizAndGoal = enabledCards.length > 0 && enabledCards.every((c) =>
        (c.visualizationType ?? "").trim().length > 0 && hasGoal(c.subGoal)
    )
    const someHaveVizWithoutGoal = enabledCards.some((c) =>
        (c.visualizationType ?? "").trim().length > 0 && !hasGoal(c.subGoal)
    )
    const needsVizGuidelines = (includeVizGuidelines && !allHaveVizAndGoal) || someHaveVizWithoutGoal
    const queryEngineRules = isMongo
        ? `- Pipeline aggregazione Mongo; $project finale rimuove _id; "collection" = solo nome senza schema`
        : `- SQL ${dbEngine}; qualifica sempre con schema.tabella in FROM/JOIN
- Usa funzioni data compatibili con ${dbEngine}: H2 => FORMATDATETIME(campo_data, 'yyyy-MM'), PostgreSQL => DATE_TRUNC, MySQL => DATE_FORMAT
- Evita alias riservati (month/year/date/count/order/group/user); usa period_label/year_label/record_count`

    const mongoAliasNote = "" // già nel system prompt per Mongo

    // Hint collection per Mongo
    const collectionHint = isMongo && collectionNames?.length
        ? `\nCollection disponibili: ${collectionNames.map(n => `"${n}"`).join(", ")}`
        : ""

    const system = buildSystemPrompt(isMongo, needsVizGuidelines)

    const queryField = isMongo
            ? `      "Query ${dbEngine}": "...",
      "collection": "nome_collection",`
            : `      "Query ${dbEngine}": "...",`

    const user = `Tabelle disponibili (${dbEngine}):
${tablesDescription}
${fkSection}${collectionHint}

Obiettivo: ${userGoal}

${templateBlock}
${enabledCards.length > 0
            ? `Genera ESATTAMENTE ${cardsToGenerate} card come da template.`
            : `Genera ${DEFAULT_TEMPLATELESS_CARD_COUNT} visualizzazioni utili in base all'obiettivo, ognuna con:`}

- Nome descrittivo della card
- Una query ${isMongo ? "MongoDB" : dbEngine} completa e ottimizzata
${queryEngineRules}
- Se il database non supporta funzioni complesse, usa subquery
- Tipo di visualizzazione più adatto in base alla domanda e alla struttura dati

Per ogni card specifica (devono corrispondere agli alias nella query):
- "dimensions": colonne usate per l'asse X / raggruppamento
- "metrics": colonne numeriche usate per l'asse Y / aggregazione

Rispondi con JSON valido (tutti i campi obbligatori):
{
  "dashboardTitle": "titolo conciso",
  "dashboardSubtitle": "frase descrittiva max 15 parole",
  "cards": [{
    "name": "nome card",
${queryField}
    "visualizationType": "tipo",
    "priority": "main|secondary|support",
    "dimensions": ["alias_colonna_X"],
    "metrics": ["alias_colonna_Y"]
  }]
}
IMPORTANTE: dimensions e metrics devono usare ESATTAMENTE gli alias del SELECT, non nomi di tabella o colonne originali.`

    return { system, user }
}

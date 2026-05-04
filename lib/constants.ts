import type { VisualizationType, CardPriority, AutoTemplateCard } from "@/lib/types"

// Limite ragionevole per dashboard generate. 1 main + N support/secondary.
// Bump da 5 a 12 per supportare card aggiunte dinamicamente al template.
export const MAX_CARDS = 12
export const MAX_INPUT_LENGTH = 5000

export const DEFAULT_GOAL =
    "Sfruttare la struttura e i collegamenti presenti nei dati per generare visualizzazioni utili, esplorative e orientate all'azione."

export const INITIAL_MESSAGE =
    "🐶 Woof! Ciao amico! È il tuo amico Mr. Peanutbutter pronto ad aiutarti a creare la miglior dashboard di sempre! Hai già un nome in mente per questa meraviglia?"

export const PRIORITY_MAP: Record<string, number> = { main: 0, support: 1, secondary: 2 }

export const PRIORITY_LABEL: Record<CardPriority, string> = {
    main: "Principale",
    support: "Supporto",
    secondary: "Secondaria",
}

export const PRIORITY_DESC: Record<CardPriority, string> = {
    main: "Card principale: focus KPI / trend più importante.",
    support: "Card di supporto: KPI rapidi, breakdown o indicatori.",
    secondary: "Card secondarie: contesto e confronti utili.",
}

export const BADGE_CLASS: Record<CardPriority, string> = {
    main: "badgeMain",
    support: "badgeSupport",
    secondary: "badgeSecondary",
}

export const VISUALIZATIONS = [
    { type: "table" as VisualizationType, name: "Tabella", icon: "M3 3h18v4H3V3m0 6h18v4H3V9m0 6h18v4H3v-4z" },
    { type: "line" as VisualizationType, name: "Linea", icon: "M3,17L9,11L13,15L21,7V19H3V17Z" },
    { type: "bar" as VisualizationType, name: "Barre", icon: "M3 3h2v18H3V3m4 6h2v12H7V9m4 4h2v8h-2v-8m4-6h2v14h-2V7m4 8h2v6h-2v-6z" },
    { type: "pie" as VisualizationType, name: "Torta", icon: "M11 2v20c-5-0.5-9-4.8-9-10s4-9.5 9-10m2 0v9h9c-0.5-5-4.8-9-9-9m9 11h-9v9c5-0.5 9-4.8 9-9z" },
    { type: "scalar" as VisualizationType, name: "Valore singolo", icon: "M4 9h16v6H4z" },
    { type: "area" as VisualizationType, name: "Area", icon: "M2 22h20v-2H2v2M2 17l6-6l4 4l6-6l4 4V4H2v13z" },
    { type: "scatter" as VisualizationType, name: "Dispersione", icon: "M6 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M18 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M6 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M18 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0" },
    { type: "map" as VisualizationType, name: "Mappa", icon: "M15.5 4c-2.5 0-4.5 2-4.5 4.5 0 3.4 4.5 8.5 4.5 8.5s4.5-5.1 4.5-8.5c0-2.5-2-4.5-4.5-4.5M15.5 11a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z" },
    { type: "funnel" as VisualizationType, name: "Imbuto", icon: "M3 4h18l-7 10v4l-4 2v-6L3 4z" },
    { type: "waterfall" as VisualizationType, name: "Cascata", icon: "M4 20h2v-8H4v8m4 0h2V4H8v16m4 0h2v-6h-2v6m4 0h2v-4h-2v4m4 0h2v-2h-2v2z" },
    { type: "combo" as VisualizationType, name: "Composizione", icon: "M3 13h2v7H3v-7m4-7h2v14H7V6m4 3h2v11h-2V9m4-6h2v17h-2V3m4 4h2v13h-2V7z M3 16.5L9 10.5L13 14.5L21 6.5" },
    { type: "smartscalar" as VisualizationType, name: "Tendenza", icon: "M3.5 18.5L9.5 12.5L13.5 16.5L22 7.5M9.5 12.5m-1.5 0a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M13.5 16.5m-1.5 0a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0" },
    { type: "row" as VisualizationType, name: "Riga", icon: "M3 3v18h18V3H3zm16 16H5V5h14v14z M6 7h10 M6 11h8 M6 15h12" },
] as const

export const INITIAL_TEMPLATE_CARDS: AutoTemplateCard[] = [
    { enabled: false, priority: "main", subGoal: "" },
    { enabled: false, priority: "support", subGoal: "" },
    { enabled: false, priority: "support", subGoal: "" },
    { enabled: false, priority: "secondary", subGoal: "" },
    { enabled: false, priority: "secondary", subGoal: "" },
]

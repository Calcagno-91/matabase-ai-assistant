import React from "react"
import type { GeneratedCard } from "@/lib/types"

const PRIORITY_COLOR: Record<string, string> = {
    main: "#6366f1",
    secondary: "#8b5cf6",
    support: "#0ea5e9",
}

const VIZ_LABEL: Record<string, string> = {
    line: "Linea", area: "Area", bar: "Barre", row: "Barre orizz.", pie: "Torta",
    scalar: "Numero", smartscalar: "Trend", table: "Tabella", combo: "Combo",
    waterfall: "Cascata", map: "Mappa",
}

interface Props {
    dashboardName: string
    dashboardUrl: string
    dashboardTitle?: string
    dashboardSubtitle?: string
    cards?: GeneratedCard[]
}

export function DashboardSuccessMessage({ dashboardName, dashboardUrl, dashboardTitle, dashboardSubtitle, cards }: Props) {
    return (
        <div className="dash-success">
            {/* Header */}
            <div className="dash-success-header">
                <span className="dash-success-icon">🎉</span>
                <div>
                    <div className="dash-success-label">Dashboard creata con successo!</div>
                </div>
            </div>

            {/* Title / Subtitle block */}
            {(dashboardTitle || dashboardSubtitle) && (
                <div className="dash-success-meta">
                    {dashboardTitle && (
                        <div className="dash-success-meta-title">{dashboardTitle}</div>
                    )}
                    {dashboardSubtitle && (
                        <div className="dash-success-meta-subtitle">{dashboardSubtitle}</div>
                    )}
                </div>
            )}

            {/* Cards list */}
            {cards && cards.length > 0 && (
                <div className="dash-success-cards">
                    <div className="dash-success-cards-header">
                        <span className="dash-success-cards-count">{cards.length}</span>
                        {cards.length === 1 ? " visualizzazione creata" : " visualizzazioni create"}
                    </div>
                    {cards.map((card, i) => (
                        <div key={i} className="dash-success-card">
                            <span
                                className="dash-success-card-dot"
                                style={{ background: PRIORITY_COLOR[card.priority] || "#94a3b8" }}
                            />
                            <span className="dash-success-card-name">{card.name}</span>
                            <span className="dash-success-card-viz">
                                {VIZ_LABEL[card.visualizationType] || card.visualizationType}
                            </span>
                        </div>
                    ))}
                </div>
            )}

            {/* CTA */}
            <a href={dashboardUrl} target="_blank" rel="noreferrer" className="dash-success-btn">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                    <polyline points="15 3 21 3 21 9" />
                    <line x1="10" y1="14" x2="21" y2="3" />
                </svg>
                Apri dashboard
            </a>
        </div>
    )
}

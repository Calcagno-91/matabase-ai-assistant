"use client"
import React, { useState, useCallback } from "react"
import type { AutoTemplate, AutoTemplateCard, CardPriority, VisualizationType } from "@/lib/types"
import {
    VISUALIZATIONS,
    PRIORITY_LABEL,
    PRIORITY_DESC,
    BADGE_CLASS,
    INITIAL_TEMPLATE_CARDS,
    MAX_CARDS,
} from "@/lib/constants"

// ─── TemplateCardBox ────────────────────────────────────────────────────────

interface CardBoxProps {
    idx: number
    card: AutoTemplateCard
    setEnabled: (idx: number, v: boolean) => void
    setViz: (idx: number, v?: VisualizationType) => void
    setSubGoal: (idx: number, v: string) => void
    onRemove?: (idx: number) => void
}

const TemplateCardBox = React.memo(function TemplateCardBox({
    idx, card: c, setEnabled, setViz, setSubGoal, onRemove,
}: CardBoxProps) {
    return (
        <div className={`tplCard ${c.enabled ? "isEnabled" : ""}`}>
            <div className="tplCardHead">
                <label className="tplCheck">
                    <input
                        type="checkbox"
                        checked={c.enabled}
                        onChange={(e) => setEnabled(idx, e.target.checked)}
                    />
                    <span className={`tplBadge ${BADGE_CLASS[c.priority as CardPriority]}`}>
                        {PRIORITY_LABEL[c.priority]}
                    </span>
                </label>
                <div className="tplCardHeadRight">
                    <div className="tplDesc">{PRIORITY_DESC[c.priority as CardPriority]}</div>
                    {onRemove && (
                        <button
                            type="button"
                            className="tplCardRemove"
                            onClick={() => onRemove(idx)}
                            aria-label="Rimuovi card"
                            title="Rimuovi card"
                        >
                            ✕
                        </button>
                    )}
                </div>
            </div>

            {c.enabled && (
                <div className="tplFields">
                    <div className="tplField">
                        <div className="tplLabel">Sotto-obiettivo (facoltativo)</div>
                        <input
                            className="tplInput"
                            value={c.subGoal || ""}
                            onChange={(e) => setSubGoal(idx, e.target.value)}
                            placeholder="Es. Trend mensile / top categorie / ecc."
                        />
                    </div>

                    <div className="tplField">
                        <div className="tplLabel">Visualizzazione (opzionale)</div>
                        <select
                            className="tplSelect"
                            value={c.visualizationType ?? ""}
                            onChange={(e) => {
                                const v = e.target.value
                                setViz(idx, v ? (v as VisualizationType) : undefined)
                            }}
                        >
                            <option value="">Auto (lascia scegliere al modello)</option>
                            {VISUALIZATIONS.map((v) => (
                                <option key={v.type} value={v.type}>{v.name}</option>
                            ))}
                        </select>
                    </div>
                </div>
            )}
        </div>
    )
})

// ─── AddCardButton ──────────────────────────────────────────────────────────

interface AddBtnProps {
    priority: CardPriority
    onAdd: (priority: CardPriority) => void
    disabled?: boolean
    disabledReason?: string
}

function AddCardButton({ priority, onAdd, disabled, disabledReason }: AddBtnProps) {
    return (
        <button
            type="button"
            className={`tplAddBtn ${disabled ? "tplAddBtnDisabled" : ""}`}
            onClick={() => !disabled && onAdd(priority)}
            disabled={disabled}
            title={disabled ? disabledReason : `Aggiungi card ${PRIORITY_LABEL[priority].toLowerCase()}`}
        >
            <span className={`tplBadge ${BADGE_CLASS[priority]}`}>+</span>
            <span className="tplAddBtnLabel">Aggiungi {PRIORITY_LABEL[priority].toLowerCase()}</span>
        </button>
    )
}

// ─── TemplateEditorModal ─────────────────────────────────────────────────────

interface Props {
    open: boolean
    onClose: () => void
    onSave: (template: AutoTemplate) => Promise<void> | void
    contextLabels?: {
        databaseName?: string
        tableNames?: string[]
        collectionName?: string
    }
}

export function TemplateEditorModal({ open, onClose, onSave, contextLabels }: Props) {
    const [goal, setGoal] = useState("")
    const [cards, setCards] = useState<AutoTemplateCard[]>(INITIAL_TEMPLATE_CARDS.map((c) => ({ ...c })))
    const [saving, setSaving] = useState(false)

    const setEnabled = useCallback((idx: number, enabled: boolean) =>
        setCards((prev) => prev.map((c, i) => (i === idx ? { ...c, enabled } : c))), [])

    const setViz = useCallback((idx: number, visualizationType?: VisualizationType) =>
        setCards((prev) => prev.map((c, i) => (i === idx ? { ...c, visualizationType } : c))), [])

    const setSubGoal = useCallback((idx: number, subGoal: string) =>
        setCards((prev) => prev.map((c, i) => (i === idx ? { ...c, subGoal } : c))), [])

    const addCard = useCallback((priority: CardPriority) => {
        setCards((prev) => {
            if (prev.length >= MAX_CARDS) return prev
            // Vincolo: solo 1 main attivo (l'utente puo' avere slot main disabilitato preesistente,
            // ma una sola card main attiva).
            if (priority === "main" && prev.some((c) => c.priority === "main" && c.enabled)) return prev
            return [...prev, { enabled: true, priority, subGoal: "" }]
        })
    }, [])

    const removeCard = useCallback((idx: number) => {
        setCards((prev) => prev.filter((_, i) => i !== idx))
    }, [])

    const handleSave = useCallback(async () => {
        const trimmed = goal.trim()
        if (!trimmed) { alert("Inserisci un obiettivo generale (obbligatorio)."); return }

        const enabledCards = cards.filter((c) => c.enabled)
        try {
            setSaving(true)
            await onSave({
                generalGoal: trimmed,
                cards: enabledCards.length === 0 ? [] : enabledCards.map((c) => ({
                    ...c,
                    subGoal: (c.subGoal || "").trim() || undefined,
                    visualizationType: c.visualizationType || undefined,
                })),
            })
            onClose()
        } finally {
            setSaving(false)
        }
    }, [goal, cards, onSave, onClose])

    if (!open) return null

    // Group indices by priority preserving order
    const mainIdxs: number[] = []
    const supportIdxs: number[] = []
    const secondaryIdxs: number[] = []
    cards.forEach((c, i) => {
        if (c.priority === "main") mainIdxs.push(i)
        else if (c.priority === "support") supportIdxs.push(i)
        else if (c.priority === "secondary") secondaryIdxs.push(i)
    })
    const enabledCount = cards.filter((c) => c.enabled).length
    const totalCount = cards.length
    const atCap = totalCount >= MAX_CARDS
    const hasEnabledMain = cards.some((c) => c.priority === "main" && c.enabled)

    const commonProps = { setEnabled, setViz, setSubGoal, onRemove: removeCard }

    return (
        <div
            className="tplOverlay"
            role="dialog"
            aria-modal="true"
            onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
        >
            <div className="tplModal">

                {/* Header */}
                <div className="tplHeader">
                    <div className="tplHeaderTop">
                        <div className="tplHeaderText">
                            <div className="tplTitle">
                                Template dashboard
                                <span className="tplTitleTag">
                                    Ambito dati attivo
                                </span>
                            </div>
                            <div className="tplSubtitle">
                                Seleziona le card da generare e configura la visualizzazione. Puoi aggiungere o rimuovere card.
                            </div>
                            {(contextLabels?.tableNames?.length || contextLabels?.databaseName) && (
                                <div className="tplContextRow">
                                    <span className="tplContextRowLabel">Contesto:</span>
                                    {contextLabels.databaseName && (
                                        <span className="tplContextChip">{contextLabels.databaseName}</span>
                                    )}
                                    {contextLabels.tableNames?.map((t, i) => (
                                        <span key={`${t}-${i}`} className="tplContextChip">{t}</span>
                                    ))}
                                    {contextLabels.collectionName && (
                                        <span className="tplContextChip">{contextLabels.collectionName}</span>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                    <button className="tplClose" onClick={onClose} aria-label="Chiudi" type="button">✕</button>
                </div>

                {/* Body */}
                <div className="tplBody">

                    {/* Obiettivo generale */}
                    <div className="tplGoalSection">
                        <div className="tplGoalLabel">
                            Obiettivo generale *
                        </div>
                        <input
                            className="tplInput tplGoalInput"
                            value={goal}
                            onChange={(e) => setGoal(e.target.value)}
                            placeholder="Es. Panoramica vendite: KPI principali, trend mensile, top categorie e clienti"
                        />
                    </div>

                    {/* Card header */}
                    <div className="tplCardsHeader">
                        <div className="tplCardsTitle">Card del report</div>
                        <div className="tplCardsCounter">
                            {enabledCount === 0
                                ? "Nessuna selezionata — layout automatico"
                                : `${enabledCount} card selezionat${enabledCount === 1 ? "a" : "e"} su ${totalCount}`}
                            {atCap && <span className="tplCardsCapHint"> · limite raggiunto ({MAX_CARDS})</span>}
                        </div>
                    </div>

                    {/* Layout card */}
                    <div className="tplLayout">
                        <div className="tplMain">
                            {mainIdxs.map((idx) => (
                                <TemplateCardBox key={idx} idx={idx} card={cards[idx]} {...commonProps} />
                            ))}
                            <AddCardButton
                                priority="main"
                                onAdd={addCard}
                                disabled={atCap || hasEnabledMain}
                                disabledReason={
                                    atCap
                                        ? `Massimo ${MAX_CARDS} card`
                                        : "Solo una card principale puo' essere attiva"
                                }
                            />
                        </div>
                        <div className="tplRight">
                            {supportIdxs.map((idx) => (
                                <TemplateCardBox key={idx} idx={idx} card={cards[idx]} {...commonProps} />
                            ))}
                            <AddCardButton
                                priority="support"
                                onAdd={addCard}
                                disabled={atCap}
                                disabledReason={`Massimo ${MAX_CARDS} card`}
                            />
                        </div>
                        <div className="tplBottom">
                            {secondaryIdxs.map((idx) => (
                                <TemplateCardBox key={idx} idx={idx} card={cards[idx]} {...commonProps} />
                            ))}
                            <AddCardButton
                                priority="secondary"
                                onAdd={addCard}
                                disabled={atCap}
                                disabledReason={`Massimo ${MAX_CARDS} card`}
                            />
                        </div>
                    </div>
                </div>

                {/* Footer */}
                <div className="tplFooter">

                    <div className="tplFooterBtns">
                        <button className="tplBtn tplCancel" onClick={onClose} disabled={saving} type="button">
                            Annulla
                        </button>
                        <button className="tplBtn tplSave" onClick={handleSave} disabled={saving} type="button">
                            {saving ? "Generazione..." : "✓ Salva e genera"}
                        </button>
                    </div>
                </div>

            </div>
        </div>
    )
}

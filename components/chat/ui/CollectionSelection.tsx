"use client"
import React, { useState } from "react"

interface NormalizedCollection {
    id: string | number
    _name: string
    _isPersonal: boolean
    _path: string
}

interface Props {
    collections: any[]
    onConfirm: (id: string, name: string) => void
}

function normalizeCollection(c: any): NormalizedCollection {
    const name = (c?.name || "").trim() || "Senza nome"
    const isPersonal = Boolean(c?.is_personal) || c?.personal_owner_id != null
    const location = (c?.location || c?.effective_location || "").trim()
    // id null = root collection "Our analytics" — usiamo "root" come sentinel
    const id = (c.id == null || c.id === "root") ? "root" : c.id
    return {
        id,
        _name: name,
        _isPersonal: isPersonal,
        _path: location && location !== "/" ? location : "",
    }
}

export function CollectionSelection({ collections, onConfirm }: Props) {
    const [selected, setSelected] = useState<{ id: string; name: string } | null>(null)

    const normalized = collections
        .filter((c) => c != null)  // includi anche root (id: null)
        .map(normalizeCollection)
        .filter((c, index, arr) => arr.findIndex((x) => String(x.id) === String(c.id)) === index)
        .sort((a, b) => {
            // Root collection sempre prima, poi le cartelle, poi quelle personali
            if (a.id === "root") return -1
            if (b.id === "root") return 1
            return (a._isPersonal ? 1 : 0) - (b._isPersonal ? 1 : 0)
        })

    return (
        <div className="selection-container collection-selection">
            <div className="selection-head">
                <div className="selection-title">Dove vuoi salvare la dashboard?</div>
                <div className="selection-subtitle">Seleziona una collection</div>
            </div>

            <div className="collection-grid" role="radiogroup" aria-label="Collections">
                {normalized.map((c) => {
                    const icon = c._isPersonal ? "👤" : "📁"
                    const badge = c._isPersonal ? "Personale" : "Cartella"
                    const isSelected = selected?.id === String(c.id)

                    return (
                        <button
                            key={c.id}
                            type="button"
                            className={`collection-card selection-item${isSelected ? " selected" : ""}`}
                            role="radio"
                            aria-checked={isSelected}
                            onClick={() => setSelected({ id: c.id == null ? 'root' : String(c.id), name: c._name })}
                        >
                            <div className="collection-left">
                                <div className="collection-icon" aria-hidden="true">{icon}</div>
                            </div>
                            <div className="collection-main">
                                <div className="collection-top">
                                    <div className="collection-name" title={c._name}>{c._name}</div>
                                    <div className="collection-badge">{badge}</div>
                                </div>
                                {c._path
                                    ? <div className="collection-path" title={c._path}>{c._path}</div>
                                    : <div className="collection-hint">Salva qui la dashboard e le card</div>
                                }
                            </div>
                            <div className="collection-right">
                                <div className="collection-radio" aria-hidden="true" />
                            </div>
                        </button>
                    )
                })}
            </div>

            <button
                className="confirm-button"
                disabled={!selected}
                onClick={() => selected && onConfirm(selected.id, selected.name)}
            >
                Conferma collection
            </button>
        </div>
    )
}

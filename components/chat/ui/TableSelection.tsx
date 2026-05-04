"use client"
import React, { useState, useMemo, useCallback } from "react"

interface TableField {
  id: number
  name: string
  base_type?: string
  semantic_type?: string
}

interface Table {
  id: number
  name: string
  schema?: string
  fields?: TableField[]
}

interface RelatedMap {
  [key: string]: string[]
}

interface Props {
  tables: Table[]
  relatedTables: RelatedMap
  tableNameMap: Record<string, string>
  onConfirm: (selected: Array<{ id: string; name: string; schema: string }>) => void
  onInfoClick: (table: Table) => void
}

export function TableSelection({ tables, relatedTables, tableNameMap, onConfirm, onInfoClick }: Props) {
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState("")

  const toggle = useCallback((id: string) => {
    setChecked((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const selectedNames = useMemo(() => {
    return tables
      .filter((t) => checked.has(String(t.id)))
      .map((t) => t.name.toUpperCase())
  }, [tables, checked])

  const relatedSuggestions = useMemo(() => {
    const selectedSet = new Set(selectedNames)
    const related = new Set<string>()
    selectedSet.forEach((name) => {
      ;(relatedTables[name] || []).forEach((rel) => {
        const up = rel.toUpperCase()
        if (!selectedSet.has(up)) related.add(tableNameMap[up] || rel)
      })
    })
    return Array.from(related)
  }, [selectedNames, relatedTables, tableNameMap])

  const filtered = useMemo(() => {
    if (!search.trim()) return tables
    const term = search.toLowerCase()
    return tables.filter((t) => {
      const displayName = t.schema ? `${t.schema}.${t.name}` : t.name
      return displayName.toLowerCase().includes(term)
    })
  }, [tables, search])

  function handleConfirm(e: React.FormEvent) {
    e.preventDefault()
    const selected = tables
      .filter((t) => checked.has(String(t.id)))
      .map((t) => ({ id: String(t.id), name: t.name, schema: t.schema || "" }))
    onConfirm(selected)
  }

  return (
    <div className="selection-container">
      <p style={{ marginBottom: 10, fontWeight: "bold" }}>Seleziona le tabelle:</p>

      <div id="table-selection-sticky-header" style={{ position: "sticky", top: 0, zIndex: 50, background: "#fff", paddingBottom: 8 }}>
        <input
          type="text"
          placeholder="Cerca tabelle..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ width: "100%", padding: "8px 12px", border: "1px solid #d1d5db", borderRadius: 6, fontSize: 14, boxSizing: "border-box" }}
        />

        {relatedSuggestions.length > 0 && (
          <div style={{ position: "sticky", top: 0, zIndex: 50, margin: "8px 0", padding: 12, background: "#e3f2fd", border: "2px solid #2196f3", borderRadius: 10, fontSize: 14 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <span>🔗</span>
              <strong style={{ color: "#1976d2" }}>Tabelle correlate alle selezionate:</strong>
            </div>
            <ul style={{ margin: "8px 0 8px 20px", padding: 0, listStyleType: "disc" }}>
              {relatedSuggestions.map((t) => (
                <li key={t} style={{ margin: "4px 0", color: "#424242" }}>{t}</li>
              ))}
            </ul>
            <small style={{ color: "#666", fontStyle: "italic" }}>Relazioni trovate tramite chiavi esterne</small>
          </div>
        )}
      </div>

      <form onSubmit={handleConfirm} id="table-selection-form">
        {filtered.map((table) => {
          const displayName = table.schema && table.schema !== "null" && table.schema.trim()
            ? `${table.schema}.${table.name}`
            : table.name
          const id = String(table.id)
          return (
            <div key={table.id} className="table-checkbox">
              <div style={{ display: "flex", alignItems: "center", gap: 8, width: "100%" }}>
                <label htmlFor={`table-${table.id}`} style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    id={`table-${table.id}`}
                    checked={checked.has(id)}
                    onChange={() => toggle(id)}
                  />
                  <span>{displayName}</span>
                </label>

                <button
                  type="button"
                  className="table-info-btn"
                  onClick={() => onInfoClick(table)}
                  style={{ background: "none", border: "none", cursor: "pointer", padding: 4, display: "flex", alignItems: "center", color: "#6b7280" }}
                  title="Mostra informazioni tabella"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="10" />
                    <path d="M12 16v-4" />
                    <circle cx="12" cy="8" r="1" />
                  </svg>
                </button>
              </div>
            </div>
          )
        })}

        <button type="submit" className="confirm-button" id="confirm-tables-btn" disabled={checked.size === 0}>
          Conferma selezione ({checked.size})
        </button>
      </form>
    </div>
  )
}

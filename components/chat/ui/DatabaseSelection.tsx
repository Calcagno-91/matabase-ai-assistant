"use client"
import React, { useState } from "react"

const ENGINE_META: Record<string, { label: string; icon: string }> = {
  postgres: { label: "PostgreSQL", icon: "🐘" },
  mysql: { label: "MySQL", icon: "🐬" },
  mariadb: { label: "MariaDB", icon: "🦭" },
  sqlserver: { label: "SQL Server", icon: "🪟" },
  bigquery: { label: "BigQuery", icon: "🟦" },
  redshift: { label: "Redshift", icon: "🟥" },
  snowflake: { label: "Snowflake", icon: "❄️" },
  mongo: { label: "MongoDB", icon: "🍃" },
  h2: { label: "H2", icon: "🧪" },
  sqlite: { label: "SQLite", icon: "🧱" },
}

function getEngineMeta(engine: string) {
  const key = (engine || "").toLowerCase()
  return ENGINE_META[key] || { label: key.toUpperCase() || "SQL", icon: "🗄️" }
}

interface Props {
  databases: any[]
  onConfirm: (id: string, name: string) => void
}

export function DatabaseSelection({ databases, onConfirm }: Props) {
  const [selected, setSelected] = useState<{ id: string; name: string } | null>(null)

  return (
    <div className="selection-container db-selection">
      <div className="selection-head">
        <div className="selection-title">Seleziona il database</div>
        <div className="selection-subtitle">Scegli la sorgente dati da usare per la dashboard</div>
      </div>

      <div className="db-grid" role="radiogroup" aria-label="Database">
        {databases.map((db) => {
          const meta = getEngineMeta(db.engine)
          const isSelected = selected?.id === String(db.id)
          return (
            <button
              key={db.id}
              type="button"
              className={`db-card selection-item${isSelected ? " selected" : ""}`}
              role="radio"
              aria-checked={isSelected}
              onClick={() => setSelected({ id: String(db.id), name: db.name })}
            >
              <div className="db-card-left">
                <div className="db-icon" aria-hidden="true">{meta.icon}</div>
              </div>
              <div className="db-card-main">
                <div className="db-name" title={db.name}>{db.name}</div>
              </div>
              <div className="db-card-right">
                <div className="db-radio" aria-hidden="true" />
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
        Conferma database
      </button>
    </div>
  )
}

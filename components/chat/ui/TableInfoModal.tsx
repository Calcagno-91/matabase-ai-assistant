"use client"
import React, { useEffect } from "react"
import { createPortal } from "react-dom"

interface Field {
    id?: number | string
    name: string
    base_type?: string
    semantic_type?: string   // "type/PK" | "type/FK" | undefined
    fk_target_field?: { name: string; table_id?: number }  // Metabase
    target?: { name?: string; table_id?: number }          // Metabase alt
}

interface Table {
    id: number
    name: string
    schema?: string
    fields?: Field[]
    relatedTables?: string[]
}

interface Props {
    table: Table
    fields: Field[]
    relatedTables?: string[]  // tabelle correlate passate dall'esterno
    onClose: () => void
}

export function TableInfoModal({ table, fields, relatedTables, onClose }: Props) {
    const displayName =
        table.schema && table.schema !== "null" && table.schema.trim()
            ? `${table.schema}.${table.name}`
            : table.name

    // Chiudi con Escape
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose() }
        document.addEventListener("keydown", onKey)
        return () => document.removeEventListener("keydown", onKey)
    }, [onClose])

    const modal = (
        <div
            role="dialog"
            aria-modal="true"
            aria-label={`Dettagli tabella ${displayName}`}
            onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
            style={{
                position: "fixed", inset: 0,
                background: "rgba(0,0,0,.5)",
                display: "flex", alignItems: "center", justifyContent: "center",
                zIndex: 99999, padding: 20,
            }}
        >
            <div style={{
                background: "#fff", borderRadius: 12,
                maxWidth: 600, width: "100%", maxHeight: "80vh",
                overflow: "hidden", display: "flex", flexDirection: "column",
                boxShadow: "0 20px 25px -5px rgba(0,0,0,.15)",
            }}>
                {/* Header */}
                <div style={{
                    display: "flex", justifyContent: "space-between", alignItems: "center",
                    padding: "16px 20px", borderBottom: "1px solid #e5e7eb",
                }}>
                    <div>
                        <h3 style={{ margin: 0, fontSize: 18, fontWeight: 600, color: "#111827" }}>
                            {displayName}
                        </h3>
                        <p style={{ margin: "4px 0 0", fontSize: 14, color: "#6b7280" }}>
                            Informazioni sulla tabella
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Chiudi"
                        style={{
                            display: "flex", alignItems: "center", justifyContent: "center",
                            width: 36, height: 36,
                            background: "#f3f4f6", border: "none", borderRadius: 8,
                            cursor: "pointer", color: "#374151",
                            fontSize: 18, fontWeight: 700, lineHeight: 1,
                            flexShrink: 0,
                        }}
                    >
                        ✕
                    </button>
                </div>

                {/* Body */}
                <div style={{ padding: 20, overflowY: "auto", flex: 1 }}>
                    <h4 style={{ margin: "0 0 12px", fontSize: 14, fontWeight: 600, color: "#374151" }}>
                        Colonne ({fields.length})
                    </h4>
                    <div style={{ border: "1px solid #e5e7eb", borderRadius: 8, overflow: "hidden" }}>
                        <table style={{ width: "100%", borderCollapse: "collapse" }}>
                            <thead>
                                <tr style={{ background: "#f9fafb" }}>
                                    {["Nome", "Tipo", "Chiave"].map((h) => (
                                        <th
                                            key={h}
                                            style={{
                                                padding: 12, textAlign: "left",
                                                fontSize: 12, fontWeight: 600, color: "#6b7280",
                                                textTransform: "uppercase", letterSpacing: "0.05em",
                                                borderBottom: "1px solid #e5e7eb",
                                            }}
                                        >
                                            {h}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {fields.map((field, i) => (
                                    <tr key={field.id ?? `${field.name}-${field.base_type ?? "unknown"}-${i}`} style={{ background: i % 2 === 0 ? "#fff" : "#f9fafb" }}>
                                        <td style={{
                                            padding: 12, fontSize: 14, color: "#111827",
                                            borderBottom: i < fields.length - 1 ? "1px solid #e5e7eb" : "none",
                                        }}>
                                            {field.name}
                                        </td>
                                        <td style={{
                                            padding: 12, fontSize: 13, color: "#6b7280",
                                            fontFamily: "monospace",
                                            borderBottom: i < fields.length - 1 ? "1px solid #e5e7eb" : "none",
                                        }}>
                                            {field.base_type ?? "unknown"}
                                        </td>
                                        <td style={{
                                            padding: "8px 12px", fontSize: 12,
                                            borderBottom: i < fields.length - 1 ? "1px solid #e5e7eb" : "none",
                                        }}>
                                            {field.semantic_type === "type/PK" && (
                                                <span style={{ padding: "2px 7px", background: "#dbeafe", color: "#1e40af", borderRadius: 4, fontWeight: 700 }}>PK</span>
                                            )}
                                            {field.semantic_type === "type/FK" && (
                                                <>
                                                    <span style={{ padding: "2px 7px", background: "#fef3c7", color: "#92400e", borderRadius: 4, fontWeight: 700 }}>FK</span>
                                                    {(field.fk_target_field?.name || field.target?.name) && (
                                                        <span style={{ marginLeft: 6, fontSize: 11, color: "#6b7280" }}>
                                                            → {field.fk_target_field?.name || field.target?.name}
                                                        </span>
                                                    )}
                                                </>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {/* Sezione tabelle correlate */}
                    {relatedTables && relatedTables.length > 0 && (
                        <div style={{ marginTop: 20 }}>
                            <h4 style={{ margin: "0 0 10px", fontSize: 14, fontWeight: 600, color: "#374151" }}>
                                Tabelle correlate ({relatedTables.length})
                            </h4>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                                {relatedTables.map((name, i) => (
                                    <span key={`${name}-${i}`} style={{
                                        padding: "4px 10px", background: "#f0fdf4", color: "#166534",
                                        border: "1px solid #bbf7d0", borderRadius: 6, fontSize: 13, fontWeight: 500,
                                    }}>{name}</span>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    )

    // Portale su document.body — fuori da qualsiasi container React
    return createPortal(modal, document.body)
}

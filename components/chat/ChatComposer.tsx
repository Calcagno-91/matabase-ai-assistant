"use client"
import React from "react"
import { MAX_INPUT_LENGTH } from "@/lib/constants"

interface Props {
    value: string
    onChange: (v: string) => void
    onSend: () => void
    disabled: boolean
    loading: boolean
}

export function ChatComposer({ value, onChange, onSend, disabled, loading }: Props) {
    return (
        <div className="composer-wrap">
            <div className={`composer ${loading ? "is-disabled" : ""}`}>
                <textarea
                    className="composer-textarea"
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                    placeholder="Scrivi un messaggio..."
                    onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault()
                            onSend()
                        }
                    }}
                    disabled={disabled}
                    maxLength={MAX_INPUT_LENGTH}
                    rows={1}
                />
                <button
                    className="composer-send"
                    onClick={onSend}
                    disabled={disabled || !value.trim()}
                    aria-label="Invia"
                    title="Invia"
                    type="button"
                >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="22" y1="2" x2="11" y2="13" />
                        <polygon points="22 2 15 22 11 13 2 9 22 2" />
                    </svg>
                </button>
            </div>
        </div>
    )
}
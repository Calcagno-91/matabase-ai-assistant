import React from "react"

interface LoadingMessageProps {
    text: React.ReactNode  // accetta sia string che JSX (es. <>Collection <strong>X</strong></>)
}

export function LoadingMessage({ text }: LoadingMessageProps) {
    return (
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span className="mini-spinner" aria-hidden="true" />
            <span>
                {text}
                <span className="loading-dots" />
            </span>
        </div>
    )
}
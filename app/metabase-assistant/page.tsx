"use client"

import { useEffect, useState } from "react"
import "@/app/metabase-assistant/styles.css"
import AssistantModeSwitcher from "@/components/assistant-mode-switcher"

interface AISettings {
    model: "openai" | "claude" | "ollama"
    openai: { baseUrl: string }
    claude: { baseUrl: string }
    ollama: { baseUrl: string; model: string }
}

export default function MetabaseAssistantPage() {
    const [view, setView] = useState<"login" | "settings" | "chat">("login")
    const [isLoggedIn, setIsLoggedIn] = useState(false)
    const [errorMessage, setErrorMessage] = useState("")
    const [metabaseUrl, setMetabaseUrl] = useState("http://localhost:3000")
    const [apiKey, setApiKey] = useState("")
    const [platformUrl, setPlatformUrl] = useState("")
    const [aiSettings, setAiSettings] = useState<AISettings>({
        model: "openai",
        openai: { baseUrl: "" },
        claude: { baseUrl: "https://api.anthropic.com" },
        ollama: { baseUrl: "https://ollama.com", model: "" },
    })

    useEffect(() => {
        loadAISettings()
        checkLoginStatus()
    }, [])

    const loadAISettings = () => {
        const stored = localStorage.getItem("aiSettings")
        if (stored) {
            try {
                setAiSettings((prev) => ({ ...prev, ...JSON.parse(stored) }))
            } catch { }
        }
    }

    const saveAISettings = () => {
        localStorage.setItem("aiSettings", JSON.stringify(aiSettings))
        window.dispatchEvent(new Event("storage"))
    }

    const checkLoginStatus = async () => {
        try {
            const response = await fetch("/api/auth/session")
            if (response.ok) {
                const data = await response.json()
                if (data.authenticated) {
                    setIsLoggedIn(true)
                    setPlatformUrl(data.metabaseUrl || data.platformUrl || "")
                    setView((current) => current === "login" ? "chat" : current)
                    return
                }
            }
        } catch { }
        setIsLoggedIn(false)
        setView("login")
    }

    const handleMetabaseLogin = async () => {
        if (!metabaseUrl || !apiKey) {
            setErrorMessage("Inserisci URL Metabase e API key.")
            return
        }
        setErrorMessage("")
        saveAISettings()
        try {
            const res = await fetch("/api/auth/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ metabaseUrl, apiKey }),
            })
            if (res.ok) {
                setIsLoggedIn(true)
                setPlatformUrl(metabaseUrl)
                setView("chat")
            } else {
                const err = await res.json()
                setErrorMessage(err.error === "Invalid API key"
                    ? "API key non valida o senza permessi."
                    : "URL Metabase non raggiungibile.")
            }
        } catch {
            setErrorMessage("Impossibile contattare Metabase.")
        }
    }

    const handleLogout = async () => {
        try {
            await fetch("/api/auth/logout", { method: "POST" })
        } catch { }
        setIsLoggedIn(false)
        setView("login")
    }

    const handleMetabaseChange = async () => {
        const res = await fetch("/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ metabaseUrl, apiKey }),
        })
        if (!res.ok) {
            const data = await res.json().catch(() => ({}))
            throw new Error(data.error || "Login Metabase fallito")
        }
        setPlatformUrl(metabaseUrl)
    }

    return (
        <div className="app-container">
            {view === "login" && (
                <div className="container app-shell-card app-shell-card--wide">
                    <div className="login-shell">
                        <div className="login-header login-header--left">
                            <h1>Metabase Assistant</h1>
                            <p>Configura connessione e modello AI in un unico passaggio.</p>
                        </div>

                        <div className="login-grid">
                            <section className="settings-section settings-section--card">
                                <div className="settings-section__eyebrow">Connessione</div>
                                <h2>Metabase</h2>
                                <div className="input-group">
                                    <label htmlFor="metabase-url">URL Metabase</label>
                                    <input
                                        type="text"
                                        id="metabase-url"
                                        placeholder="https://metabase.tuodominio.com"
                                        value={metabaseUrl}
                                        onChange={(e) => setMetabaseUrl(e.target.value)}
                                    />
                                </div>
                                <div className="input-group">
                                    <label htmlFor="metabase-api-key">API Key Metabase</label>
                                    <input
                                        type="password"
                                        id="metabase-api-key"
                                        placeholder="Incolla la tua API key"
                                        value={apiKey}
                                        onChange={(e) => setApiKey(e.target.value)}
                                        onKeyDown={(e) => e.key === "Enter" && handleMetabaseLogin()}
                                    />
                                    <p className="help-text">La trovi in Metabase: Admin settings, Authentication, API keys.</p>
                                </div>
                            </section>

                            <section className="settings-section settings-section--card">
                                <div className="settings-section__eyebrow">Modello</div>
                                <h2>Provider AI</h2>
                                <div className="radio-group ai-model-options ai-model-options--stacked">
                                    <label><input type="radio" name="ai-model-login" value="openai" checked={aiSettings.model === "openai"} onChange={() => setAiSettings((p) => ({ ...p, model: "openai" }))} /> OpenAI</label>
                                    <label><input type="radio" name="ai-model-login" value="claude" checked={aiSettings.model === "claude"} onChange={() => setAiSettings((p) => ({ ...p, model: "claude" }))} /> Claude</label>
                                    <label><input type="radio" name="ai-model-login" value="ollama" checked={aiSettings.model === "ollama"} onChange={() => setAiSettings((p) => ({ ...p, model: "ollama" }))} /> Ollama Cloud</label>
                                </div>
                            </section>
                        </div>

                        {errorMessage && <div className="error-message">{errorMessage}</div>}
                        <div className="login-actions">
                            <button onClick={handleMetabaseLogin}>Connetti a Metabase</button>
                        </div>
                    </div>
                </div>
            )}

            {view === "settings" && (
                <div className="container app-shell-card app-shell-card--wide">
                    <div className="settings-shell">
                        <div className="settings-shell__top">
                            <div className="settings-header settings-header--left">
                                <h1>Impostazioni</h1>
                                <p>Connessione e modello AI per l’assistente</p>
                            </div>
                            <div className="settings-shell__actions">
                                <button className="confirm-button back-button back-button--ghost" onClick={() => setView(isLoggedIn ? "chat" : "login")}>Indietro</button>
                            </div>
                        </div>

                        <div className="settings-grid">
                            <div className="settings-section settings-section--card">
                                <div className="settings-section__eyebrow">Connessione</div>
                                <h2>Metabase</h2>
                                <div className="model-settings model-settings--flat">
                                    <div className="input-group">
                                        <label>URL Metabase</label>
                                        <input
                                            type="text"
                                            placeholder="http://localhost:3000"
                                            value={metabaseUrl}
                                            onChange={(e) => setMetabaseUrl(e.target.value)}
                                        />
                                    </div>
                                    <div className="input-group">
                                        <label>API Key</label>
                                        <input
                                            type="password"
                                            placeholder="Incolla la tua API key"
                                            value={apiKey}
                                            onChange={(e) => setApiKey(e.target.value)}
                                        />
                                    </div>
                                    <p className="help-text">La trovi in Metabase: Admin settings, Authentication, API keys.</p>
                                </div>
                                {errorMessage && <p className="settings-error-inline">{errorMessage}</p>}
                            </div>

                            <div className="settings-section settings-section--card">
                                <div className="settings-section__eyebrow">Modello</div>
                                <h2>Provider AI</h2>
                                <div className="radio-group ai-model-options ai-model-options--stacked">
                                    <label><input type="radio" name="ai-model" value="openai" checked={aiSettings.model === "openai"} onChange={() => setAiSettings((p) => ({ ...p, model: "openai" }))} /> OpenAI</label>
                                    <label><input type="radio" name="ai-model" value="claude" checked={aiSettings.model === "claude"} onChange={() => setAiSettings((p) => ({ ...p, model: "claude" }))} /> Claude</label>
                                    <label><input type="radio" name="ai-model" value="ollama" checked={aiSettings.model === "ollama"} onChange={() => setAiSettings((p) => ({ ...p, model: "ollama" }))} /> Ollama Cloud</label>
                                </div>
                            </div>
                        </div>

                        <div className="buttons-container buttons-container--settings">
                            <button
                                className="confirm-button"
                                onClick={async () => {
                                    saveAISettings()
                                    if (isLoggedIn) {
                                        try {
                                            await handleMetabaseChange()
                                        } catch (err: any) {
                                            setErrorMessage(err?.message || "Login Metabase fallito")
                                            return
                                        }
                                    }
                                    setView(isLoggedIn ? "chat" : "login")
                                }}
                            >
                                Salva impostazioni
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <div style={{ display: view === "chat" ? "block" : "none" }}>
                <AssistantModeSwitcher
                    dashboardProps={{
                        platformUrl,
                        onLogout: handleLogout,
                        onOpenSettings: () => setView("settings"),
                    }}
                    metabaseBaseUrl={platformUrl}
                />
            </div>
        </div>
    )
}

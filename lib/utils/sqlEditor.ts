/**
 * Shows an imperative SQL editor modal.
 * Kept as a utility because it interacts with document.body outside React tree.
 * Could be replaced with a React portal in a future iteration.
 */
export function showSqlEditor(
  sql: string,
  onSave: (editedSql: string) => void
): void {
  if (!sql || sql.trim() === "") {
    alert("Errore: la query SQL non è disponibile. Riprova a generare la query.")
    return
  }

  const existing = document.querySelector(".sql-editor-overlay")
  if (existing) existing.remove()

  const overlay = Object.assign(document.createElement("div"), {
    className: "sql-editor-overlay",
  })
  overlay.style.cssText = `
    position:fixed;top:0;left:0;width:100%;height:100%;
    background:rgba(0,0,0,.5);z-index:10000;
    display:flex;justify-content:center;align-items:center;
  `

  const modal = document.createElement("div")
  modal.style.cssText = `
    background:#fff;border-radius:8px;
    box-shadow:0 4px 20px rgba(0,0,0,.15);
    width:80%;max-width:800px;height:80%;max-height:600px;
    display:flex;flex-direction:column;overflow:hidden;
  `

  // Header
  const header = document.createElement("div")
  header.style.cssText = "padding:16px;border-bottom:1px solid #eee;display:flex;justify-content:space-between;align-items:center;"
  const title = Object.assign(document.createElement("h3"), {
    textContent: "Modifica Query",
  })
  title.style.cssText = "margin:0;font-size:18px;font-weight:600;color:#333;"
  header.appendChild(title)
  modal.appendChild(header)

  // Body
  const body = document.createElement("div")
  body.style.cssText = "padding:16px;overflow-y:auto;flex-grow:1;display:flex;flex-direction:column;"
  const textarea = document.createElement("textarea")
  textarea.value = typeof sql === "object" ? JSON.stringify(sql, null, 2) : sql
  textarea.spellcheck = false
  textarea.style.cssText = `
    width:100%;height:100%;min-height:300px;padding:12px;
    border:1px solid #ddd;border-radius:4px;
    font-family:monospace;font-size:14px;line-height:1.5;
    resize:none;flex-grow:1;
  `
  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
      e.preventDefault()
      const s = textarea.selectionStart
      textarea.value = textarea.value.substring(0, s) + "  " + textarea.value.substring(textarea.selectionEnd)
      textarea.selectionStart = textarea.selectionEnd = s + 2
    }
  })
  body.appendChild(textarea)
  modal.appendChild(body)

  // Footer
  const footer = document.createElement("div")
  footer.style.cssText = "padding:16px;border-top:1px solid #eee;display:flex;justify-content:flex-end;gap:12px;"

  const btnStyle = (bg: string, color: string, border = "none") =>
    `padding:8px 16px;background:${bg};color:${color};border:${border};border-radius:4px;cursor:pointer;`

  const cancelBtn = Object.assign(document.createElement("button"), { textContent: "Annulla" })
  cancelBtn.style.cssText = btnStyle("#f0f0f0", "#333", "1px solid #ddd")
  cancelBtn.addEventListener("click", close)

  const saveBtn = Object.assign(document.createElement("button"), { textContent: "Salva" })
  saveBtn.style.cssText = btnStyle("#2d7ff9", "#fff")
  saveBtn.addEventListener("click", () => {
    onSave(textarea.value)
    close()
  })

  footer.append(cancelBtn, saveBtn)
  modal.appendChild(footer)
  overlay.appendChild(modal)
  document.body.appendChild(overlay)

  setTimeout(() => {
    textarea.focus()
    textarea.setSelectionRange(0, textarea.value.length)
  }, 100)

  function close() {
    if (document.body.contains(overlay)) document.body.removeChild(overlay)
    document.removeEventListener("keydown", keyHandler)
  }

  const keyHandler = (e: KeyboardEvent) => { if (e.key === "Escape") close() }
  document.addEventListener("keydown", keyHandler)
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close() })
}

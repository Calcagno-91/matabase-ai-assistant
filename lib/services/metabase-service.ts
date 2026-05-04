import { validateSqlQuery } from "@/lib/utils/sanitize"

export class MetabaseService {
  baseUrl = ""
  sessionToken = ""
  userId: string | null = null
  cardinalityCache = new Map<string, number>()
  _cachedDatabases: any[] | null = null

  constructor(baseUrl?: string) {
    if (baseUrl) {
      this.baseUrl = baseUrl
    }
  }

  async init() {
    await this.loadCardinalityCache()
    return this
  }

  getBaseUrl() {
    return this.baseUrl
  }

  async request(endpoint: string, options: RequestInit = {}) {
    const url = `/api/metabase${endpoint}`

    const headers: HeadersInit = {
      "Content-Type": "application/json",
      ...options.headers,
    }

    try {
      const response = await fetch(url, {
        ...options,
        headers,
        credentials: "include", // Include cookies in requests
      })

      if (!response.ok) {
        const errorText = await response.text().catch(() => "")

        const err = new Error(`Metabase API error: ${response.status} ${response.statusText}`)
          ; (err as any).status = response.status
          ; (err as any).statusText = response.statusText
          ; (err as any).bodyText = errorText



        throw err

      }


      const data = await response.json()
      return data
    } catch (error) {
      console.error(`Error in request to ${endpoint}:`, error instanceof Error ? error.message : "Unknown error")
      throw error
    }
  }

  formatErrorForLLM(err: any, maxLen = 900): string {
    const raw = err?.bodyText ?? ""
    let parsed: any = null

    if (raw) {
      try {
        parsed = typeof raw === "string" ? JSON.parse(raw) : raw
      } catch {
        parsed = null
      }
    }

    // Provo a prendere il messaggio "vero" (Metabase/Mongo) evitando roba enorme
    const msg =
      parsed?.error ||
      parsed?.errmsg ||
      parsed?.message ||
      parsed?.data?.error ||
      parsed?.data?.errmsg ||
      // fallback: prima riga del message (senza body)
      (typeof err?.message === "string" ? err.message.split("\n")[0] : null) ||
      "Unknown error"

    const code =
      parsed?.codeName ||
      parsed?.code ||
      parsed?.error_type ||
      (err?.status ? `HTTP ${err.status}` : null)

    // Piccolo hint utile (es memory limit mongo)
    const hint =
      typeof msg === "string" && /allowDiskUse/i.test(msg)
        ? "Hint: Mongo aggregation ha superato la RAM; riduci cardinalità prima del $group oppure abilita allowDiskUse."
        : null

    let out = `${code ? `${code}: ` : ""}${String(msg).replace(/\s+/g, " ").trim()}`
    if (hint) out += `\n${hint}`

    if (out.length > maxLen) out = out.slice(0, maxLen) + "…"
    return out
  }


  private throwIfDatasetFailed(res: any, endpoint = "/dataset") {
    // Metabase può rispondere 200 ma con errore nel JSON
    const status = res?.status ?? res?.data?.status
    const errorMsg =
      res?.error ??
      res?.data?.error ??
      res?.message ??
      res?.data?.message ??
      res?.errmsg // spesso per Mongo

    const okIsZero = res?.ok === 0 || res?.data?.ok === 0

    const failed =
      okIsZero ||
      status === "failed" ||
      status === "error" ||
      (typeof errorMsg === "string" && errorMsg.trim().length > 0)

    if (failed) {
      const bodyText = typeof res === "string" ? res : JSON.stringify(res, null, 2)
      const err = new Error(`Metabase dataset error (${endpoint})\n${errorMsg || ""}\n${bodyText}`)
        ; (err as any).status = 200
        ; (err as any).statusText = "OK"
        ; (err as any).bodyText = bodyText
      throw err
    }
  }



  async getCurrentUser() {
    try {
      if (!this.userId) {
        const userInfo = await this.request("/user/current")
        this.userId = userInfo.id
        return userInfo
      } else {
        return await this.request(`/user/${this.userId}`)
      }
    } catch (error) {
      console.error("Error getting current user:", error)
      return null
    }
  }

  async getDatabaseById(databaseId: number) {
    try {
      console.log(`📥 Recupero database ID: ${databaseId}`)
      const db = await this.request(`/database/${databaseId}`)
      return db
    } catch (error) {
      console.error("❌ Errore nel recuperare il database:", error)
      return null
    }
  }

  async getTablesWithFieldsAndForeignKeys(databaseId: number, tableIds: number[] = []) {
    try {
      console.log("Recupero tabelle con fields e foreign keys per database:", databaseId)

      const tables = await this.getTables(databaseId)
      const filteredTables = tableIds.length > 0 ? tables.filter((t: any) => tableIds.includes(t.id)) : tables

      // Parallelizza i fetch dei fields per tabella (era N sequenziale).
      // Per 5-10 tabelle questo riduce la latenza da N*RTT a 1*RTT.
      const fieldResults = await Promise.all(
        filteredTables.map((t: any) =>
          this.getTableFields(t.id).catch((e) => {
            console.warn(`getTableFields fallito per ${t.id}:`, e)
            return []
          }),
        ),
      )
      filteredTables.forEach((t: any, i: number) => {
        t.fields = fieldResults[i]
      })

      const foreignKeys = formatForeignKeysFromFields(filteredTables)

      return {
        tables: filteredTables,
        foreignKeys,
      }
    } catch (error) {
      console.error("Errore in getTablesWithFieldsAndForeignKeys:", error)
      return { tables: [], foreignKeys: [] }
    }
  }

  async getDatabases() {
    try {
      await this.request("/user/current") // This implicitly checks session validity
    } catch (sessionError) {
      throw new Error("Sessione Metabase non valida. Effettua nuovamente il login.")
    }

    const response = await this.request("/database")

    let databases = []
    if (Array.isArray(response)) {
      databases = response
    } else if (response && typeof response === "object") {
      if (Array.isArray(response.data)) {
        databases = response.data
      } else if (response.data === undefined && Object.keys(response).length > 0) {
        databases = [response]
      }
    }

    console.log(
      `Found ${databases.length} databases:`,
      databases.map((db: any) => db.name || db.id),
    )
    return databases
  }

  async getCollections() {
    console.log("Fetching collections from Metabase API...")
    try {
      const response = await this.request("/collection")
      console.log("Collections API response:", response)

      let collections = []
      if (Array.isArray(response)) {
        collections = response
      } else if (response && typeof response === "object") {
        if (Array.isArray(response.data)) {
          collections = response.data
        } else if (response.data === undefined && Object.keys(response).length > 0) {
          collections = [response]
        }
      }

      // Filter out archived collections and add root collection
      collections = collections.filter((c: any) => !c.archived)

      // Add "Our analytics" root collection if not present
      if (!collections.find((c: any) => c.id === null || c.id === "root")) {
        collections.unshift({
          id: null,
          name: "Our analytics",
          slug: "root",
        })
      }

      console.log(
        `Found ${collections.length} collections:`,
        collections.map((c: any) => c.name),
      )
      return collections
    } catch (error) {
      console.error("Error in getCollections:", error)
      throw error
    }
  }

  async getTables(databaseId: number) {
    console.log(`Fetching tables for database ID: ${databaseId}`)
    try {
      const response = await this.request(`/database/${databaseId}/metadata`)
      const tables = response.tables || []
      console.log(`Retrieved ${tables.length} tables for database ${databaseId}`)
      return tables
    } catch (error) {
      console.error(`Error fetching tables for database ${databaseId}:`, error)
      throw error
    }
  }

  async getTableFields(tableId: number) {
    console.log(`Fetching fields for table ID: ${tableId}`)
    try {
      const response = await this.request(`/table/${tableId}/query_metadata`)
      const fields = response.fields || []
      console.log(`Retrieved ${fields.length} fields for table ${tableId}`)
      return fields
    } catch (error) {
      console.error(`Error fetching fields for table ${tableId}:`, error)
      throw error
    }
  }

  async getForeignKeys(databaseId: number) {
    const response = await this.request(`/database/${databaseId}/metadata`)
    const tables = response.tables || []

    const foreignKeys: string[] = []
    const relatedMap: Record<string, Set<string>> = {}

    for (const table of tables) {
      for (const fk of table.foreign_keys || []) {
        const sourceTable = table.name
        const targetTable = fk.target_table?.name

        if (sourceTable && targetTable) {
          foreignKeys.push(`${sourceTable}.${fk.source_column_name} -> ${targetTable}.${fk.target_column_name}`)

          relatedMap[sourceTable] = relatedMap[sourceTable] || new Set()
          relatedMap[sourceTable].add(targetTable)

          relatedMap[targetTable] = relatedMap[targetTable] || new Set()
          relatedMap[targetTable].add(sourceTable)
        }
      }
    }

    return { foreignKeys, relatedTables: relatedMap }
  }

    async createDashboard(
      name: string,
      collectionId: number | null,
      description?: string,
      opts: { forceNew?: boolean } = {},
    ): Promise<any> {
    console.log(`Creating dashboard "${name}" in collection ${collectionId}`)

    console.log("[v0] Collection ID type:", typeof collectionId, "Value:", collectionId)

    if (!opts.forceNew) {
      const allDashboards = await this.request("/dashboard")
      const dashboards = Array.isArray(allDashboards) ? allDashboards : allDashboards.data || []

      // Considera solo dashboard non archiviate per evitare riusi inattesi
      const existingDashboard = dashboards.find(
        (d: any) => d.name === name && !d.archived,
      )
      if (existingDashboard) {
        console.log(
          `Dashboard "${name}" already exists with ID: ${existingDashboard.id} — re-using (passa forceNew per crearne una nuova).`,
        )
          ; (existingDashboard as any).__reused = true
        return existingDashboard
      }
    }

    const payload: any = {
      name,
        description: description || "Generated by Metabase Assistant", collection_position: 1,
    }

    // Only add collection_id if it's explicitly set (including null for root collection)
    if (collectionId !== undefined) {
      payload.collection_id = collectionId
      console.log("[v0] Setting collection_id in payload:", collectionId)
    }

    console.log("[v0] Dashboard creation payload:", JSON.stringify(payload, null, 2))

    const response = await this.request("/dashboard", {
      method: "POST",
      body: JSON.stringify(payload),
    })

    console.log(`Created new dashboard with ID: ${response.id} in collection: ${response.collection_id}`)
    return response
  }

  async createCard(
    card: any,
    databaseId: number,
    collectionId: number | null,
    visualizationSettings: any = {},
    generatedColor: string | string[] = "#9b59b6",
  ) {
    const name = card.name || "Untitled Card"
    const displayType = card.visualizationType || "table"

    // Normalizza palette: accetta string singolo (compat) o array di HEX
    const palette: string[] = Array.isArray(generatedColor)
      ? generatedColor.filter((c: any) => typeof c === "string" && c.trim().length > 0)
      : [generatedColor]
    if (palette.length === 0) palette.push("#9b59b6")
    const pickColor = (i: number) => palette[i % palette.length]

    const dbEngine = await this.getEngineById(databaseId)

    const queryKey = Object.keys(card).find(
      (k) => k.toLowerCase().includes("query") && k.toLowerCase().includes(dbEngine),
    )
    if (!queryKey || !card[queryKey]) {
      throw new Error(`Nessuna query trovata per il motore ${dbEngine}.`)
    }

    let rawQuery = card[queryKey]
    let cleanedQuery = rawQuery
    let collectionName = (card.collection || card.collectionName || "").trim()

    if (dbEngine === "mongo") {
      if (typeof rawQuery === "string") {
        try {
          rawQuery = JSON.parse(rawQuery)
        } catch {
          throw new Error("La query Mongo deve essere JSON valido.")
        }
      }

      if (Array.isArray(rawQuery)) {
        cleanedQuery = rawQuery
      } else if (rawQuery?.query && rawQuery?.collection) {
        cleanedQuery = rawQuery.query
        collectionName = rawQuery.collection
      } else {
        throw new Error("La query Mongo deve essere un array o un oggetto con 'query' e 'collection'.")
      }

      if (!collectionName) {
        throw new Error("Per Mongo è obbligatorio specificare la collection.")
      }
    } else {
      if (typeof rawQuery !== "string") {
        throw new Error("La query SQL deve essere una stringa.")
      }

      cleanedQuery = this.cleanSqlQuery(rawQuery)
      if (!cleanedQuery) {
        throw new Error("La query SQL è vuota dopo la pulizia.")
      }
    }

    const native =
      dbEngine === "mongo"
        ? {
          "template-tags": {},
          collection: collectionName,
          query: JSON.stringify(cleanedQuery, null, 2),
        }
        : {
          "template-tags": {},
          query: cleanedQuery,
        }

    const { id } = await this.request("/card", {
      method: "POST",
      body: JSON.stringify({
        name,
        description: name,
        dataset_query: { database: databaseId, type: "native", native },
        display: displayType,
        collection_id: collectionId,
        visualization_settings: {},
      }),
    })

    await this.request(`/card/${id}/query`, { method: "POST" })

    let updated
    let meta = []
    for (let i = 0; i < 10; i++) {
      updated = await this.request(`/card/${id}`)
      meta = updated.result_metadata || []
      if (meta.length) break
      await new Promise((r) => setTimeout(r, 200))
    }

    const normalize = (s: string) => s?.toLowerCase?.().replace(/[^a-z0-9]/gi, "")
    const fieldExists = (n: string) =>
      !!meta.find((f: any) => normalize(f.name) === normalize(n) || normalize(f.display_name) === normalize(n))
    const resolve = (n: string) => {
      const hit = meta.find(
        (f: any) => normalize(f.name) === normalize(n) || normalize(f.display_name) === normalize(n),
      )
      return hit?.name ?? n
    }
    const toStringArray = (arr: any) =>
      (Array.isArray(arr) ? arr : [])
        .flatMap((x: any) => (typeof x === "string" ? x : x?.field || x?.name || []))
        .filter(Boolean)

    let dimensions = toStringArray(card.dimensions).map(resolve)
    let metrics = toStringArray(card.metrics).map(resolve)

    if (meta.length) metrics = metrics.filter(fieldExists)
    metrics = metrics.filter((m: string) => !new Set(dimensions).has(m))

    if (!dimensions.length || !metrics.length) {
      try {
        const inf = await this.extractXandYfromQuery(cleanedQuery)
        if (inf) {
          if (!dimensions.length) dimensions = (inf.dimensions || []).map(resolve)
          if (!metrics.length) metrics = (inf.metrics || []).map(resolve)
        }
      } catch {
        /* ignore */
      }
    }

    if (!dimensions.length) dimensions = metrics.slice(0, 1)
    if (!metrics.length) metrics = dimensions.slice(0, 1)

    const auto: any = {}
    const hasSeries = ["line", "bar", "area", "row", "combo"].includes(displayType)
    const pieChart = displayType === "pie"

    if (hasSeries) {
      auto["graph.dimensions"] = dimensions
      auto["graph.metrics"] = metrics
      if (displayType === "combo") auto["graph.y_axis.columns"] = metrics
    }
    else if (pieChart) {
      const dim = resolve(dimensions[0])
      const met = resolve(metrics[0])

      // (ok tenerli: Metabase li usa spesso come fallback)
      auto["graph.dimensions"] = dim ? [dim] : []
      auto["graph.metrics"] = met ? [met] : []

      // ✅ chiavi corrette per Pie/Donut in Metabase
      if (dim) auto["pie.dimension"] = dim
      if (met) auto["pie.metric"] = met

      if (metrics.length > 1) {
        console.warn(`[PieChart] Ignorate metriche extra: ${metrics.slice(1).join(", ")}`)
      }
    }



    else if (displayType === "scatter") {
      auto["graph.x_axis.field"] = `name::${resolve(dimensions[0])}`
      auto["graph.y_axis.fields"] = metrics.map((m: string) => `name::${resolve(m)}`)
      if (metrics[1]) auto["graph.bubble.size_field"] = `name::${resolve(metrics[1])}`
    }

    const numT = ["type/Float", "type/BigInteger", "type/Integer"]
    const column_settings: any = {}
    meta
      .filter((f: any) => numT.includes(f.base_type))
      .forEach((f: any) => {
        const k = JSON.stringify(["name", f.name])
        column_settings[k] = { number_separators: ",." }
        if (/percent|%/i.test(f.name)) column_settings[k].display_style = "percentage"
      })

    const seriesCats = pieChart ? dimensions : dimensions.length > 1 ? dimensions.slice(1) : metrics
    if (hasSeries) {
      visualizationSettings["graph.series_colors"] = {}
      seriesCats.forEach((c: string, i: number) => {
        ; (visualizationSettings["graph.series_colors"] as any)[c] = pickColor(i)
      })
    } else if (pieChart) {
      // Pie/Donut accetta sia "graph.colors" (legacy) che "pie.colors" (recente)
      visualizationSettings["graph.colors"] = seriesCats.map((_: string, i: number) => pickColor(i))
      visualizationSettings["pie.colors"] = seriesCats.map((_: string, i: number) => pickColor(i))
    }

    // se non sono già definiti da auto, pulisco eventuali chiavi sbagliate
    delete visualizationSettings["graph.pie.metric"]
    delete visualizationSettings["graph.pie.dimension"]

    const payload = {
      ...updated,
      visualization_settings: {
        ...auto,
        ...visualizationSettings,
        column_settings,
        number_separators: ",.",
        "graph.show_values": true,
        "graph.x_axis.labels_enabled": false,
        "graph.y_axis.labels_enabled": false,
        "graph.y_axis.axis_enabled": false,
      },
    }
    // IMPORTANT: non inviare result_metadata nel PUT
    delete (payload as any).result_metadata
    await this.request(`/card/${id}`, { method: "PUT", body: JSON.stringify(payload) })
    return this.request(`/card/${id}`)
  }

  async getEngineById(databaseId: number) {
    if (!this._cachedDatabases) {
      this._cachedDatabases = await this.getDatabases()
    }

    const db = (this._cachedDatabases || []).find((d: any) => d.id === databaseId)
    return db?.engine ?? null
  }

  async addCardToDashboard(
    dashboardId: number,
    cardId: number,
    visualizationSettings: any = {},
    priority: "main" | "support" | "secondary" | null = null,
  ) {
    console.log("[v0] Adding card to dashboard:", { dashboardId, cardId, priority })

    const SIZES = {
      main: { x: 15, y: 10 },
      support: { x: 9, y: 5 },
      secondary: { x: 12, y: 8 },
    }

    const SLOT = {
      main: { row: 0, col: 0 },
      supportBase: { row: 0, col: 16 },
      secBase: { row: 10, col: 0 },
    }

    const GRID = 24
    const HEADER_ROWS = 2

    const dash = await this.request(`/dashboard/${dashboardId}`)
    const layout = dash.dashcards ?? dash.cards ?? []

    console.log("[v0] Current dashboard layout:", layout.length, "cards")

    if (layout.some((c: any) => c.card_id === cardId)) {
      console.log("[v0] Card already in dashboard, skipping")
      return
    }

    if (!priority) {
      const hasMain = layout.some((c: any) => c.size_x === 15)
      const suppCnt = layout.filter((c: any) => c.size_x === 9).length
      const secCnt = layout.filter((c: any) => c.size_x === 12).length

      if (!hasMain) priority = "main"
      else if (suppCnt < 2) priority = "support"
      else if (secCnt < 2) priority = "secondary"
      else priority = "support"

      console.log("[v0] Auto-detected priority:", priority, { hasMain, suppCnt, secCnt })
    }

    const { x: size_x, y: size_y } = SIZES[priority]
    console.log("[v0] Card size:", { size_x, size_y, priority })

    const occ = new Set<string>()
    const mark = (r0: number, c0: number, w: number, h: number) => {
      for (let r = r0; r < r0 + h; r++) {
        for (let c = c0; c < c0 + w; c++) {
          occ.add(`${r},${c}`)
        }
      }
    }
    layout.forEach((c: any) => mark(c.row ?? 0, c.col ?? 0, c.size_x, c.size_y))

    console.log("[v0] Occupancy grid built with", occ.size, "occupied cells")

    let row: number, col: number

    if (priority === "main") {
      ; ({ row, col } = SLOT.main)
      row += HEADER_ROWS // Apply HEADER_ROWS offset for main card
      console.log("[v0] Main card position:", { row, col })
    } else if (priority === "support") {
      row = SLOT.supportBase.row + HEADER_ROWS
      col = SLOT.supportBase.col

      console.log("[v0] Finding position for support card starting at:", { row, col })

      // Find first free row at column 16 where ALL cells are free
      while (true) {
        let allFree = true

        // Check if all cells in this position are free
        for (let r = row; r < row + size_y; r++) {
          for (let c = col; c < col + size_x; c++) {
            if (occ.has(`${r},${c}`)) {
              allFree = false
              break
            }
          }
          if (!allFree) break
        }

        if (allFree) {
          console.log("[v0] Found free position for support card at:", { row, col })
          break
        }

        row += 1 // Increment by 1 to find tighter fit

        // Safety check to prevent infinite loop
        if (row > 50) {
          console.error("[v0] Could not find free position for support card, using fallback")
          row = SLOT.supportBase.row + HEADER_ROWS + layout.filter((c: any) => c.size_x === 9).length * size_y
          break
        }
      }

      console.log("[v0] Support card final position:", { row, col })
    } else {
      // Secondary cards alternate left/right starting from row 10
      row = SLOT.secBase.row + HEADER_ROWS // Apply HEADER_ROWS offset for secondary cards
      while (true) {
        col = SLOT.secBase.col
        const freeLeft = [...Array(size_y)].every(
          (_, i) => ![...Array(size_x)].some((__, j) => occ.has(`${row + i},${col + j}`)),
        )
        if (freeLeft) break

        col = SLOT.secBase.col + SIZES.secondary.x
        const freeRight = [...Array(size_y)].every(
          (_, i) => ![...Array(size_x)].some((__, j) => occ.has(`${row + i},${col + j}`)),
        )
        if (freeRight) break

        row += size_y
      }
      console.log("[v0] Secondary card position:", { row, col })
    }

    mark(row, col, size_x, size_y)

    console.log("[v0] Final card position:", { row, col, size_x, size_y })

    const cardInfo = await this.request(`/card/${cardId}`)
    const cardFilters = (cardInfo.parameter_mappings ?? []).filter(
      (p: any) => p.type === "category" || p.type === "date" || p.type === "number" || p.type === "text",
    )

    const newCard = {
      id: -1,
      card_id: cardId,
      row,
      col,
      size_x,
      size_y,
      series: [],
      parameter_mappings: cardFilters.map((p: any) => ({
        parameter_name: p.parameter_name,
        card_id: cardId,
        target: p.target,
        type: p.type,
      })),
      visualization_settings: visualizationSettings,
    }

    const newLayout = [...layout, newCard]

    const existing = dash.parameters ?? []
    const slugs = new Set(existing.map((p: any) => p.slug))
    const newParams = cardFilters
      .filter((p: any) => !slugs.has(p.parameter_name))
      .map((p: any) => ({
        name: p.parameter_name,
        slug: p.parameter_name,
        type: p.type || "category",
        default: null,
        target: p.target,
      }))

    const params = [...existing, ...newParams]

    console.log("[v0] Updating dashboard with new layout")

    return this.request(`/dashboard/${dashboardId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dashcards: newLayout, parameters: params }),
    })
  }

  async extractXandYfromQuery(query: any) {
    try {
      if (typeof query === "object" && !Array.isArray(query)) {
        const engineKey = Object.keys(query).find((k) => k.toLowerCase().startsWith("query "))
        if (engineKey) query = query[engineKey]
        else return null
      }

      if (Array.isArray(query)) {
        const bucketStage = query.find((stage: any) => stage.$bucket)
        const groupStages = query.filter((stage: any) => stage.$group)
        const groupStage = groupStages[groupStages.length - 1]
        const projectStage = query.find((stage: any) => stage.$project)

        const getProjectAliases = () => {
          const aliasMap: any = {}
          if (projectStage?.$project) {
            for (const [alias, expr] of Object.entries(projectStage.$project)) {
              if (expr === 0 || expr === 1) continue
              if (typeof expr === "string" && expr.startsWith("$")) {
                aliasMap[expr.replace(/^\$/, "")] = alias
              } else {
                aliasMap[alias] = alias
              }
            }
          }
          return aliasMap
        }

        const aliasMap = getProjectAliases()

        if (bucketStage) {
          const bucket = bucketStage.$bucket
          const groupByField = bucket.groupBy?.replace(/^\$/, "") || "_id"
          const dimension =
            Object.entries(projectStage?.$project || {}).find(([, val]) => val === "$_id")?.[0] ||
            aliasMap[groupByField] ||
            groupByField
          const metrics = Object.keys(bucket.output || {}).map((key) => {
            return (
              Object.entries(projectStage?.$project || {}).find(
                ([k, v]) => v === 1 && k.toLowerCase().includes(key.toLowerCase()),
              )?.[0] || key
            )
          })
          return { x: dimension, y: metrics, dimensions: [dimension], metrics }
        }

        if (groupStage) {
          const group = groupStage.$group
          const rawDims = group._id && typeof group._id === "object" ? Object.keys(group._id) : ["_id"]
          const rawMets = Object.keys(group).filter((k) => k !== "_id")
          const dimensions = rawDims.map((d) => {
            if (d === "_id") return aliasMap["_id"] || d
            return aliasMap[d] || d
          })
          const metrics = rawMets.map((m) => aliasMap[m] || m)
          const x = dimensions[0]
          return { x, y: metrics, dimensions, metrics }
        }

        return null
      }

      if (typeof query === "string") {
        const cleanQuery = query.replace(/--.*$/gm, "").replace(/\s+/g, " ")
        const selectMatch = cleanQuery.match(/select\s+([\s\S]+?)\s+from/i)
        const groupByMatch = cleanQuery.match(/group by\s+([\s\S]+?)(\s+order by|\s+limit|$)/i)
        if (!selectMatch) return null

        const selectClause = selectMatch[1]
        const groupByClause = groupByMatch?.[1] || ""

        const groupByFields = groupByClause.split(/,(?![^()]*\))/).map((s) => s.trim().replace(/"/g, "").toLowerCase())

        const fields = selectClause.split(/,(?![^()]*\))/).map((f) => {
          const parts = f.trim().split(/\s+as\s+/i)
          const raw = parts[0].trim().replace(/"/g, "").toLowerCase()
          const alias = (parts[1] || raw).trim().replace(/"/g, "")
          const isMetric = /(count|sum|avg|min|max|strftime|date)\s*\(/i.test(raw)
          const rawLower = raw.toLowerCase().replace(/"/g, "")
          const aliasLower = alias.toLowerCase()
          const isGroup = groupByFields.some(
            (g) => g.toLowerCase() === alias.toLowerCase() || g.toLowerCase() === raw.toLowerCase(),
          )

          return { alias, raw, isMetric, isGroup }
        })

        const dimensions = fields.filter((f) => !f.isMetric && f.isGroup).map((f) => f.alias)
        const metrics = fields.filter((f) => f.isMetric).map((f) => f.alias)

        const x = dimensions.length > 0 ? dimensions : [fields.find((f) => !f.isMetric)?.alias || fields[0]?.alias]
        return { x: x[0], y: metrics, dimensions, metrics }
      }

      return null
    } catch (err) {
      console.error("Errore in extractXandYfromQuery:", err)
      return null
    }
  }

  async runSqlQuery(query: any, databaseId: number, collectionName = "") {
    try {
      const dbEngine = await this.getEngineById(databaseId)
      console.log(`🔍 Esecuzione query su DB ${databaseId} (${dbEngine})`)

      if (typeof query === "string") {
        const cleanedQuery = this.cleanSqlQuery(query)

        if (!validateSqlQuery(cleanedQuery)) {
          throw new Error("Query SQL contiene pattern potenzialmente pericolosi")
        }

        console.log("📄 SQL query:", cleanedQuery)

        const sqlPayload = {
          database: databaseId,
          type: "native",
          native: {
            query: cleanedQuery,
            "template-tags": {},
          },
        }

        const response = await this.request("/dataset", {
          method: "POST",
          body: JSON.stringify(sqlPayload),
        })

        this.throwIfDatasetFailed(response, "/dataset") // ✅ AGGIUNGI
        return response

      }

      if (Array.isArray(query)) {
        if (!collectionName) {
          throw new Error("Per query Mongo è obbligatorio specificare il nome della collection.")
        }

        const mongoPayload = {
          database: databaseId,
          type: "native",
          native: {
            query,
            collection: collectionName,
            "template-tags": {},
          },
        }

        const response = await this.request("/dataset", {
          method: "POST",
          body: JSON.stringify(mongoPayload),
        })

        this.throwIfDatasetFailed(response, "/dataset") // ✅ AGGIUNGI
        return response

      }

      throw new Error("Tipo di query non supportato: deve essere stringa SQL o array Mongo.")
    } catch (error) {
      throw error
    }
  }

  async moveDashboardToCollection(dashboardId: number, collectionId: number) {
    try {
      console.log(`Moving dashboard ID: ${dashboardId} to collection ID: ${collectionId}`)

      const response = await this.request(`/dashboard/${dashboardId}`, {
        method: "PUT",
        body: JSON.stringify({
          collection_id: collectionId
        }),
      })

      console.log("Dashboard moved successfully:", response)
      return response
    } catch (error) {
      console.error("Error moving dashboard to collection:", error)
      throw error
    }
  }

  async estimateCardinality(databaseId: number, tableName: string, columnName: string) {
    const cacheKey = `${databaseId}.${tableName}.${columnName}`
    if (this.cardinalityCache.has(cacheKey)) {
      console.log(`🔁 Cardinalità cache hit per ${cacheKey}:`, this.cardinalityCache.get(cacheKey))
      return this.cardinalityCache.get(cacheKey)
    }

    const dbEngine = await this.getEngineById(databaseId)
    let query = null

    if (dbEngine === "mongo") {
      query = [{ $group: { _id: `$${columnName}` } }, { $group: { _id: null, cardinality: { $sum: 1 } } }]
    } else {
      query = `SELECT COUNT(DISTINCT "${columnName}") AS cardinality FROM "${tableName}"`
    }

    try {
      const result = await this.runSqlQuery(query, databaseId, tableName)

      let cardinality = null
      if (dbEngine === "mongo") {
        const firstRow = result.data?.rows?.[0]
        const cols = result.data?.cols || []
        const index = cols.findIndex((col: any) => col.name === "cardinality")
        cardinality = firstRow?.[index] ?? null
      } else {
        cardinality = result.data?.rows?.[0]?.[0] ?? null
      }

      if (cardinality !== null) {
        this.cardinalityCache.set(cacheKey, cardinality)

        if (typeof localStorage !== "undefined") {
          const cached = JSON.parse(localStorage.getItem("cardinalityCache") || "{}")
          cached[cacheKey] = cardinality
          localStorage.setItem("cardinalityCache", JSON.stringify(cached))
        }
      }

      return cardinality
    } catch (err) {
      console.warn(`❌ Impossibile stimare la cardinalità per ${cacheKey}:`, err)
      return null
    }
  }

  async loadCardinalityCache() {
    if (typeof localStorage !== "undefined") {
      const cached = localStorage.getItem("cardinalityCache")
      if (cached) {
        this.cardinalityCache = new Map(Object.entries(JSON.parse(cached)))
        console.log("Cache cardinalità caricata:", this.cardinalityCache)
      }
    }
  }

  cleanSqlQuery(sqlQuery: string): string {
    if (!sqlQuery || typeof sqlQuery !== "string") {
      console.error("cleanSqlQuery: input non valido", sqlQuery)
      return ""
    }

    console.log("Metabase - SQL originale prima della pulizia:", sqlQuery)

    let cleanedSql = sqlQuery.replace(/^```sql\s*/i, "")
    cleanedSql = cleanedSql.replace(/\s*```\s*$/, "")
    cleanedSql = cleanedSql.replace(/^sql\s*\n/i, "")
    cleanedSql = cleanedSql.trim()

    console.log("Metabase - SQL pulito dopo la pulizia:", cleanedSql)

    return cleanedSql
  }

  async addTextCardToDashboard(dashboardId: number, text: string, isTitle = false) {
    try {
      console.log(`[v0] Adding ${isTitle ? "title" : "text"} card to dashboard ${dashboardId}: "${text}"`)

      const dash = await this.request(`/dashboard/${dashboardId}`, { method: "GET" })

      const hasTabs = (dash.tabs ?? []).length > 0
      const targetTab = hasTabs ? dash.tabs[0] : null
      const current = hasTabs ? (targetTab.dashcards ?? []) : (dash.dashcards ?? [])

      const GRID = 24
      const occup: number[] = []
      current.forEach((c: any) => {
        for (let r = c.row; r < c.row + c.size_y; r++) {
          occup[r] = (occup[r] ?? 0) + c.size_x
        }
      })

      let newRow = isTitle ? 0 : 0
      let newCol = 0

      if (isTitle && (occup[0] ?? 0) > 0) {
        const updatedCurrent = current.map((c: any) => ({
          ...c,
          row: c.row + 3,
        }))
        current.length = 0
        updatedCurrent.forEach((c: any) => current.push(c))
      } else if (!isTitle) {
        while ((occup[newRow] ?? 0) + 12 > GRID) newRow++
        newCol = occup[newRow] ?? 0
      }

      const newTextCard = {
        id: -1,
        card_id: null,
        row: newRow,
        col: newCol,
        size_x: isTitle ? 24 : 24,
        size_y: isTitle ? 1 : 1,
        series: [],
        parameter_mappings: [],
        visualization_settings: {
          virtual_card: {
            name: null,
            display: "text",
            visualization_settings: {},
            dataset_query: {},
            archived: false,
          },
          text: isTitle ? `# ${text}` : `*${text}*`,
          "dashcard.background": false,
        },
        dashboard_tab_id: hasTabs ? targetTab.id : null,
      }

      const body = hasTabs
        ? {
          tabs: dash.tabs.map((t: any) =>
            t.id === targetTab.id
              ? { id: t.id, title: t.title, dashcards: [...current, newTextCard] }
              : { id: t.id, title: t.title, dashcards: t.dashcards },
          ),
        }
        : { dashcards: [...current, newTextCard] }

      return await this.request(`/dashboard/${dashboardId}`, {
        method: "PUT",
        body: JSON.stringify(body),
      })
    } catch (error) {
      console.error("[v0] Error adding text card to dashboard:", error)
      throw error
    }
  }
}

export function formatForeignKeysFromFields(tables: any[]) {
  const tableIdToName: any = {}
  for (const table of tables) {
    tableIdToName[table.id] = table.name
  }

  const fks = []
  for (const table of tables) {
    if (!table.fields) continue
    for (const field of table.fields) {
      if (field.semantic_type === "type/FK" && field.target && field.target.table_id) {
        const fromTable = table.name
        const fromField = field.name
        const toTableId = field.target.table_id
        const toTable = tableIdToName[toTableId] || "unknown"
        const toField = field.target.name || "id"

        if (fromTable && fromField && toTable && toField) {
          fks.push(`"${fromTable}"."${fromField}" → "${toTable}"."${toField}"`)
        }
      }
    }
  }
  return fks
}

export async function fillMissingDbIds(svc: MetabaseService, tables: any[]) {
  const jobs = tables.map(async (t) => {
    if (!t.db_id && !t.database_id && t.id) {
      try {
        const full = await svc.request(`/table/${t.id}`)
        t.db_id = full.db_id ?? full.database_id ?? null
        t.database_id = full.database_id ?? full.db_id ?? null
      } catch (e) {
        console.warn(`⚠️  Impossibile recuperare db_id per la tabella ${t.name}`, e)
      }
    }
  })

  await Promise.all(jobs)
}

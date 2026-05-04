/**
 * Prompt per la generazione di una query SQL/Mongo in Metabase.
 */

export interface SqlPromptParams {
    dbEngine: string
    tableDescriptions: string[]
    foreignKeys: string[]
    question: string
}

export function buildSqlPrompt({
    dbEngine,
    tableDescriptions,
    foreignKeys,
    question,
}: SqlPromptParams): string {
    const isMongo = dbEngine === "mongo"

    const queryInstruction = isMongo
        ? `Fornisci solo la query Mongo come oggetto JSON:
{
  "collection": "nome_collection",
  "query": [ ... ]
}
Senza commenti o testo aggiuntivo.`
        : `Fornisci solo la query ${dbEngine}, senza commenti o testo aggiuntivo.`

    const fkSection = foreignKeys.length > 0
        ? `Queste sono le foreign key tra le tabelle:\n${foreignKeys.join("\n")}`
        : ""

    const mongoNote = isMongo
        ? "   - Per Mongo: usa pipeline di aggregazione, termina con $project per rimuovere _id, non usare alias."
        : ""

    return `Sei un assistente ${dbEngine} esperto.
Tipo di database: ${dbEngine}.

Hai accesso alle seguenti tabelle:
${tableDescriptions.join(". ")}.
${fkSection}

Domanda: "${question}"

1. Scrivi una query ${isMongo ? "Mongo" : "SQL"} completa e ottimizzata
   - Usa keyword corrette per ${dbEngine}
   - Usa funzioni data corrette per ${dbEngine}: H2 => FORMATDATETIME(campo_data, 'yyyy-MM'), PostgreSQL => DATE_TRUNC, MySQL => DATE_FORMAT
   - Evita alias riservati come month/year/date/count/order/group/user; usa period_label/year_label/record_count
   - Se servono piu tabelle, effettua join dove possibile
   - IMPORTANTE: Se una tabella ha uno schema, usa sempre il formato "schema.tabella" in FROM e JOIN.
${mongoNote}

2. Se il database non supporta funzioni complesse, usa subquery
3. Applica alias alle colonne con virgolette doppie (es: AS "total_revenue").
4. Applica ordinamenti o filtri se utili.
5. Per le date, raggruppa in intervalli coerenti (mese, trimestre, anno) con funzioni compatibili con ${dbEngine}.

${queryInstruction}`
}

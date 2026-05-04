# Metabase Assistant

Metabase Assistant is a Next.js web app that connects Metabase with AI models to explore data, create cards, and generate dashboards through a guided workflow.

The project is designed as an extensible foundation for future AI workflows in business intelligence: from conversational analysis to the operational creation of Metabase content.

The app uses:

- Metabase REST API to read metadata and create content.
- Metabase MCP integration when available.
- A backend agent that coordinates data context, AI models, MCP tools, and local tools.
- AI providers such as OpenAI, Claude, and Ollama.

The app has two main modes:

- Conversational chat for analysis, data questions, and operational changes to cards and dashboards.
- Dashboard template generation based on a selected database, collection, tables, and goal.

## Features

### Metabase Connection

- Login with Metabase URL and API key.
- API key validation through `/api/user/current`.
- Credentials stored in `httpOnly` cookies.
- Server-side authentication with API key or Metabase session.
- Internal Metabase proxy through `/api/metabase/*`.
- Metabase URL allowlist through `METABASE_ALLOWED_ORIGINS`, `METABASE_URL`, or `NEXT_PUBLIC_METABASE_URL`.

### Data Context Selection

- Load available databases.
- Load Metabase collections/folders.
- Load tables and fields.
- Table info modal with field types, primary keys, foreign keys, and relationships.
- Foreign key based related-table detection.
- Shared context between chat and dashboard generation.

### AI Chat For Metabase

- Operational chat with selected database and table context.
- Automatic data-context injection on the backend.
- Agent-driven SQL or Mongo pipeline generation.
- Create cards from conversation.
- Create dashboards from conversation.
- Update the active dashboard.
- Update visualization type.
- Remove or replace cards through local tools.
- Direct links to generated Metabase cards and dashboards.

### Dashboard Template

- Dedicated modal to define a general dashboard goal.
- Configurable cards by priority:
  - Main
  - Support
  - Secondary
- Optional visualization type per card.
- Optional sub-goal per card.
- Dynamic add/remove controls for template cards.
- Maximum template size of 12 cards.
- If no card is selected, automatic generation defaults to 5 cards:
  - 1 main card
  - 2 support cards
  - 2 secondary cards
- If one or more cards are selected, the model must respect the exact number, priority, and visualization choices.

### Automatic Card Generation

- Specialized prompt for Metabase.
- Specialized prompt for MongoDB when the database engine is Mongo.
- Rules to avoid invented columns.
- Rules for safe SQL aliases.
- Rules for date functions across different SQL engines.
- Visualization guidelines for Metabase:
  - table
  - line
  - bar
  - pie
  - scalar
  - smartscalar
  - area
  - scatter
  - map
  - funnel
  - waterfall
  - combo
  - row
- Validation for selected Mongo collections.
- Controlled fallback when the model returns an invalid Mongo collection.
- Card sorting by priority before dashboard creation.

### Dashboard Creation

- Create dashboards in a selected Metabase collection.
- Reuse a non-archived dashboard with the same name when available.
- Automatically add generated cards to the dashboard.
- Different layout strategy for main, support, and secondary cards.
- Optional text cards for dashboard title and subtitle.
- Final success message with dashboard summary, link, and generated cards.

### Supported AI Providers

- OpenAI.
- Claude/Anthropic.
- Ollama Cloud or configurable Ollama host.
- Provider selection from the UI.
- AI settings stored in the browser.
- Server-side provider endpoints:
  - `/api/openai`
  - `/api/claude`
  - `/api/ollama`

## Metabase MCP And Agent Workflow

- MCP client for Metabase 60+.
- OAuth bearer token support when available.
- `metabase.SESSION` cookie fallback.
- Handling for unauthenticated or unavailable MCP.
- REST fallback when MCP is not available.
- Backend agent that builds data context and exposes local tools to create or modify Metabase content.

### How MCP Is Used

MCP is used as an agentic channel to connect the AI model with tools exposed by Metabase.

The flow is:

1. The user selects databases, collections, and tables in the UI.
2. The backend builds a data context with schema, fields, and relationships.
3. The agent tries to open an MCP client against the Metabase MCP server.
4. If an OAuth MCP token (`mb_mcp_token`) is available, it is used as a bearer token.
5. If OAuth is not available but `metabase.SESSION` exists, the session cookie is used.
6. If MCP responds correctly, the agent can call MCP tools inside the conversational loop.
7. If MCP is unavailable or unauthenticated, the workflow continues with local tools and the Metabase REST API.

This makes the integration practical:

- MCP is the preferred channel when available.
- REST remains the operational fallback for creating cards, dashboards, and reading metadata.
- The user can still generate dashboards even when the current Metabase environment does not expose MCP or does not have an MCP token configured.

MCP is not only mentioned as a dependency: it enters the agent loop as a tool-calling layer toward Metabase. The project uses MCP when possible while keeping a safe REST fallback.

### MCP Tool Calling

The agent exposes these MCP tools to the model:

| Agent tool | Real Metabase MCP tool | Purpose |
| --- | --- | --- |
| `mcp_search` | `search` | Search tables or metrics in the Metabase semantic layer when the selected context is not enough. |
| `mcp_get_table` | `get_table` | Retrieve table details: fields, types, relationships, and associated metrics. |
| `mcp_get_table_field_values` | `get_table_field_values` | Read sample values for a field before building filters. |
| `mcp_get_metric` | `get_metric` | Retrieve an existing Metabase metric and prefer it over ad-hoc logic when available. |
| `mcp_get_metric_field_values` | `get_metric_field_values` | Read sample values for a metric field. |
| `mcp_construct_query` | `construct_query` | Construct an Agent API query without executing it. |
| `mcp_execute_query` | `execute_query` | Execute a previously constructed query. |
| `mcp_query` | `query` | Construct and execute an Agent API query in one step. |

These MCP tools are used for the read-only and semantic-layer part of the workflow: search, schema inspection, metrics, field values, and analytical queries.

For write operations, the project uses local tools backed by the Metabase REST API:

| Local tool | Purpose |
| --- | --- |
| `local_save_card` | Creates a standalone Metabase card without adding it to a dashboard. |
| `local_save_dashboard` | Creates a dashboard from card IDs that already exist. |
| `local_create_dashboard_from_cards` | Creates a full dashboard end-to-end: saves the provided cards and adds them to the dashboard. |
| `local_create_card_and_add_to_dashboard` | Creates a new card and adds it to the active or specified dashboard in one step. |
| `local_add_card_to_dashboard` | Adds an existing card to a dashboard layout. |
| `local_remove_card_from_dashboard` | Removes a card from a dashboard layout without archiving the card itself. |
| `local_replace_dashboard_card` | Replaces a dashboard card with a newly generated card while preserving the dashboard workflow. |
| `local_update_card` | Updates an existing card in place while preserving its card ID. |
| `local_set_visualization` | Changes visualization type, dimensions, metrics, or colors without changing the query. |
| `local_archive_card` | Archives a Metabase card. |
| `local_archive_dashboard` | Archives a Metabase dashboard while leaving underlying cards untouched. |
| `local_update_dashcard_layout` | Updates the position or size of a card inside a dashboard grid. |
| `local_add_text_card_to_dashboard` | Adds a text card to a dashboard, useful for titles, subtitles, and notes. |

The pattern is:

- MCP for reading and querying the semantic layer.
- REST/local tools for creating or modifying Metabase content.
- REST fallback when MCP is unavailable, so the application remains usable.

## Security

- `httpOnly` authentication cookies.
- `secure` cookies in production.
- `SameSite=Lax`.
- Logout clears Metabase credentials and MCP tokens.
- CSRF protection for state-changing requests.
- CORS with allowlist and restricted preflight.
- Security headers:
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - Restrictive `Permissions-Policy`
- Metabase URL normalization.
- Metabase URL allowlist required in production to reduce SSRF risk.
- Metabase proxy uses one deterministic credential choice.

## UX And Stability

- Table info modal uses unique React keys even when Metabase returns duplicate field names.
- Loading states during analysis, card generation, and dashboard creation.
- Shared state between chat and dashboard template generation.
- Root collection support.
- Error messages for expired sessions, invalid API keys, and failed card creation.
- Fallback handling for Metabase and Mongo-specific errors.

## Tech Stack

- Next.js 15
- React 19
- TypeScript
- Tailwind CSS
- Radix UI
- Lucide React
- Metabase REST API
- Model Context Protocol SDK
- OpenAI / Anthropic / Ollama

## Project Structure

```text
app/
  api/
    agent/              Conversational agent and tool loop
    auth/               Login, session, and logout
    metabase/           Metabase REST proxy
    openai/             OpenAI endpoint
    claude/             Claude endpoint
    ollama/             Ollama endpoint
  metabase-assistant/   Main app page

components/
  assistant-mode-switcher.tsx
  conversational-chat.tsx
  chat/
    hooks/              State, dashboard flow, dashboard creation, LLM
    ui/                 Selection components, modals, messages, template editor

lib/
  prompts/              Dashboard/card generation prompts
  services/             Metabase, agent tools, MCP, AI providers
  types/                Shared TypeScript types
  utils/                Auth, sanitize, SQL editor
```

## Environment Variables

Create or update `.env.local`:

```env
METABASE_URL=http://localhost:3000
NEXT_PUBLIC_METABASE_URL=http://localhost:3000
METABASE_ALLOWED_ORIGINS=http://localhost:3000

OPENAI_API_KEY=
OPENAI_MODEL=
OPENAI_BASE_URL=

ANTHROPIC_API_KEY=
CLAUDE_MODEL=
CLAUDE_BASE_URL=

OLLAMA_API_KEY=
OLLAMA_BASE_URL=
OLLAMA_MODEL=
```

Notes:

- In development, `METABASE_URL` is enough.
- In production, always configure `METABASE_ALLOWED_ORIGINS`.
- The Metabase API key is entered through the UI and stored in an `httpOnly` cookie.

## Commands

```bash
npm install
npm run dev
npm run build
npm run start
```

## Usage Flow

1. Start the app.
2. Enter the Metabase URL and API key.
3. Select the AI provider.
4. Choose database, collection, and tables.
5. Use the chat for conversational analysis or switch to Dashboard Template.
6. In Dashboard Template:
   - enter the dashboard goal;
   - select/configure cards, or leave everything unselected to generate the 5-card default;
   - save and generate.
7. Open the generated dashboard directly in Metabase from the final success message.

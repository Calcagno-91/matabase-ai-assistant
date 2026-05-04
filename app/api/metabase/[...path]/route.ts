import { type NextRequest, NextResponse } from "next/server"
import { getMetabaseAuthContext, metabaseAuthHeaders } from "@/lib/utils/metabase-auth"

type RouteContext = { params: Promise<{ path: string[] }> }

export async function GET(request: NextRequest, { params }: RouteContext) {
    const { path } = await params
    return handleMetabaseRequest(request, path, "GET")
}

export async function POST(request: NextRequest, { params }: RouteContext) {
    const { path } = await params
    return handleMetabaseRequest(request, path, "POST")
}

export async function PUT(request: NextRequest, { params }: RouteContext) {
    const { path } = await params
    return handleMetabaseRequest(request, path, "PUT")
}

export async function DELETE(request: NextRequest, { params }: RouteContext) {
    const { path } = await params
    return handleMetabaseRequest(request, path, "DELETE")
}

function buildMetabaseApiUrl(baseUrl: string, path: string[], request: NextRequest) {
    const safePath = path.map((segment) => encodeURIComponent(segment)).join("/")
    const url = new URL(`/api/${safePath}`, `${baseUrl}/`)
    request.nextUrl.searchParams.forEach((value, key) => {
        url.searchParams.append(key, value)
    })
    return url.toString()
}

async function readJsonBody(request: NextRequest, method: string) {
    if (method === "GET" || method === "DELETE") return undefined
    const text = await request.text().catch(() => "")
    if (!text.trim()) return undefined
    try {
        return JSON.stringify(JSON.parse(text))
    } catch {
        throw new Error("Invalid JSON body")
    }
}

async function handleMetabaseRequest(request: NextRequest, path: string[], method: string) {
    try {
        const auth = await getMetabaseAuthContext()
        if (!auth) {
            return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
        }

        const url = buildMetabaseApiUrl(auth.metabaseUrl, path, request)
        let body: string | undefined
        try {
            body = await readJsonBody(request, method)
        } catch {
            return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 })
        }

        const response = await fetch(url, {
            method,
            headers: {
                "Content-Type": "application/json",
                ...metabaseAuthHeaders(auth),
            },
            body,
            cache: "no-store",
        })

        const contentType = response.headers.get("content-type") || ""
        const isJson = contentType.includes("application/json")
        const data = isJson ? await response.json().catch(() => null) : await response.text().catch(() => "")

        if (!response.ok) {
            console.error(`[Metabase Proxy] ${method} /api/${path.join("/")} failed: ${response.status}`)
            return NextResponse.json(
                typeof data === "string" ? { error: data || response.statusText } : data,
                { status: response.status },
            )
        }

        return isJson ? NextResponse.json(data) : new NextResponse(String(data), { status: response.status })
    } catch (error) {
        console.error("[Metabase Proxy] Error:", error instanceof Error ? error.message : "Unknown error")
        return NextResponse.json({ error: "Internal server error" }, { status: 500 })
    }
}

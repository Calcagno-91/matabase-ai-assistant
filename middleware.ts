import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"

function normalizeOrigin(value?: string | null) {
  if (!value) return null
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}

function getAllowedOrigins(request: NextRequest) {
  const host = request.headers.get("host")
  const configured = [
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.APP_URL,
  ]

  const devOnly = process.env.NODE_ENV === "production"
    ? []
    : [
      host ? `http://${host}` : null,
      host ? `https://${host}` : null,
      "http://localhost:3000",
      "http://localhost:3001",
    ]

  return new Set([...configured, ...devOnly].map(normalizeOrigin).filter(Boolean) as string[])
}

function forbidden(message: string) {
  return NextResponse.json({ error: "Forbidden", message }, { status: 403 })
}

export function middleware(request: NextRequest) {
  const response = NextResponse.next()
  const origin = request.headers.get("origin")
  const referer = request.headers.get("referer")
  const allowedOrigins = getAllowedOrigins(request)
  const originValue = normalizeOrigin(origin)
  const refererValue = normalizeOrigin(referer)
  const isApi = request.nextUrl.pathname.startsWith("/api/")
  const isStateChanging = ["POST", "PUT", "DELETE", "PATCH"].includes(request.method)

  if (request.method === "OPTIONS") {
    if (!isApi || !originValue || !allowedOrigins.has(originValue)) {
      return new NextResponse(null, { status: 403 })
    }

    return new NextResponse(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": originValue,
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, X-CSRF-Token",
        "Access-Control-Allow-Credentials": "true",
        "Vary": "Origin",
      },
    })
  }

  if (isApi && isStateChanging) {
    if (origin && (!originValue || !allowedOrigins.has(originValue))) {
      console.error(`[CSRF] Blocked request from unauthorized origin: ${origin}`)
      return forbidden("CSRF validation failed: Invalid origin")
    }

    if (!origin && referer && (!refererValue || !allowedOrigins.has(refererValue))) {
      console.error(`[CSRF] Blocked request from unauthorized referer: ${referer}`)
      return forbidden("CSRF validation failed: Invalid referer")
    }

    if (!origin && !referer) {
      console.error("[CSRF] Blocked request: Missing Origin and Referer headers")
      return forbidden("CSRF validation failed: Missing origin/referer headers")
    }
  }

  if (isApi && originValue && allowedOrigins.has(originValue)) {
    response.headers.set("Access-Control-Allow-Origin", originValue)
    response.headers.set("Access-Control-Allow-Credentials", "true")
    response.headers.set("Vary", "Origin")
  }

  response.headers.set("X-Content-Type-Options", "nosniff")
  response.headers.set("X-Frame-Options", "DENY")
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin")
  response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")

  return response
}

export const config = {
  matcher: ["/api/:path*", "/((?!_next/static|_next/image|favicon.ico).*)"],
}

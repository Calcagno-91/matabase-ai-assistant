import { NextResponse } from "next/server"
import { getMetabaseAuthContext } from "@/lib/utils/metabase-auth"

export function isProd() {
  return process.env.NODE_ENV === "production"
}

export async function requireMetabaseSessionInProd() {
  if (!isProd()) return null
  const auth = await getMetabaseAuthContext()
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  return null
}

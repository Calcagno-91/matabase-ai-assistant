"use client"

import { useEffect } from "react"
import { useRouter } from "next/navigation"

export default function Page() {
  const router = useRouter()

  useEffect(() => {
    router.push("/metabase-assistant")
  }, [router])

  return (
    <main className="flex min-h-screen items-center justify-center">
      <p>Redirecting to Assistant...</p>
    </main>
  )
}

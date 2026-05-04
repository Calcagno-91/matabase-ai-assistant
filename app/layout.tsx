import type React from "react"
import type { Metadata } from "next"
import { ThemeProvider } from "@/components/theme-provider"
import "./globals.css"

export const metadata: Metadata = {
  title: "Metabase Assistant",
  description: "AI-powered assistant for Metabase dashboard creation",
  icons: {
    icon: [
      { url: "/icon16.png", sizes: "16x16", type: "image/png" },
      { url: "/icon48.png", sizes: "48x48", type: "image/png" },
      { url: "/icon128.png", sizes: "128x128", type: "image/png" },
    ],
    shortcut: "/icon48.png",
    apple: "/icon128.png",
  },
  manifest: "/manifest.json",
    generator: 'v0.app'
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <ThemeProvider defaultTheme="light" storageKey="metabase-assistant-theme">
          {children}
        </ThemeProvider>
      </body>
    </html>
  )
}

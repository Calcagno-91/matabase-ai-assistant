import DOMPurify from "isomorphic-dompurify"

/**
 * Sanitizes HTML content to prevent XSS attacks
 * @param dirty - The HTML string to sanitize
 * @returns Sanitized HTML string safe for rendering
 */
export function sanitizeHtml(dirty: string): string {
  if (!dirty || typeof dirty !== "string") {
    return ""
  }

  // Configure DOMPurify to allow specific tags and attributes
  const config = {
    ALLOWED_TAGS: [
      "p",
      "br",
      "strong", 
      "em",
      "u",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "ul",
      "ol",
      "li",
      "a",
      "code",
      "pre",
      "div",
      "span",
      "button",
      "input",
      "label",
      "form",
      "svg",
      "path",
      "circle",
      "rect",
    ],
    ALLOWED_ATTR: [
      "href",
      "target",
      "rel",
      "class",
      "id",
      "data-type",
      "data-id",
      "data-name",
      "data-action",
      "data-for",
      "data-schema",
      "type",
      "value",
      "disabled",
      "style",
      "viewBox",
      "width",
      "height",
      "fill",
      "stroke",
        "stroke-width", "d", "line",
      "cx",
      "cy",
      "r",
      "x",
      "y",
    ],
    ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
    KEEP_CONTENT: true,
    RETURN_TRUSTED_TYPE: false,
  }

  return DOMPurify.sanitize(dirty, config)
}

/**
 * Validates and sanitizes user input
 * @param input - User input string
 * @param maxLength - Maximum allowed length (default: 10000)
 * @returns Sanitized input string
 */
export function sanitizeUserInput(input: string, maxLength = 10000): string {
  if (!input || typeof input !== "string") {
    return ""
  }

  // Trim and limit length
  let sanitized = input.trim().slice(0, maxLength)

  // Remove any HTML tags from user input
  sanitized = sanitized.replace(/<[^>]*>/g, "")

  // Escape special characters
  sanitized = sanitized
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;")
    .replace(/\//g, "&#x2F;")

  return sanitized
}

/**
 * Validates SQL query to prevent basic SQL injection
 * Note: This is a basic check. The main protection is using parameterized queries.
 * @param query - SQL query string
 * @returns true if query appears safe, false otherwise
 */
export function validateSqlQuery(query: string): boolean {
  if (!query || typeof query !== "string") {
    return false
  }

  // Check for dangerous SQL patterns
  const dangerousPatterns = [
    /;\s*drop\s+/i,
    /;\s*delete\s+/i,
    /;\s*truncate\s+/i,
    /;\s*alter\s+/i,
    /;\s*create\s+/i,
    /;\s*insert\s+/i,
    /;\s*update\s+/i,
    /exec\s*\(/i,
    /execute\s*\(/i,
    /xp_cmdshell/i,
  ]

  for (const pattern of dangerousPatterns) {
    if (pattern.test(query)) {
      console.warn("[Security] Potentially dangerous SQL pattern detected:", pattern)
      return false
    }
  }

  return true
}

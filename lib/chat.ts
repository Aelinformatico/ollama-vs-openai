type Message = {
  role: "user" | "assistant"
  content: string
}

function isMessage(value: unknown): value is Message {
  if (typeof value !== "object" || value === null) return false
  const message = value as Record<string, unknown>
  return (
    (message.role === "user" || message.role === "assistant") &&
    typeof message.content === "string" &&
    message.content.trim().length > 0
  )
}

export function isChatBody(body: unknown): body is { messages: Message[] } {
  return (
    typeof body === "object" &&
    body !== null &&
    "messages" in body &&
    Array.isArray(body.messages) &&
    body.messages.length > 0 &&
    body.messages.every(isMessage)
  )
}

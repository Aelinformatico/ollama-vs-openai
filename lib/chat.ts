import type { DebatePersonalities } from "./debate"

type Message = {
  role: "user" | "assistant"
  content: string
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function isMessage(value: unknown): value is Message {
  if (typeof value !== "object" || value === null) return false
  const message = value as Record<string, unknown>
  return (
    (message.role === "user" || message.role === "assistant") &&
    isNonEmptyString(message.content)
  )
}

export function isChatBody(body: unknown): body is { messages: Message[]; personality?: string } {
  return (
    typeof body === "object" &&
    body !== null &&
    "messages" in body &&
    Array.isArray(body.messages) &&
    body.messages.length > 0 &&
    body.messages.every(isMessage) &&
    (!("personality" in body) || isNonEmptyString(body.personality))
  )
}

export function isDebateBody(body: unknown): body is ({
  question: string
  messages?: never
} | {
  question?: never
  messages: Message[]
}) & {
  personalities?: DebatePersonalities
} {
  if (typeof body !== "object" || body === null) return false

  const hasQuestion = "question" in body
  const hasMessages = "messages" in body
  if (hasQuestion === hasMessages) return false
  if (hasQuestion && !isNonEmptyString(body.question)) return false
  if (hasMessages && !isChatBody(body)) return false

  if (!("personalities" in body)) return true
  const personalities = body.personalities
  return (
    typeof personalities === "object" &&
    personalities !== null &&
    "ollama" in personalities &&
    isNonEmptyString(personalities.ollama) &&
    "openai" in personalities &&
    isNonEmptyString(personalities.openai)
  )
}

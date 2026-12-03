import type { DebateMessage, DebatePersonalities } from "./debate"

type Message = {
  role: "user" | "assistant"
  content: string
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

export function limitResponseLines(content: string): string {
  let lineBreaks = 0
  return content.replace(/\r\n|\r|\n/g, (lineBreak) => {
    lineBreaks++
    return lineBreaks < 5 ? lineBreak : " "
  })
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

export function isDebateTranscript(body: unknown): body is { messages: DebateMessage[] } {
  return isChatBody(body) && body.messages.some((message) => message.role === "user") &&
    body.messages.some((message) => message.role === "assistant") &&
    body.messages.every((message) =>
      message.role === "user" ||
      ("provider" in message &&
        (message.provider === "ollama" || message.provider === "openai" || message.provider === "mistral"))
    )
}

export type Moderation = {
  agreements: string[]
  disagreements: string[]
  openQuestion: string
}

export function isModeration(value: unknown): value is Moderation {
  if (typeof value !== "object" || value === null) return false
  const result = value as Record<string, unknown>
  const isList = (list: unknown): list is string[] =>
    Array.isArray(list) && list.every(isNonEmptyString)
  return isList(result.agreements) && isList(result.disagreements) && isNonEmptyString(result.openQuestion)
}

export function formatModeration(moderation: Moderation): string {
  return limitResponseLines([
    `Acuerdos: ${moderation.agreements.length > 0 ? moderation.agreements.join("; ") : "No se identificaron acuerdos."}`,
    `Desacuerdos: ${moderation.disagreements.length > 0 ? moderation.disagreements.join("; ") : "No se identificaron desacuerdos."}`,
    `Cuestión abierta: ${moderation.openQuestion}`,
  ].join("\n"))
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

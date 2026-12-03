import type { BoopFaceAction } from "boopface"
import { limitResponseLines } from "@/lib/chat"
import { isPersonalityPreset, type PersonalityPresetId } from "@/lib/personalities"

export const DEBATE_EXPRESSIONS = [
  "idle", "bored", "waiting-spin", "waiting-wrap", "waiting-wave", "input",
  "affirm", "success", "failure", "wary", "inspect", "observe", "think", "ponder",
  "bow", "angry", "refuse", "shake", "surprise", "love", "wink", "smug",
  "bounce", "smug-bounce", "dizzy", "random", "sleep", "wake",
] as const satisfies readonly BoopFaceAction[]

export type DebateExpression = (typeof DEBATE_EXPRESSIONS)[number]

export type DebateTurn = {
  modelo: "openai" | "mistral"
  personalidad: PersonalityPresetId
  texto: string
  expresion: DebateExpression
}

export type ModeratorTurn = {
  modelo: "deepseek"
  personalidad: "moderadora"
  texto: string
  expresion: DebateExpression
}

export const EXPRESSION_INSTRUCTIONS =
  `Elige la expresión de BoopFace que mejor represente el contenido de esta intervención, independientemente de tu personalidad. Valores permitidos: ${DEBATE_EXPRESSIONS.join(", ")}. Por ejemplo, wary expresa duda, affirm expresa asentimiento, think y ponder expresan reflexión, shake desacuerdo e idle neutralidad.`

export function normalizeExpression(value: unknown): DebateExpression {
  return DEBATE_EXPRESSIONS.find((expression) => expression === value) ?? "idle"
}

export function parseTurnContent(content: string): { texto: string; expresion: DebateExpression } {
  let value: unknown
  try {
    value = JSON.parse(content)
  } catch {
    throw new Error("El modelo no devolvió JSON válido para el turno.")
  }
  if (typeof value !== "object" || value === null ||
      !("texto" in value) || typeof value.texto !== "string" || !value.texto.trim()) {
    throw new Error("El modelo no devolvió texto válido para el turno.")
  }
  return {
    texto: limitResponseLines(value.texto),
    expresion: normalizeExpression("expresion" in value ? value.expresion : undefined),
  }
}

export function isDebateTurn(value: unknown): value is DebateTurn {
  return typeof value === "object" && value !== null &&
    "modelo" in value && (value.modelo === "openai" || value.modelo === "mistral") &&
    "personalidad" in value && isPersonalityPreset(value.personalidad) &&
    "texto" in value && typeof value.texto === "string" && value.texto.trim().length > 0 &&
    "expresion" in value && DEBATE_EXPRESSIONS.some((expression) => expression === value.expresion)
}

export function isModeratorTurn(value: unknown): value is ModeratorTurn {
  return typeof value === "object" && value !== null &&
    "modelo" in value && value.modelo === "deepseek" &&
    "personalidad" in value && value.personalidad === "moderadora" &&
    "texto" in value && typeof value.texto === "string" && value.texto.trim().length > 0 &&
    "expresion" in value && DEBATE_EXPRESSIONS.some((expression) => expression === value.expresion)
}

export function readPartialTurnText(content: string): string | null {
  const prefix = /^\s*\{\s*"texto"\s*:\s*"/.exec(content)
  if (!prefix) return null
  const start = prefix[0].length
  let escaped = false
  let end = content.length
  for (let i = start; i < content.length; i++) {
    const char = content[i]
    if (!escaped && char === '"') {
      end = i
      break
    }
    if (!escaped && char === "\\") escaped = true
    else escaped = false
  }
  const encoded = content.slice(start, end)
  for (let trim = 0; trim <= Math.min(encoded.length, 6); trim++) {
    try {
      const text: unknown = JSON.parse(`"${encoded.slice(0, encoded.length - trim)}"`)
      if (typeof text !== "string") return null
      const last = text.charCodeAt(text.length - 1)
      return limitResponseLines(last >= 0xd800 && last <= 0xdbff ? text.slice(0, -1) : text)
    } catch {
      // An escape sequence may be split across streaming chunks.
    }
  }
  return null
}

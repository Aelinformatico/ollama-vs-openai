import { isModeration, type Moderation } from "@/lib/chat"
import { type DebateMessage } from "@/lib/debate"
import { buildModerationBody, extractOllamaError } from "@/lib/moderation-request"
import { normalizeExpression, type DebateExpression } from "@/lib/debate-expression"
import { Agent, type Dispatcher } from "undici"

const LOCAL_MODEL = process.env.NEXT_PUBLIC_OLLAMA_MODERATOR_MODEL || "deepseek-r1:1.5b"
const LOCAL_CONNECTION_ERROR = "No se pudo conectar con Ollama local. Comprueba que esté iniciado, que OLLAMA_ORIGINS incluya el origen de esta web y que el navegador permita el acceso a la red local."
type LocalRequestInit = RequestInit & { targetAddressSpace?: "loopback"; dispatcher?: Dispatcher }
const moderatorAgent = new Agent({ headersTimeout: 0, bodyTimeout: 0 })

function ollamaEndpoint(path: string, browser: boolean): string {
  const base = browser ? "" : (process.env.OLLAMA_BASE_URL || process.env.OLLAMA_URL || "").trim().replace(/\/+$/, "")
  return `${base || "http://127.0.0.1:11434"}${path}`
}

function serverModel(): string {
  return (process.env.OLLAMA_MODERATOR_MODEL || process.env.OLLAMA_MODEL || "").trim() || "deepseek-r1:1.5b"
}

function ollamaHeaders(browser: boolean): Record<string, string> {
  const key = browser ? "" : (process.env.OLLAMA_API_KEY || "").trim()
  return { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) }
}

export async function checkLocalModerator(signal: AbortSignal): Promise<void> {
  return checkModerator(signal, LOCAL_MODEL, true)
}

export async function checkServerModerator(signal: AbortSignal): Promise<void> {
  return checkModerator(signal, serverModel(), false)
}

async function checkModerator(signal: AbortSignal, model: string, browser: boolean): Promise<void> {
  const controller = new AbortController()
  const abort = () => controller.abort(signal.reason)
  if (signal.aborted) abort()
  else signal.addEventListener("abort", abort, { once: true })
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, 15_000)
  try {
    const options: LocalRequestInit = {
      method: "POST",
      headers: ollamaHeaders(browser),
      body: JSON.stringify({ model }),
      signal: controller.signal,
      ...(browser ? { targetAddressSpace: "loopback" } : {}),
    }
    const response = await fetch(ollamaEndpoint("/api/show", browser), options)
    if (response.status === 404) {
      throw new Error(`El modelo ${model} no está instalado en Ollama. Ejecuta ollama pull ${model}.`)
    }
    if (!response.ok) throw new Error(`Ollama no pudo comprobar el modelo (HTTP ${response.status}).`)
  } catch (error) {
    if (signal.aborted) throw error
    if (timedOut) throw new Error("Ollama local no respondió en 15 segundos.")
    if (error instanceof TypeError) {
      throw new Error(browser
        ? LOCAL_CONNECTION_ERROR
        : "No se pudo conectar con Ollama desde el servidor. Comprueba que esté iniciado y que el modelo del moderador esté instalado.")
    }
    throw error
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener("abort", abort)
  }
}

export function parseModeratorContent(content: string): { moderation: Moderation; texto: string; expresion: DebateExpression } {
  let moderation: unknown
  try {
    moderation = JSON.parse(content)
  } catch {
    throw new Error("El moderador no devolvió JSON válido.")
  }
  if (!isModeration(moderation)) {
    throw new Error("El moderador no devolvió acuerdos, desacuerdos y una cuestión abierta válidos.")
  }
  if (!("texto" in moderation) || typeof moderation.texto !== "string" || !moderation.texto.trim()) {
    throw new Error("La moderadora no devolvió una conclusión válida.")
  }
  return {
    moderation: {
      agreements: moderation.agreements,
      disagreements: moderation.disagreements,
      openQuestion: moderation.openQuestion,
    },
    texto: moderation.texto.trim(),
    expresion: normalizeExpression("expresion" in moderation ? moderation.expresion : undefined),
  }
}

async function requestModerationContent(
  messages: DebateMessage[],
  signal: AbortSignal,
  model: string,
  browser: boolean
): Promise<string> {
  try {
    const options: LocalRequestInit = {
      method: "POST",
      headers: ollamaHeaders(browser),
      body: buildModerationBody(model, messages),
      signal,
      ...(browser ? { targetAddressSpace: "loopback" } : { dispatcher: moderatorAgent }),
    }
    const response = await fetch(ollamaEndpoint("/api/generate", browser), options)
    let data: unknown
    try {
      data = await response.json()
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      throw new Error(`Ollama devolvió JSON no válido (HTTP ${response.status}).`)
    }

    if (!response.ok) throw new Error(extractOllamaError(response.status, data))
    if (typeof data !== "object" || data === null ||
        !("response" in data) || typeof data.response !== "string") {
      throw new Error("La respuesta del moderador no es válida.")
    }
    return data.response
  } catch (error) {
    if (signal.aborted) throw error
    if (error instanceof TypeError) {
      const cause = error.cause
      if (typeof cause === "object" && cause !== null && "code" in cause) {
        if (cause.code === "UND_ERR_HEADERS_TIMEOUT" || cause.code === "UND_ERR_BODY_TIMEOUT") {
          throw new Error("La conexión con Ollama agotó el tiempo de espera del cliente HTTP.")
        }
        if (cause.code === "UND_ERR_SOCKET") {
          throw new Error("La conexión con Ollama se interrumpió durante la moderación.")
        }
      }
      throw new Error(browser
        ? LOCAL_CONNECTION_ERROR
        : "No se pudo conectar con Ollama desde el servidor. Comprueba que esté iniciado y que el modelo del moderador esté instalado.")
    }
    throw error
  }
}

export async function moderateDebate(
  messages: DebateMessage[],
  signal: AbortSignal
): Promise<{ moderation: Moderation; texto: string; expresion: DebateExpression }> {
  return parseModeratorContent(await requestModerationContent(
    messages, signal, serverModel(), false
  ))
}

export async function requestLocalModeration(messages: DebateMessage[], signal: AbortSignal): Promise<string> {
  return requestModerationContent(
    messages, signal, LOCAL_MODEL, true
  )
}

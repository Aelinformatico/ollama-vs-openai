import type { Message } from "@/lib/debate"
import { limitResponseLines } from "@/lib/chat"
import { ollamaPersonality } from "@/lib/personalities"
import type { PersonalityPresetId } from "@/lib/personalities"
import { isDebateTurn, type DebateTurn } from "@/lib/debate-expression"

type Provider = "ollama" | "openai" | "mistral"
type LocalRequestInit = RequestInit & { targetAddressSpace?: "loopback" }
const CONNECT_TIMEOUT_MS = 30_000
const OLLAMA_START_TIMEOUT_MS = 180_000
const STREAM_IDLE_TIMEOUT_MS = 120_000

async function fetchWithNetworkError(
  input: RequestInfo | URL,
  init: RequestInit,
  signal: AbortSignal,
  message: string,
  timeoutMessage: string,
  timeoutMs: number
): Promise<{ response: Response; cleanup: () => void }> {
  const controller = new AbortController()
  let timedOut = false
  let responseReceived = false
  const forwardAbort = () => controller.abort(signal.reason)
  if (signal.aborted) forwardAbort()
  else signal.addEventListener("abort", forwardAbort, { once: true })
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    const response = await fetch(input, { ...init, signal: controller.signal })
    responseReceived = true
    clearTimeout(timeout)
    return {
      response,
      cleanup: () => signal.removeEventListener("abort", forwardAbort),
    }
  } catch (error) {
    if (signal.aborted) throw error
    if (timedOut) throw new Error(timeoutMessage)
    if (!(error instanceof TypeError)) throw error
    throw new Error(message)
  } finally {
    if (!responseReceived) {
      clearTimeout(timeout)
      signal.removeEventListener("abort", forwardAbort)
    }
  }
}

async function readWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  provider: string
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error(
            `El flujo de ${provider} no envió datos durante ${STREAM_IDLE_TIMEOUT_MS / 1000} segundos.`
          )),
          STREAM_IDLE_TIMEOUT_MS
        )
      }),
    ])
  } finally {
    if (timeout !== undefined) clearTimeout(timeout)
  }
}

async function* readLines(stream: ReadableStream<Uint8Array>, provider: string): AsyncGenerator<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let finished = false

  try {
    while (true) {
      const { value, done } = await readWithIdleTimeout(reader, provider)
      if (done) {
        finished = true
        buffer += decoder.decode()
        break
      }
      buffer += decoder.decode(value, { stream: true })
      let newline = buffer.indexOf("\n")
      while (newline !== -1) {
        yield buffer.slice(0, newline).replace(/\r$/, "")
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf("\n")
      }
    }
    if (buffer) yield buffer.replace(/\r$/, "")
  } finally {
    if (!finished) await reader.cancel()
    reader.releaseLock()
  }
}

function parseJson(text: string, provider: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`El flujo de ${provider} contiene JSON no válido.`)
  }
}

async function responseError(response: Response, provider: string): Promise<Error> {
  let data: unknown
  try {
    data = await response.json()
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return new Error(`Error de ${provider}: HTTP ${response.status}`)
  }
  const detail = typeof data === "object" && data !== null &&
    "error" in data && typeof data.error === "string" ? data.error : `HTTP ${response.status}`
  return new Error(`Error de ${provider}: ${detail}`)
}

async function* readOllama(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let done = false
  for await (const line of readLines(stream, "Ollama")) {
    if (!line.trim()) continue
    const data = parseJson(line, "Ollama")
    if (typeof data !== "object" || data === null) throw new Error("Respuesta de Ollama no válida.")
    if ("error" in data && typeof data.error === "string") throw new Error(`Error de Ollama: ${data.error}`)
    if ("message" in data && typeof data.message === "object" && data.message !== null &&
        "content" in data.message && typeof data.message.content === "string") {
      yield data.message.content
    }
    if ("done" in data && data.done === true) done = true
  }
  if (!done) throw new Error("El flujo de Ollama se interrumpió antes de terminar.")
}

export async function* readChatCompletion(
  stream: ReadableStream<Uint8Array>,
  providerName: "OpenAI" | "Mistral"
): AsyncGenerator<string> {
  let eventData: string[] = []
  let done = false
  for await (const line of readLines(stream, providerName)) {
    if (line.startsWith("data:")) {
      eventData.push(line.slice(5).replace(/^ /, ""))
    } else if (line === "" && eventData.length > 0) {
      const text = eventData.join("\n")
      eventData = []
      if (text === "[DONE]") {
        done = true
        break
      }
      const data = parseJson(text, providerName)
      if (typeof data !== "object" || data === null) throw new Error(`Respuesta de ${providerName} no válida.`)
      if ("error" in data) throw new Error(`${providerName} informó de un error durante la respuesta.`)
      if (!("choices" in data) || !Array.isArray(data.choices)) {
        throw new Error(`Respuesta de ${providerName} no válida.`)
      }
      for (const choice of data.choices) {
        if (typeof choice === "object" && choice !== null &&
            typeof choice.delta === "object" && choice.delta !== null &&
            typeof choice.delta.content === "string") {
          yield choice.delta.content
        }
      }
    }
  }
  if (!done) throw new Error(`El flujo de ${providerName} se interrumpió antes de terminar.`)
}

export async function* streamDebateTurn(
  modelo: "openai" | "mistral",
  personalidad: PersonalityPresetId,
  question: string,
  messages: Message[],
  personality: string,
  signal: AbortSignal,
  debateId?: string
): AsyncGenerator<{ tipo: "texto"; texto: string } | { tipo: "turno"; turno: DebateTurn }> {
  const { response, cleanup } = await fetchWithNetworkError(
    "/api/debate/turn",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(debateId ? { "X-Debate-Id": debateId } : {}) },
      body: JSON.stringify({ modelo, personalidad, question, messages, personality }),
      signal,
    },
    signal,
    `No se pudo conectar con /api/debate/turn para el turno de ${modelo === "openai" ? "OpenAI" : "Mistral"}.`,
    `El endpoint /api/debate/turn no respondió en 30 segundos durante el turno de ${modelo === "openai" ? "OpenAI" : "Mistral"}.`,
    CONNECT_TIMEOUT_MS
  )

  try {
    if (!response.ok) throw await responseError(response, modelo === "openai" ? "OpenAI" : "Mistral")
    if (!response.body) throw new Error("La respuesta del turno no contiene un flujo.")
    let dataLines: string[] = []
    let text = ""
    let completed = false
    for await (const line of readLines(response.body, modelo === "openai" ? "OpenAI" : "Mistral")) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^ /, ""))
      } else if (line === "" && dataLines.length > 0) {
        const event = parseJson(dataLines.join("\n"), "servidor")
        dataLines = []
        if (typeof event !== "object" || event === null || !("tipo" in event)) {
          throw new Error("El servidor devolvió un evento de turno no válido.")
        }
        if (completed) throw new Error("El servidor envió datos después del turno final.")
        if (event.tipo === "error" && "error" in event && typeof event.error === "string") {
          throw new Error(event.error)
        }
        if (event.tipo === "texto" && "texto" in event && typeof event.texto === "string") {
          text += event.texto
          yield { tipo: "texto", texto: event.texto }
        } else if (event.tipo === "turno" && "turno" in event && isDebateTurn(event.turno) &&
            event.turno.modelo === modelo && event.turno.personalidad === personalidad && event.turno.texto === text) {
          completed = true
          yield { tipo: "turno", turno: event.turno }
        } else {
          throw new Error("El servidor devolvió un turno no válido.")
        }
      }
    }
    if (!completed || dataLines.length > 0) throw new Error("El flujo del turno se interrumpió antes de terminar.")
  } finally {
    cleanup()
  }
}

export async function* streamReply(
  provider: Provider,
  messages: Message[],
  signal: AbortSignal,
  personality?: string,
  model?: string
): AsyncGenerator<string> {
  let response: Response
  let cleanupRequest = () => {}
  if (provider === "ollama") {
    const baseUrl = process.env.NEXT_PUBLIC_OLLAMA_URL || "http://localhost:11434"
    const url = new URL(`${baseUrl.replace(/\/+$/, "")}/api/chat`)
    const options: LocalRequestInit = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.NEXT_PUBLIC_OLLAMA_MODEL || "deepseek-r1:8b",
        messages: [
          { ...ollamaPersonality, content: personality?.trim() || ollamaPersonality.content },
          ...messages,
        ],
        stream: true,
      }),
      signal,
    }

    if (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]") {
      options.targetAddressSpace = "loopback"
    }
    const result = await fetchWithNetworkError(
      url,
      options,
      signal,
      "No se pudo conectar con Ollama. Comprueba que esté iniciado, que OLLAMA_ORIGINS incluya el origen de esta web y que el navegador permita el acceso a la red local.",
      "Ollama no empezó a responder en 180 segundos. Comprueba que el modelo esté instalado y que el equipo tenga recursos suficientes.",
      OLLAMA_START_TIMEOUT_MS
    )
    response = result.response
    cleanupRequest = result.cleanup
  } else {
    const endpoint = provider === "openai" ? "/api/openai" : "/api/mistral"
    const result = await fetchWithNetworkError(
      endpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages,
          stream: true,
          personality: personality?.trim(),
          ...(model ? { model } : {}),
        }),
        signal,
      },
      signal,
      `No se pudo conectar con el endpoint ${endpoint}. Comprueba la conexión con la aplicación.`,
      `El endpoint ${endpoint} no respondió en 30 segundos.`,
      CONNECT_TIMEOUT_MS
    )
    response = result.response
    cleanupRequest = result.cleanup
  }

  try {
    const providerName = provider === "ollama" ? "Ollama" : provider === "openai" ? "OpenAI" : "Mistral"
    if (!response.ok) throw await responseError(response, providerName)
    if (!response.body) throw new Error(`La respuesta de ${provider} no contiene un flujo.`)

    let content = ""
    let emittedLength = 0
    const chunks = provider === "ollama"
      ? readOllama(response.body)
      : readChatCompletion(response.body, provider === "openai" ? "OpenAI" : "Mistral")
    for await (const chunk of chunks) {
      content += chunk
      const limited = limitResponseLines(content)
      const next = limited.slice(emittedLength)
      emittedLength = limited.length
      if (next) yield next
    }
    if (!content.trim()) throw new Error(`${providerName} no devolvió texto.`)
  } finally {
    cleanupRequest()
  }
}

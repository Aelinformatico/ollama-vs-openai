import type { Message } from "@/lib/debate"
import { ollamaPersonality } from "@/lib/personalities"

type Provider = "ollama" | "openai"
type LocalRequestInit = RequestInit & { targetAddressSpace?: "loopback" }

async function* readLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let finished = false

  try {
    while (true) {
      const { value, done } = await reader.read()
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
  for await (const line of readLines(stream)) {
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

async function* readOpenAI(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let eventData: string[] = []
  let done = false
  for await (const line of readLines(stream)) {
    if (line.startsWith("data:")) {
      eventData.push(line.slice(5).replace(/^ /, ""))
    } else if (line === "" && eventData.length > 0) {
      const text = eventData.join("\n")
      eventData = []
      if (text === "[DONE]") {
        done = true
        break
      }
      const data = parseJson(text, "OpenAI")
      if (typeof data !== "object" || data === null) throw new Error("Respuesta de OpenAI no válida.")
      if ("error" in data) throw new Error("OpenAI informó de un error durante la respuesta.")
      if (!("choices" in data) || !Array.isArray(data.choices)) {
        throw new Error("Respuesta de OpenAI no válida.")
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
  if (!done) throw new Error("El flujo de OpenAI se interrumpió antes de terminar.")
}

export async function* streamReply(
  provider: Provider,
  messages: Message[],
  signal: AbortSignal
): AsyncGenerator<string> {
  let response: Response
  if (provider === "ollama") {
    const baseUrl = process.env.NEXT_PUBLIC_OLLAMA_URL || "http://localhost:11434"
    const url = new URL(`${baseUrl.replace(/\/+$/, "")}/api/chat`)
    const options: LocalRequestInit = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.NEXT_PUBLIC_OLLAMA_MODEL || "deepseek-r1:8b",
        messages: [ollamaPersonality, ...messages],
        stream: true,
      }),
      signal,
    }
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]") {
      options.targetAddressSpace = "loopback"
    }
    try {
      response = await fetch(url, options)
    } catch (error) {
      if (signal.aborted) throw error
      throw new Error("No se pudo conectar con Ollama. Comprueba que esté iniciado, que OLLAMA_ORIGINS incluya el origen de esta web y que el navegador permita el acceso a la red local.")
    }
  } else {
    response = await fetch("/api/openai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages, stream: true }),
      signal,
    })
  }

  if (!response.ok) throw await responseError(response, provider === "ollama" ? "Ollama" : "OpenAI")
  if (!response.body) throw new Error(`La respuesta de ${provider} no contiene un flujo.`)

  let content = ""
  const chunks = provider === "ollama" ? readOllama(response.body) : readOpenAI(response.body)
  for await (const chunk of chunks) {
    content += chunk
    yield chunk
  }
  if (!content.trim()) throw new Error(`${provider === "ollama" ? "Ollama" : "OpenAI"} no devolvió texto.`)
}

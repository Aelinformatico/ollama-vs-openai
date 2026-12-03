import type { DebateMessage } from "@/lib/debate"
import { buildModerationBody, extractOllamaError } from "@/lib/moderation-request"

const OLLAMA_URL = "http://127.0.0.1:11434"
const PREFERRED_MODEL = process.env.NEXT_PUBLIC_OLLAMA_MODERATOR_MODEL || ""
const CONNECTION_ERROR = "No se pudo conectar con el Ollama de este ordenador. Comprueba que Ollama esté iniciado, que OLLAMA_ORIGINS incluya el origen de esta web y que el navegador permita el acceso a la red local."
type LocalRequestInit = RequestInit & { targetAddressSpace?: "loopback" }

async function localFetch(path: string, init: RequestInit): Promise<Response> {
  const options: LocalRequestInit = { ...init, targetAddressSpace: "loopback" }
  try {
    return await fetch(`${OLLAMA_URL}${path}`, options)
  } catch (error) {
    if (init.signal?.aborted || !(error instanceof TypeError)) throw error
    throw new Error(CONNECTION_ERROR)
  }
}

export async function findBrowserModel(signal: AbortSignal): Promise<string> {
  const timeout = AbortSignal.timeout(15_000)
  const response = await localFetch("/api/tags", { signal: AbortSignal.any([signal, timeout]) })
  if (!response.ok) throw new Error(`Ollama no pudo listar los modelos (HTTP ${response.status}).`)
  const data: unknown = await response.json()
  const names = typeof data === "object" && data !== null && "models" in data && Array.isArray(data.models)
    ? data.models.flatMap((model: unknown) =>
        typeof model === "object" && model !== null && "name" in model && typeof model.name === "string" ? [model.name] : [])
    : []
  const model = names.find((name) => name === PREFERRED_MODEL) ?? names.find((name) => name.startsWith("deepseek"))
  if (!model) throw new Error("No hay ningún modelo deepseek instalado en tu Ollama. Ejecuta ollama pull deepseek-r1:1.5b.")
  return model
}

export async function requestBrowserModeration(
  messages: DebateMessage[],
  model: string,
  signal: AbortSignal
): Promise<string> {
  const response = await localFetch("/api/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: buildModerationBody(model, messages),
    signal,
  })
  let data: unknown
  try {
    data = await response.json()
  } catch {
    throw new Error(`Ollama devolvió JSON no válido (HTTP ${response.status}).`)
  }
  if (!response.ok) throw new Error(extractOllamaError(response.status, data))
  if (typeof data !== "object" || data === null || !("response" in data) || typeof data.response !== "string") {
    throw new Error("La respuesta del moderador no es válida.")
  }
  return data.response
}

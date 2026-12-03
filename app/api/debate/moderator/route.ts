import { isDebateTranscript } from "@/lib/chat"
import { getDebateMessageText, type DebateMessage } from "@/lib/debate"
import { checkServerModerator, moderateDebate, parseModeratorContent } from "@/lib/moderator"
import { startDebateLog } from "@/lib/debate-log"

export const maxDuration = 300

export async function GET(request: Request) {
  const log = startDebateLog(request, "deepseek", "comprobacion")
  try {
    await checkServerModerator(request.signal)
    log.finish("completado")
    return Response.json({ available: true, debateId: log.debateId })
  } catch (error) {
    log.finish(request.signal.aborted ? "cancelado" : "error")
    if (request.signal.aborted) throw error
    return Response.json({
      error: error instanceof Error ? error.message : "Error al comprobar al moderador.",
    }, { status: 502 })
  }
}

export async function POST(request: Request) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "El cuerpo de la petición no es JSON válido." }, { status: 400 })
  }

  let input: { kind: "local"; response: string } | { kind: "server"; messages: DebateMessage[] }
  if (typeof body === "object" && body !== null && "response" in body) {
    if (typeof body.response !== "string" || !body.response.trim()) {
      return Response.json({ error: "La respuesta de Ollama no es válida." }, { status: 400 })
    }
    input = { kind: "local", response: body.response }
  } else {
    if (!isDebateTranscript(body) ||
        !body.messages.some((message) => message.role === "assistant" && message.provider === "openai") ||
        !body.messages.some((message) => message.role === "assistant" && message.provider === "mistral")) {
      return Response.json({ error: "La transcripción debe incluir el tema y las intervenciones de ambos participantes." }, { status: 400 })
    }
    input = { kind: "server", messages: body.messages }
  }

  const log = input.kind === "server" ? startDebateLog(request, "deepseek", "moderacion") : null
  try {
    const result = input.kind === "local"
      ? parseModeratorContent(input.response)
      : await moderateDebate(input.messages, request.signal)
    const turno = { modelo: "deepseek", personalidad: "moderadora", texto: result.texto, expresion: result.expresion }
    const response = Response.json({
      moderation: result.moderation,
      turno,
      ...(input.kind === "server" && {
        turnos: input.messages
          .filter((message) => message.role === "assistant")
          .map((message) => {
            if (!message.provider) throw new Error("La intervención no identifica a su participante.")
            return { modelo: message.provider, texto: getDebateMessageText(message) }
          }),
      }),
    })
    log?.finish("completado")
    return response
  } catch (error) {
    log?.finish(request.signal.aborted ? "cancelado" : "error")
    if (request.signal.aborted) throw error
    return Response.json({
      error: error instanceof Error ? `Error del moderador: ${error.message}` : "Error al consultar al moderador.",
    }, { status: 502 })
  }
}

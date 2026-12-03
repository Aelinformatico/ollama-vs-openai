import { POST as openaiPost } from "@/app/api/openai/route"
import { POST as mistralPost } from "@/app/api/mistral/route"
import { isChatBody } from "@/lib/chat"
import { EXPRESSION_INSTRUCTIONS, parseTurnContent, readPartialTurnText } from "@/lib/debate-expression"
import { isPersonalityPreset } from "@/lib/personalities"
import { readChatCompletion } from "@/lib/stream-reply"
import { logRejectedDebateRequest, startDebateLog } from "@/lib/debate-log"

export async function POST(request: Request) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    logRejectedDebateRequest(request, "peticion_invalida")
    return Response.json({ error: "El cuerpo de la petición no es JSON válido." }, { status: 400 })
  }
  if (typeof body === "object" && body !== null && "question" in body &&
      typeof body.question === "string" && !body.question.trim()) {
    logRejectedDebateRequest(request, "tema_vacio")
    return Response.json({ error: "Introduce un tema para debatir." }, { status: 400 })
  }
  if (!isChatBody(body) ||
      !("question" in body) || typeof body.question !== "string" || !body.question.trim() ||
      !body.messages.some((message) => message.role === "user") ||
      !body.personality ||
      !("modelo" in body) || (body.modelo !== "openai" && body.modelo !== "mistral") ||
      !("personalidad" in body) || !isPersonalityPreset(body.personalidad)) {
    logRejectedDebateRequest(request, "peticion_invalida")
    return Response.json({ error: "La pregunta, el modelo, la personalidad o la conversación no son válidos." }, { status: 400 })
  }

  const modelo = body.modelo
  const personalidad = body.personalidad
  const log = startDebateLog(request, modelo, "turno")
  const controller = new AbortController()
  const abort = () => controller.abort(request.signal.reason)
  if (request.signal.aborted) abort()
  else request.signal.addEventListener("abort", abort, { once: true })

  let response: Response
  try {
    const handler = modelo === "openai" ? openaiPost : mistralPost
    response = await handler(new Request(request.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: body.messages,
        personality: `${body.personality}\n\n${EXPRESSION_INSTRUCTIONS}\nResponde únicamente con un objeto JSON con las claves "texto" y "expresion", en ese orden. "texto" contiene tu intervención en español y "expresion" uno de los valores permitidos.`,
        stream: true,
        json: true,
      }),
      signal: controller.signal,
    }))
  } catch (error) {
    request.signal.removeEventListener("abort", abort)
    log.finish(controller.signal.aborted ? "cancelado" : "error")
    throw error
  }

  if (!response.ok || !response.body) {
    request.signal.removeEventListener("abort", abort)
    log.finish(controller.signal.aborted ? "cancelado" : "error", response.ok ? 502 : response.status)
    return response.ok
      ? Response.json({ error: "El modelo no devolvió un flujo." }, { status: 502 })
      : response
  }

  const upstream = response.body
  const encoder = new TextEncoder()
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    start(output) {
      const send = (data: unknown) => output.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`))
      void (async () => {
        let content = ""
        let emitted = ""
        try {
          for await (const chunk of readChatCompletion(upstream, modelo === "openai" ? "OpenAI" : "Mistral")) {
            content += chunk
            const partial = readPartialTurnText(content)
            if (partial !== null && partial.startsWith(emitted) && partial.length > emitted.length) {
              send({ tipo: "texto", texto: partial.slice(emitted.length) })
              emitted = partial
            }
          }
          const result = parseTurnContent(content)
          if (!result.texto.startsWith(emitted)) throw new Error("El texto del flujo no coincide con el turno final.")
          if (result.texto.length > emitted.length) send({ tipo: "texto", texto: result.texto.slice(emitted.length) })
          send({ tipo: "turno", turno: { modelo, personalidad, ...result } })
          log.finish("completado")
        } catch (error) {
          if (!cancelled && !controller.signal.aborted) {
            log.finish("error")
            const name = modelo === "openai" ? "OpenAI" : "Mistral"
            const detail = error instanceof Error ? error.message : "Error desconocido."
            send({ tipo: "error", error: `Error en el turno de ${name}: ${detail}` })
          }
        } finally {
          if (cancelled || controller.signal.aborted) log.finish("cancelado")
          request.signal.removeEventListener("abort", abort)
          if (!cancelled) output.close()
        }
      })()
    },
    cancel() {
      cancelled = true
      controller.abort()
      log.finish("cancelado")
      request.signal.removeEventListener("abort", abort)
    },
  })

  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" },
  })
}

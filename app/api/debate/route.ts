import { isDebateBody } from "@/lib/chat"
import { generateDebate } from "@/lib/debate"
import { moderateDebate } from "@/lib/moderator"

export async function POST(request: Request) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "El cuerpo de la petición no es JSON válido." }, { status: 400 })
  }

  if (!isDebateBody(body)) {
    return Response.json({ error: "La pregunta, la conversación o las personalidades no son válidas." }, { status: 400 })
  }

  try {
    const messages = body.question !== undefined
      ? [{ role: "user" as const, content: body.question.trim() }]
      : body.messages
    const debate = await generateDebate(messages, body.personalities)
    const result = await moderateDebate(debate.slice(0, -1), request.signal)
    return Response.json({ debate, moderation: result.moderation })
  } catch (error) {
    console.error("Error en debate:", error)
    return Response.json(
      { error: error instanceof Error ? error.message : "Error al generar el debate." },
      { status: 502 }
    )
  }
}

import { isChatBody } from "@/lib/chat"
import { judgeDebate, type DebateMessage } from "@/lib/debate"

function isTranscript(body: unknown): body is { messages: DebateMessage[] } {
  return isChatBody(body) && body.messages.some((message) => message.role === "user") &&
    body.messages.some((message) => message.role === "assistant") &&
    body.messages.every((message) =>
      message.role === "user" ||
      ("provider" in message && (message.provider === "ollama" || message.provider === "openai"))
    )
}

export async function POST(request: Request) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "El cuerpo de la petición no es JSON válido." }, { status: 400 })
  }

  if (!isTranscript(body)) {
    return Response.json({ error: "La transcripción del debate no es válida." }, { status: 400 })
  }

  try {
    return Response.json({ message: await judgeDebate(body.messages) })
  } catch (error) {
    console.error("Error al juzgar el debate:", error)
    return Response.json(
      { error: error instanceof Error ? error.message : "Error al juzgar el debate." },
      { status: 502 }
    )
  }
}

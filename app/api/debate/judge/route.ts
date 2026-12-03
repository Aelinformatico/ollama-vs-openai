import { isDebateTranscript } from "@/lib/chat"
import { judgeDebate } from "@/lib/debate"
import { isMistralModel } from "@/lib/models"

export async function POST(request: Request) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "El cuerpo de la petición no es JSON válido." }, { status: 400 })
  }

  if (!isDebateTranscript(body)) {
    return Response.json({ error: "La transcripción del debate no es válida." }, { status: 400 })
  }

  if ("model" in body && body.model !== "" && !isMistralModel(body.model)) {
    return Response.json({ error: "El modelo de Mistral no es válido." }, { status: 400 })
  }

  try {
    const model = "model" in body && isMistralModel(body.model) ? body.model : undefined
    return Response.json({ message: await judgeDebate(body.messages, model) })
  } catch (error) {
    console.error("Error al juzgar el debate:", error)
    return Response.json(
      { error: error instanceof Error ? error.message : "Error al juzgar el debate." },
      { status: 502 }
    )
  }
}

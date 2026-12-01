import { isChatBody } from "@/lib/chat"
import { generateDebate } from "@/lib/debate"

export async function POST(request: Request) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "El cuerpo de la petición no es JSON válido." }, { status: 400 })
  }

  if (!isChatBody(body)) {
    return Response.json({ error: "La conversación no es válida." }, { status: 400 })
  }

  try {
    const debate = await generateDebate(body.messages)
    return Response.json({ debate })
  } catch (error) {
    console.error("Error en debate:", error)
    return Response.json(
      { error: error instanceof Error ? error.message : "Error al generar el debate." },
      { status: 502 }
    )
  }
}

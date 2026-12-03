import { randomUUID } from "node:crypto"

type Provider = "openai" | "mistral" | "deepseek"
type Operation = "turno" | "comprobacion" | "moderacion"
type Result = "completado" | "error" | "cancelado"

function getDebateId(request: Request): string {
  const suppliedId = request.headers.get("X-Debate-Id")
  return suppliedId && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(suppliedId)
    ? suppliedId
    : randomUUID()
}

export function logRejectedDebateRequest(request: Request, reason: "tema_vacio" | "peticion_invalida") {
  console.info(JSON.stringify({
    fecha: new Date().toISOString(), evento: "rechazo", debateId: getDebateId(request),
    operacion: "validacion", motivo: reason, estadoHttp: 400,
  }))
}

export function startDebateLog(request: Request, provider: Provider, operation: Operation) {
  const debateId = getDebateId(request)
  const callId = randomUUID()
  const started = Date.now()
  let finished = false

  console.info(JSON.stringify({
    fecha: new Date().toISOString(), evento: "inicio", debateId, callId, proveedor: provider, operacion: operation,
  }))

  return {
    debateId,
    finish(result: Result, status?: number) {
      if (finished) return
      finished = true
      console.info(JSON.stringify({
        fecha: new Date().toISOString(), evento: "fin", debateId, callId, proveedor: provider, operacion: operation,
        resultado: result, duracionMs: Date.now() - started,
        ...(status === undefined ? {} : { estadoHttp: status }),
      }))
    },
  }
}

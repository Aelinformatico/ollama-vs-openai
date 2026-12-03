type ProviderName = "OpenAI" | "Mistral"

export async function providerHttpError(response: Response, provider: ProviderName): Promise<string> {
  const reason = response.status === 408 || response.status === 504
    ? "agotó el tiempo de espera"
    : "devolvió un error"
  let data: unknown
  try {
    data = await response.json()
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return `${provider} ${reason} (HTTP ${response.status}; respuesta sin JSON válido).`
  }
  const detail = typeof data === "object" && data !== null &&
    "error" in data && typeof data.error === "object" && data.error !== null &&
    "message" in data.error && typeof data.error.message === "string"
    ? `: ${data.error.message}`
    : "."
  return `${provider} ${reason} (HTTP ${response.status})${detail}`
}

export function providerRequestError(error: unknown, provider: ProviderName): { error: string; status: number } {
  const cause = error instanceof Error ? error.cause : undefined
  const code = typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined
  if ((error instanceof Error && error.name === "TimeoutError") ||
      code === "UND_ERR_CONNECT_TIMEOUT" || code === "UND_ERR_HEADERS_TIMEOUT" ||
      code === "UND_ERR_BODY_TIMEOUT" || code === "ETIMEDOUT") {
    return { error: `La conexión con ${provider} agotó el tiempo de espera.`, status: 504 }
  }
  if (error instanceof SyntaxError) {
    return { error: `${provider} devolvió una respuesta JSON no válida.`, status: 502 }
  }
  if (error instanceof TypeError) {
    return { error: `No se pudo conectar con ${provider} o se interrumpió su respuesta.`, status: 502 }
  }
  return { error: `Error al consultar ${provider}.`, status: 502 }
}

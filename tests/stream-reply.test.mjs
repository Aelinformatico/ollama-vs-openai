import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { afterEach, test } from "node:test"

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context)
    }
    return nextResolve(specifier, context)
  },
})
const { streamReply } = await import("../lib/stream-reply.ts")
const { ollamaPersonality } = await import("../lib/personalities.ts")
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

function responseInChunks(text) {
  const bytes = new TextEncoder().encode(text)
  let offset = 0
  return new Response(new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close()
      } else {
        controller.enqueue(bytes.slice(offset, offset + 3))
        offset += 3
      }
    },
  }))
}

async function collect(provider, signal = new AbortController().signal) {
  const chunks = []
  for await (const chunk of streamReply(provider, [{ role: "user", content: "Tema" }], signal)) chunks.push(chunk)
  return chunks
}

test("procesa NDJSON fragmentado de Ollama y envía la personalidad", async () => {
  globalThis.fetch = async (url, options) => {
    assert.equal(url.pathname, "/api/chat")
    const body = JSON.parse(options.body)
    assert.equal(body.stream, true)
    assert.deepEqual(body.messages[0], ollamaPersonality)
    assert.equal(options.targetAddressSpace, "loopback")
    return responseInChunks('{"message":{"content":"¡Ho"}}\r\n{"message":{"content":"la!"}}\n{"done":true}')
  }
  assert.deepEqual(await collect("ollama"), ["¡Ho", "la!"])
})

test("procesa SSE fragmentado de OpenAI a través del servidor", async () => {
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/openai")
    assert.equal(JSON.parse(options.body).stream, true)
    return responseInChunks('data: {"choices":[{"delta":{"content":"Sí"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"!"}}]}\n\ndata: [DONE]\n\n')
  }
  assert.deepEqual(await collect("openai"), ["Sí", "!"])
})

test("avisa si los flujos terminan prematuramente o el servidor devuelve un error", async () => {
  globalThis.fetch = async () => responseInChunks('{"message":{"content":"incompleto"}}\n')
  await assert.rejects(collect("ollama"), /interrumpió/)
  globalThis.fetch = async () => responseInChunks('data: {"choices":[{"delta":{"content":"incompleto"}}]}\n\n')
  await assert.rejects(collect("openai"), /interrumpió/)
  globalThis.fetch = async () => Response.json({ error: "modelo no encontrado" }, { status: 404 })
  await assert.rejects(collect("ollama"), /modelo no encontrado/)
  globalThis.fetch = async () => new Response("servicio no disponible", { status: 503 })
  await assert.rejects(collect("openai"), /HTTP 503/)
  globalThis.fetch = async () => { throw new TypeError("fetch failed") }
  await assert.rejects(collect("ollama"), /OLLAMA_ORIGINS/)
})

test("propaga la cancelación en lugar de tratarla como un error de conexión", async () => {
  const controller = new AbortController()
  controller.abort()
  globalThis.fetch = async (_url, options) => {
    options.signal.throwIfAborted()
  }
  await assert.rejects(collect("ollama", controller.signal), { name: "AbortError" })
})

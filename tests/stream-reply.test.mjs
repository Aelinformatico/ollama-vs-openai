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
const { streamReply, streamDebateTurn } = await import("../lib/stream-reply.ts")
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

async function collect(provider, signal = new AbortController().signal, personality, model) {
  const chunks = []
  for await (const chunk of streamReply(provider, [{ role: "user", content: "Tema" }], signal, personality, model)) chunks.push(chunk)
  return chunks
}

test("envía GPT-4o mini en las intervenciones de OpenAI", async () => {
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/openai")
    assert.equal(JSON.parse(options.body).model, "gpt-4o-mini")
    return responseInChunks('data: {"choices":[{"delta":{"content":"Respuesta"}}]}\n\ndata: [DONE]\n\n')
  }

  assert.deepEqual(await collect("openai", undefined, undefined, "gpt-4o-mini"), ["Respuesta"])
})

test("envía a Mistral el modelo elegido en el selector", async () => {
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/mistral")
    assert.equal(JSON.parse(options.body).model, "mistral-large-latest")
    return responseInChunks('data: {"choices":[{"delta":{"content":"Respuesta"}}]}\n\ndata: [DONE]\n\n')
  }

  assert.deepEqual(await collect("mistral", undefined, undefined, "mistral-large-latest"), ["Respuesta"])
})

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

test("procesa SSE fragmentado de Mistral a través del servidor", async () => {
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/mistral")
    assert.equal(JSON.parse(options.body).stream, true)
    return responseInChunks('data: {"choices":[{"delta":{"content":"Sí"}}]}\r\n\r\ndata: [DONE]\n\n')
  }
  assert.deepEqual(await collect("mistral"), ["Sí"])
})

test("envía el perfil correspondiente a cada modelo", async () => {
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body)
    if (url instanceof URL) {
      assert.equal(url.pathname, "/api/chat")
      assert.equal(body.messages[0].content, "Perfil de Ollama")
      return responseInChunks('{"message":{"content":"Ollama"}}\n{"done":true}\n')
    }

    if (url === "/api/openai") {
      assert.equal(body.personality, "Perfil de ChatGPT")
      return responseInChunks('data: {"choices":[{"delta":{"content":"ChatGPT"}}]}\n\ndata: [DONE]\n\n')
    }

    assert.equal(url, "/api/mistral")
    assert.equal(body.personality, "Perfil de Mistral")
    return responseInChunks('data: {"choices":[{"delta":{"content":"Mistral"}}]}\n\ndata: [DONE]\n\n')
  }

  assert.deepEqual(await collect("ollama", new AbortController().signal, "Perfil de Ollama"), ["Ollama"])
  assert.deepEqual(await collect("openai", new AbortController().signal, "Perfil de ChatGPT"), ["ChatGPT"])
  assert.deepEqual(await collect("mistral", new AbortController().signal, "Perfil de Mistral"), ["Mistral"])
})

test("limita a cinco líneas sin perder texto, incluso con CRLF entre fragmentos", async () => {
  for (const provider of ["ollama", "openai", "mistral"]) {
    const chunks = ["Una\r\nDos\r\nTres\r\nCuatro\r\nCinco\r", "\nSeis\nSiete"]
    globalThis.fetch = async () => provider === "ollama"
      ? responseInChunks(chunks.map((content) => JSON.stringify({ message: { content } })).join("\n") + '\n{"done":true}\n')
      : responseInChunks(chunks.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join("") + "data: [DONE]\n\n")
    assert.equal((await collect(provider)).join(""), "Una\r\nDos\r\nTres\r\nCuatro\r\nCinco Seis Siete")
  }
})

test("avisa si los flujos terminan prematuramente o el servidor devuelve un error", async () => {
  globalThis.fetch = async () => responseInChunks('{"message":{"content":"incompleto"}}\n')
  await assert.rejects(collect("ollama"), /interrumpió/)
  globalThis.fetch = async () => responseInChunks('data: {"choices":[{"delta":{"content":"incompleto"}}]}\n\n')
  await assert.rejects(collect("openai"), /interrumpió/)
  globalThis.fetch = async () => responseInChunks('data: {"choices":[{"delta":{"content":"incompleto"}}]}\n\n')
  await assert.rejects(collect("mistral"), /interrumpió/)
  globalThis.fetch = async () => Response.json({ error: "modelo no encontrado" }, { status: 404 })
  await assert.rejects(collect("ollama"), /modelo no encontrado/)
  globalThis.fetch = async () => new Response("servicio no disponible", { status: 503 })
  await assert.rejects(collect("openai"), /HTTP 503/)
  globalThis.fetch = async () => new Response("servicio no disponible", { status: 503 })
  await assert.rejects(collect("mistral"), /HTTP 503/)
  globalThis.fetch = async () => { throw new TypeError("fetch failed") }
  await assert.rejects(collect("ollama"), /OLLAMA_ORIGINS/)
  await assert.rejects(collect("openai"), /endpoint \/api\/openai/)
  await assert.rejects(collect("mistral"), /endpoint \/api\/mistral/)
})

test("falla explícitamente si la conexión o el flujo se quedan inactivos", async () => {
  const originalSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (callback, _delay, ...args) => originalSetTimeout(callback, 0, ...args)

  try {
    globalThis.fetch = async () => new Response(new ReadableStream({
      pull() {
        return new Promise(() => {})
      },
    }))
    await assert.rejects(collect("ollama"), /no envió datos durante 120 segundos/)

    globalThis.fetch = (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })
    })
    await assert.rejects(collect("openai"), /no respondió en 30 segundos/)
    await assert.rejects(collect("mistral"), /no respondió en 30 segundos/)
  } finally {
    globalThis.setTimeout = originalSetTimeout
  }
})

test("da a Ollama más tiempo para iniciar y mantiene timeout corto para OpenAI y Mistral", async () => {
  const originalSetTimeout = globalThis.setTimeout
  const delays = []
  globalThis.setTimeout = (callback, delay, ...args) => {
    delays.push(delay)
    return originalSetTimeout(callback, 0, ...args)
  }
  globalThis.fetch = (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })
  })

  try {
    await assert.rejects(collect("ollama"), /Ollama no empezó a responder en 180 segundos/)
    await assert.rejects(collect("openai"), /no respondió en 30 segundos/)
    await assert.rejects(collect("mistral"), /no respondió en 30 segundos/)
    assert.deepEqual(delays, [180_000, 30_000, 30_000])
  } finally {
    globalThis.setTimeout = originalSetTimeout
  }
})

test("propaga la cancelación en lugar de tratarla como un error de conexión", async () => {
  const controller = new AbortController()
  controller.abort()
  globalThis.fetch = async (_url, options) => {
    options.signal.throwIfAborted()
  }
  await assert.rejects(collect("ollama", controller.signal), { name: "AbortError" })
})

test("rechaza preguntas y mensajes inválidos antes de llamar al proveedor", async () => {
  const { POST } = await import("../app/api/debate/turn/route.ts")
  const originalKey = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = "test-key"
  let providerCalls = 0
  globalThis.fetch = async () => {
    providerCalls++
    throw new Error("No se esperaba llamar al proveedor.")
  }
  const valid = {
    modelo: "openai",
    personalidad: "analitica",
    personality: "Perfil",
    messages: [{ role: "user", content: "Tema" }],
  }
  const invalidBodies = [
    valid,
    { ...valid, question: "" },
    { ...valid, question: "  " },
    { ...valid, question: "Tema", personalidad: "desconocida" },
    { ...valid, question: "Tema", modelo: "desconocido" },
    { ...valid, question: "Tema", messages: [] },
    { ...valid, question: "Tema", messages: [{ role: "user", content: "" }] },
    { ...valid, question: "Tema", messages: [{ role: "user", content: "  " }] },
    { ...valid, question: "Tema", messages: [{ role: "user", content: "Tema" }, { role: "desconocido", content: "Mensaje" }] },
    { ...valid, question: "Tema", messages: [{ role: "assistant", content: "Sin pregunta" }] },
  ]

  try {
    for (const body of invalidBodies) {
      const response = await POST(new Request("http://localhost/api/debate/turn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }))
      assert.equal(response.status, 400)
    }
    assert.equal(providerCalls, 0)
  } finally {
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = originalKey
  }
})

test("registra un tema vacío como rechazo sin llamar a un modelo", async () => {
  const { POST } = await import("../app/api/debate/turn/route.ts")
  const originalInfo = console.info
  const records = []
  console.info = (line) => records.push(JSON.parse(line))
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    throw new Error("No se esperaba llamar al modelo.")
  }
  try {
    for (const question of ["", "  "]) {
      const response = await POST(new Request("http://localhost/api/debate/turn", {
        method: "POST", body: JSON.stringify({ question }),
      }))
      assert.equal(response.status, 400)
      assert.match((await response.json()).error, /Introduce un tema/)
    }
    assert.equal(calls, 0)
    assert.equal(records.length, 2)
    for (const record of records) {
      assert.equal(record.evento, "rechazo")
      assert.equal(record.motivo, "tema_vacio")
      assert.equal(record.estadoHttp, 400)
      assert.equal("proveedor" in record, false)
      assert.equal("question" in record, false)
    }
  } finally {
    console.info = originalInfo
  }
})

test("identifica el proveedor, sus errores HTTP y los tiempos de espera", async () => {
  const { POST } = await import("../app/api/debate/turn/route.ts")
  const originalOpenAIKey = process.env.OPENAI_API_KEY
  const originalMistralKey = process.env.MISTRAL_API_KEY
  const originalError = console.error
  process.env.OPENAI_API_KEY = "test-key"
  process.env.MISTRAL_API_KEY = "test-key"
  console.error = () => {}
  try {
    for (const [modelo, name] of [["openai", "OpenAI"], ["mistral", "Mistral"]]) {
      const request = () => new Request("http://localhost/api/debate/turn", {
        method: "POST",
        body: JSON.stringify({
          modelo, personalidad: "analitica", question: "Tema", personality: "Perfil",
          messages: [{ role: "user", content: "Tema" }],
        }),
      })
      globalThis.fetch = async () => Response.json({ error: { message: "Cuota agotada" } }, { status: 429 })
      let response = await POST(request())
      assert.equal(response.status, 502)
      assert.match((await response.json()).error, new RegExp(`${name}.*HTTP 429.*Cuota agotada`))

      globalThis.fetch = async () => new Response("No disponible", { status: 503 })
      response = await POST(request())
      assert.equal(response.status, 502)
      assert.match((await response.json()).error, new RegExp(`${name}.*HTTP 503.*JSON`))

      globalThis.fetch = async () => Response.json({ error: { message: "Demasiado lento" } }, { status: 504 })
      response = await POST(request())
      assert.equal(response.status, 504)
      assert.match((await response.json()).error, new RegExp(`${name}.*tiempo de espera.*HTTP 504`))

      globalThis.fetch = async () => { throw new TypeError("fetch failed", { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } }) }
      response = await POST(request())
      assert.equal(response.status, 504)
      assert.match((await response.json()).error, new RegExp(`${name}.*tiempo de espera`))

      globalThis.fetch = async () => responseInChunks('data: {"choices":[{"delta":{"content":"no es JSON"}}]}\n\ndata: [DONE]\n\n')
      response = await POST(request())
      assert.match(await response.text(), new RegExp(`Error en el turno de ${name}.*JSON`))
    }
  } finally {
    console.error = originalError
    if (originalOpenAIKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = originalOpenAIKey
    if (originalMistralKey === undefined) delete process.env.MISTRAL_API_KEY
    else process.env.MISTRAL_API_KEY = originalMistralKey
  }
})

test("identifica el turno si el endpoint de debate agota el tiempo", async () => {
  const originalSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (callback, _delay, ...args) => originalSetTimeout(callback, 0, ...args)
  globalThis.fetch = (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })
  })
  try {
    for (const [modelo, name] of [["openai", "OpenAI"], ["mistral", "Mistral"]]) {
      const run = async () => {
        for await (const event of streamDebateTurn(
          modelo, "analitica", "Tema", [{ role: "user", content: "Tema" }], "Perfil", new AbortController().signal
        )) void event
      }
      await assert.rejects(run, new RegExp(`no respondió en 30 segundos.*${name}`))
    }
  } finally {
    globalThis.setTimeout = originalSetTimeout
  }
})

test("cada proveedor transmite texto fragmentado y el servidor atribuye el turno configurado", async () => {
  const { POST } = await import("../app/api/debate/turn/route.ts")
  const originalOpenAIKey = process.env.OPENAI_API_KEY
  const originalMistralKey = process.env.MISTRAL_API_KEY
  process.env.OPENAI_API_KEY = "test-key"
  process.env.MISTRAL_API_KEY = "test-key"
  try {
    for (const [modelo, personalidad, expresion] of [
      ["openai", "analitica", "affirm"],
      ["mistral", "esceptica", "wary"],
      ["openai", "creativa", "desconocida"],
      ["mistral", "empatica", undefined],
    ]) {
      const texto = 'Primera "idea" 😀\r\nDos\r\nTres\r\nCuatro\r\nCinco\r\nSeis\\final'
      const content = JSON.stringify({ texto, expresion, modelo: "falso", personalidad: "falsa" })
        .replace("😀", "\\ud83d\\ude00")
      globalThis.fetch = async (url, options) => {
        if (url === "/api/debate/turn") {
          assert.equal(JSON.parse(options.body).question, "Tema")
          return POST(new Request("http://localhost/api/debate/turn", options))
        }
        assert.equal(url, modelo === "openai"
          ? "https://api.openai.com/v1/chat/completions"
          : "https://api.mistral.ai/v1/chat/completions")
        const body = JSON.parse(options.body)
        assert.deepEqual(body.response_format, { type: "json_object" })
        assert.match(body.messages[0].content, /Perfil personalizado/)
        assert.match(body.messages[0].content, /expresion/)
        assert.match(body.messages[0].content, /wary/)
        const events = Array.from(content, (character) =>
          `data: ${JSON.stringify({ choices: [{ delta: { content: character } }] })}\r\n\r\n`
        ).join("") + "data: [DONE]\r\n\r\n"
        return responseInChunks(events)
      }

      const events = []
      for await (const event of streamDebateTurn(
        modelo, personalidad, "Tema", [{ role: "user", content: "Tema" }], "Perfil personalizado", new AbortController().signal
      )) events.push(event)
      const expected = 'Primera "idea" 😀\r\nDos\r\nTres\r\nCuatro\r\nCinco Seis\\final'
      assert.equal(events.filter((event) => event.tipo === "texto").map((event) => event.texto).join(""), expected)
      assert.deepEqual(events.at(-1), {
        tipo: "turno",
        turno: { modelo, personalidad, texto: expected, expresion: expresion === "affirm" || expresion === "wary" ? expresion : "idle" },
      })
    }
  } finally {
    if (originalOpenAIKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = originalOpenAIKey
    if (originalMistralKey === undefined) delete process.env.MISTRAL_API_KEY
    else process.env.MISTRAL_API_KEY = originalMistralKey
  }
})

test("transmite la respuesta antes de finalizar y admite texto después de la expresión", async () => {
  const { POST } = await import("../app/api/debate/turn/route.ts")
  const originalKey = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = "test-key"
  let upstream
  const encoder = new TextEncoder()
  const frame = (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) {
      upstream = controller
      controller.enqueue(encoder.encode(frame('{"texto":"Hola')))
    },
  }))
  const request = () => new Request("http://localhost/api/debate/turn", {
    method: "POST",
    body: JSON.stringify({ modelo: "openai", personalidad: "analitica", question: "Tema", personality: "Perfil", messages: [{ role: "user", content: "Tema" }] }),
  })
  try {
    const response = await POST(request())
    const reader = response.body.getReader()
    const first = await reader.read()
    assert.match(new TextDecoder().decode(first.value), /"tipo":"texto","texto":"Hola"/)
    upstream.enqueue(encoder.encode(frame(' mundo","expresion":"think"}') + "data: [DONE]\n\n"))
    upstream.close()
    let remaining = ""
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      remaining += new TextDecoder().decode(next.value)
    }
    assert.match(remaining, /"texto":" mundo"/)
    assert.match(remaining, /"expresion":"think"/)

    globalThis.fetch = async () => responseInChunks(frame('{"expresion":"wary","texto":"Respuesta"}') + "data: [DONE]\n\n")
    const other = await POST(request())
    const result = await other.text()
    assert.match(result, /"tipo":"texto","texto":"Respuesta"/)
    assert.match(result, /"expresion":"wary"/)
  } finally {
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = originalKey
  }
})

test("rechaza flujos de turno incompletos o con identidad y texto inconsistentes", async () => {
  const signal = new AbortController().signal
  const messages = [{ role: "user", content: "Tema" }]
  const run = async () => {
    for await (const event of streamDebateTurn("openai", "analitica", "Tema", messages, "Perfil", signal)) void event
  }
  for (const body of [
    'data: {"tipo":"texto","texto":"Hola"}\n\n',
    'data: {"tipo":"texto","texto":"Hola"}\n\ndata: {"tipo":"turno","turno":{"modelo":"mistral","personalidad":"analitica","texto":"Hola","expresion":"wary"}}\n\n',
    'data: {"tipo":"texto","texto":"Hola"}\n\ndata: {"tipo":"turno","turno":{"modelo":"openai","personalidad":"analitica","texto":"Otro","expresion":"wary"}}\n\n',
    'data: {"tipo":"texto","texto":"Hola"}\n\ndata: {"tipo":"turno","turno":{"modelo":"openai","personalidad":"analitica","texto":"Hola","expresion":"wary"}}\n\ndata: {"tipo":"texto","texto":"Extra"}\n\n',
    'data: {"tipo":"error","error":"Fallo del proveedor"}\n\n',
  ]) {
    globalThis.fetch = async () => responseInChunks(body)
    await assert.rejects(run)
  }
})

test("el servidor informa de JSON inválido y de flujos del proveedor incompletos", async () => {
  const { POST } = await import("../app/api/debate/turn/route.ts")
  const originalKey = process.env.OPENAI_API_KEY
  const originalError = console.error
  process.env.OPENAI_API_KEY = "test-key"
  console.error = () => {}
  const request = () => new Request("http://localhost/api/debate/turn", {
    method: "POST",
    body: JSON.stringify({ modelo: "openai", personalidad: "analitica", question: "Tema", personality: "Perfil", messages: [{ role: "user", content: "Tema" }] }),
  })
  try {
    for (const response of [
      'data: {"choices":[{"delta":{"content":"no es JSON"}}]}\n\ndata: [DONE]\n\n',
      'data: {"choices":[{"delta":{"content":"{\\"texto\\":\\"Hola\\"}"}}]}\n\n',
    ]) {
      globalThis.fetch = async () => responseInChunks(response)
      const body = await (await POST(request())).text()
      assert.match(body, /"tipo":"error"/)
      assert.doesNotMatch(body, /"tipo":"turno"/)
    }
  } finally {
    console.error = originalError
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = originalKey
  }
})

test("registra los proveedores y la moderación sin credenciales ni contenido", async () => {
  const { POST: turn } = await import("../app/api/debate/turn/route.ts")
  const { GET: check, POST: moderate } = await import("../app/api/debate/moderator/route.ts")
  const originalInfo = console.info
  const originalError = console.error
  const originalOpenAI = process.env.OPENAI_API_KEY
  const originalMistral = process.env.MISTRAL_API_KEY
  const logs = []
  console.info = (...args) => logs.push(args.join(" "))
  console.error = (...args) => logs.push(args.join(" "))
  process.env.OPENAI_API_KEY = "clave-secreta-prueba"
  process.env.MISTRAL_API_KEY = "clave-secreta-prueba"
  const secretText = "contenido-privado-prueba"
  const transcript = [
    { role: "user", content: secretText },
    { role: "assistant", provider: "openai", content: secretText },
    { role: "assistant", provider: "mistral", content: secretText },
  ]
  try {
    globalThis.fetch = async (url) => {
      if (url.endsWith("/api/show")) return Response.json({})
      if (url.includes("api.openai.com")) {
        const content = JSON.stringify({ texto: secretText, expresion: "idle" })
        return responseInChunks(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`)
      }
      if (url.includes("api.mistral.ai")) throw new TypeError("clave-secreta-prueba")
      if (url.endsWith("/api/generate")) return Response.json({ response: JSON.stringify({
        agreements: [], disagreements: [], openQuestion: secretText, texto: secretText, expresion: "idle",
      }) })
      throw new Error("URL inesperada")
    }

    const checked = await check(new Request("http://localhost/api/debate/moderator"))
    const { debateId } = await checked.json()
    const headers = { "Content-Type": "application/json", "X-Debate-Id": debateId }
    const requestTurn = (modelo) => new Request("http://localhost/api/debate/turn", {
      method: "POST", headers,
      body: JSON.stringify({ modelo, personalidad: "analitica", question: secretText, personality: secretText, messages: [transcript[0]] }),
    })
    assert.match(await (await turn(requestTurn("openai"))).text(), /"tipo":"turno"/)
    assert.equal((await turn(requestTurn("mistral"))).status, 502)
    const response = await moderate(new Request("http://localhost/api/debate/moderator", {
      method: "POST", headers, body: JSON.stringify({ messages: transcript }),
    }))
    assert.equal(response.status, 200)

    const records = logs.filter((line) => line.startsWith("{")).map((line) => JSON.parse(line))
    assert.equal(records.length, 8)
    assert.ok(records.every((record) => record.debateId === debateId))
    for (const [provider, operation, result] of [
      ["deepseek", "comprobacion", "completado"],
      ["openai", "turno", "completado"],
      ["mistral", "turno", "error"],
      ["deepseek", "moderacion", "completado"],
    ]) {
      const entries = records.filter((record) => record.proveedor === provider && record.operacion === operation)
      assert.equal(entries.length, 2)
      assert.equal(entries[0].evento, "inicio")
      assert.equal(entries[1].resultado, result)
      assert.equal(entries[0].callId, entries[1].callId)
    }
    assert.doesNotMatch(logs.join("\n"), /clave-secreta-prueba|contenido-privado-prueba/)
  } finally {
    console.info = originalInfo
    console.error = originalError
    if (originalOpenAI === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = originalOpenAI
    if (originalMistral === undefined) delete process.env.MISTRAL_API_KEY
    else process.env.MISTRAL_API_KEY = originalMistral
  }
})

test("registra la cancelación una sola vez y rechaza identificadores no válidos", async () => {
  const { POST } = await import("../app/api/debate/turn/route.ts")
  const originalInfo = console.info
  const originalKey = process.env.OPENAI_API_KEY
  const logs = []
  console.info = (line) => logs.push(JSON.parse(line))
  process.env.OPENAI_API_KEY = "test-key"
  try {
    globalThis.fetch = async (_url, options) => new Response(new ReadableStream({
      start(controller) {
        options.signal.addEventListener("abort", () => controller.close(), { once: true })
      },
    }))
    const response = await POST(new Request("http://localhost/api/debate/turn", {
      method: "POST",
      headers: { "X-Debate-Id": "identificador-privado-no-valido" },
      body: JSON.stringify({
        modelo: "openai", personalidad: "analitica", question: "Tema",
        personality: "Perfil", messages: [{ role: "user", content: "Tema" }],
      }),
    }))
    await response.body.cancel()
    assert.equal(logs.length, 2)
    assert.equal(logs[1].resultado, "cancelado")
    assert.equal(logs[0].debateId, logs[1].debateId)
    assert.match(logs[0].debateId, /^[0-9a-f-]{36}$/)
    assert.doesNotMatch(JSON.stringify(logs), /identificador-privado-no-valido/)
  } finally {
    console.info = originalInfo
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = originalKey
  }
})

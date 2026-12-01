# Debate entre Ollama y ChatGPT

## Chat con Ollama

La página llama directamente desde el navegador a Ollama en
`http://localhost:11434/api/chat` y muestra su respuesta en streaming. Instala
e inicia Ollama en el equipo donde se abre la página e instala el modelo:

```powershell
ollama pull deepseek-r1:8b
```

Opcionalmente, configura `NEXT_PUBLIC_OLLAMA_URL` y
`NEXT_PUBLIC_OLLAMA_MODEL`. Por defecto son `http://localhost:11434` y
`deepseek-r1:8b`. En Vercel, estas variables se incorporan al código del
navegador durante la compilación: vuelve a desplegar tras modificarlas y no
incluyas secretos en ellas.

OpenAI y el árbitro Mistral siguen llamándose desde rutas del servidor. Configura
`OPENAI_API_KEY` y `MISTRAL_API_KEY` como variables de entorno del servidor en
Vercel y vuelve a desplegar. No uses el prefijo `NEXT_PUBLIC_` para las claves.
En desarrollo local, configúralas en `.env.local`. Las personalidades
predeterminadas se pueden modificar por separado en `lib/personalities.ts`.

### Permitir el origen de Vercel en Ollama (Windows)

La ruta de API de Vercel se ejecuta en Vercel, por lo que su `localhost` no es tu
ordenador. El navegador, en cambio, accede al Ollama del equipo del visitante.
Para autorizar tu web:

1. Copia el origen exacto de tu despliegue, por ejemplo
   `https://mi-proyecto.vercel.app`, sin barra final ni rutas.
2. Sal de Ollama desde el icono de la bandeja de Windows.
3. En «Editar las variables de entorno de la cuenta», crea o edita
   `OLLAMA_ORIGINS` con ese origen. Si ya hay otros orígenes necesarios,
   consérvalos separados por comas. Evita `*`: permitiría a cualquier web
   solicitar acceso a tu Ollama.
4. Inicia Ollama de nuevo desde el menú Inicio y comprueba que el modelo esté
   instalado con `ollama list`.
5. En PowerShell, sustituye el origen de ejemplo y comprueba la preflight CORS:

```powershell
curl.exe -i -X OPTIONS http://localhost:11434/api/chat `
  -H "Origin: https://mi-proyecto.vercel.app" `
  -H "Access-Control-Request-Method: POST" `
  -H "Access-Control-Request-Headers: content-type"
```

La respuesta debe permitir `POST` y contener `Access-Control-Allow-Origin` con
el origen de la web. `curl` no aplica las restricciones del navegador: también
hay que probar la página real y conceder el permiso de acceso a la red local o
loopback si el navegador lo solicita. Para otro dominio o una URL de vista
previa distinta, añade ese origen concreto. No es necesario exponer Ollama en
la red ni modificar `OLLAMA_HOST`.

### Limitaciones

- Cada visitante necesita Ollama y el modelo instalados en su propio equipo:
  `localhost` no apunta al ordenador del propietario de la web.
- Chrome y otros navegadores compatibles pueden pedir permiso para acceder a
  loopback; el comportamiento de Firefox y Safari depende de su versión y sus
  políticas de red local y contenido mixto. Una respuesta correcta de `curl`
  no garantiza compatibilidad.
- La URL, el nombre del modelo, la personalidad de Ollama y el texto enviado a
  Ollama son visibles en el navegador. Las conversaciones se envían también a
  OpenAI y Mistral para generar y juzgar el debate; sus claves permanecen en el
  servidor. Las rutas públicas de OpenAI y Mistral pueden generar costes si
  terceros las usan; protege el despliegue antes de hacerlo público.
- Si quieres que todos usen tu mismo Ollama sin instalarlo, necesitas un
  servicio accesible desde el servidor, con HTTPS, autenticación, límites y
  controles de acceso, o un proveedor alojado. No expongas directamente el
  puerto de Ollama sin protección.

## Debate entre Ollama y ChatGPT

Escribe un tema para debatir y ambas IA responden por turnos durante 5 turnos totales con respuestas breves.
Al finalizar, Mistral evalúa el debate, declara un ganador o empate y puede añadir una intervención breve si considera necesaria una corrección o aclaración importante.
Requiere `OPENAI_API_KEY` y `MISTRAL_API_KEY` configurados en `.env.local`.

La ruta anterior `POST /api/debate` acepta una pregunta y las personalidades de
los dos participantes como texto, pero ejecuta Ollama desde el servidor. Usa
las rutas internas de Next.js en el puerto 3000 y requiere Ollama en ese mismo
equipo; no conecta con el ordenador del visitante en Vercel. Para esta ruta
antigua, `OLLAMA_MODEL` selecciona el modelo del servidor (por defecto
`llama3.2`), independientemente de `NEXT_PUBLIC_OLLAMA_MODEL`:

```json
{
  "question": "¿Debe ampliarse el transporte público?",
  "personalities": {
    "ollama": "Defiende la inversión pública y responde brevemente.",
    "openai": "Analiza los costes y responde brevemente."
  }
}
```

La respuesta mantiene el formato `{"debate":[...]}`. Las personalidades son
opcionales; si se omiten, se usan las predeterminadas. Sigue admitiéndose el
formato anterior `{"messages":[{"role":"user","content":"..."}]}` en lugar de
`question`. No se pueden enviar ambos campos a la vez. Si se proporciona
`personalities`, deben incluirse textos no vacíos para `ollama` y `openai`.
Mistral conserva su papel de árbitro neutral.

## Endpoint de OpenAI

Añade tu clave al archivo `.env.local` (sin compartirla) y reinicia Next.js:

```env
OPENAI_API_KEY=tu_clave
OPENAI_MODEL=gpt-4o-mini
```

`OPENAI_MODEL` es opcional; por defecto se usa `gpt-4o-mini`. Envía una
petición `POST /api/openai` con `{"messages":[{"role":"user","content":"Hola"}]}`.
Devuelve `{"message":"..."}`. Si se añade `"stream": true`, devuelve eventos
SSE y la página los muestra progresivamente.

This is a Next.js template with shadcn/ui.

## Adding components

To add components to your app, run the following command:

```bash
npx shadcn@latest add button
```

This will place the ui components in the `components` directory.

## Using components

To use the components in your app, import them as follows:

```tsx
import { Button } from "@/components/ui/button";
```

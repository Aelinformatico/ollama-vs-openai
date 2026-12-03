# Debate entre OpenAI y Mistral

## Ollama para la moderación

La tarjeta principal usa OpenAI y Mistral como participantes; sus claves se
mantienen en el servidor. Configura `OPENAI_API_KEY` y `MISTRAL_API_KEY` en
`.env.local` para desarrollo o como variables de entorno del servidor en
Vercel. No uses el prefijo `NEXT_PUBLIC_` para las claves.

DeepSeek modera el debate mediante Ollama en el equipo donde se ejecuta el
servidor de Next.js. Instala Ollama allí, ejecútalo y descarga el modelo con
`ollama pull deepseek-r1:1.5b`. El servidor comprueba la conexión y el modelo
antes de iniciar las intervenciones.

### Limitaciones

- `127.0.0.1` apunta al servidor, no al ordenador del visitante. En Vercel no
  apunta tampoco al ordenador del propietario: esta configuración requiere
  Ollama en el mismo entorno del servidor y no funciona con Ollama instalado
  solamente en el ordenador del usuario.
- Las intervenciones se envían a OpenAI y Mistral y la transcripción completa
  se envía al servidor para su moderación. Las claves permanecen en el servidor.
  Las rutas públicas de ambos proveedores pueden generar costes si terceros las
  usan; protege el despliegue antes de hacerlo público.

## Debate entre OpenAI y Mistral

El fondo utiliza el vídeo `public/fondo.mp4`, en bucle y sin sonido. Si el
usuario prefiere reducir el movimiento, se muestra el fondo estático.

Escribe un tema para debatir y OpenAI y Mistral responden por turnos durante
5 turnos totales.
Cada respuesta debe tener como máximo cinco líneas de texto separadas por saltos
de línea. Si un modelo añade más, los saltos sobrantes se sustituyen por
espacios, sin eliminar texto; el debate continúa con ese mismo contenido. Los
saltos de línea visuales por el ancho de la pantalla no cuentan para este límite.
Cada turno posterior incluye explícitamente la intervención anterior para que el participante pueda responder a sus argumentos.
Cada petición a `POST /api/debate/turn` incluye la pregunta original, el modelo,
el perfil seleccionado y el historial. El servidor rechaza preguntas vacías, historiales vacíos o sin mensaje del
usuario, mensajes sin contenido o con roles desconocidos, y modelos o perfiles
desconocidos antes de llamar a OpenAI o Mistral.
Si se envía un tema vacío, la interfaz muestra un error sin hacer ninguna
petición. El servidor también rechaza y registra las peticiones directas con
un tema vacío, sin registrar su contenido ni consultar a ningún modelo.
Si falla un proveedor, su turno indica cuál ha fallado y muestra el error o el
tiempo de espera. Si falla la comprobación o la moderación con Ollama, se
identifica esa fase y se muestra el error sin inventar una conclusión.
Si falla la moderación después de los cinco turnos, «Reintentar síntesis» vuelve
a consultar únicamente a DeepSeek con la transcripción existente, sin repetir
las llamadas a OpenAI o Mistral. El error de repetición de tokens significa que
Ollama detuvo la generación; un reintento no garantiza que el modelo lo resuelva.
Al finalizar, el navegador envía la transcripción completa a
`POST /api/debate/moderator`. El servidor la envía a Ollama y valida la
respuesta de DeepSeek.
El servidor escribe en su consola registros JSON de inicio y fin para la
comprobación de Ollama, cada turno de OpenAI o Mistral y la moderación de
DeepSeek. `debateId` relaciona las operaciones del debate y `callId` identifica
cada una; el registro final indica resultado, duración y, si corresponde, el
estado HTTP devuelto por la ruta del proveedor. No se registran claves,
cabeceras, preguntas, transcripciones ni detalles de los errores en estos
registros. Las llamadas directas a estas rutas sin identificador reciben uno
generado por el servidor y no quedan agrupadas automáticamente. Los registros
aparecen en la terminal de Next.js o en los logs del alojamiento; su retención
depende del entorno.
La moderadora muestra los acuerdos, los
desacuerdos y una cuestión abierta; si no identifica acuerdos o desacuerdos,
lo indica sin inventarlos. La conclusión aparece debajo de todos los turnos.
Tres avatares BoopFace de distintos colores representan a OpenAI, Mistral y
DeepSeek, identificada como moderadora. Los avatares se animan mientras esperan
y responden; después reproducen la expresión elegida por el modelo para cada
intervención. La personalidad y la expresión son independientes.
Cada intervención y la conclusión llevan el nombre y el color del avatar correspondiente.
La tarjeta permite editar las personalidades de OpenAI y Mistral y consultar el
tema, las intervenciones y la conclusión de la moderadora. Los botones
«Anterior» y «Siguiente» recorren los turnos recibidos; los filtros permiten
mostrar los de cada participante y ocultar o mostrar la conclusión de DeepSeek.
El contador refleja solo los turnos recibidos que coinciden con los filtros.
La transcripción y los controles son accesibles con el teclado: usa Tab para
desplazarte entre ellos y Enter o Espacio para activar los botones.

La llamada a Ollama se hace desde el **servidor**, a
`http://127.0.0.1:11434`, y usa `deepseek-r1:1.5b` por defecto para reducir
el tiempo y la memoria necesarios. Instálalo en el equipo del servidor:

```powershell
ollama pull deepseek-r1:1.5b
```

El modelo más pequeño puede ser menos preciso. Opcionalmente,
`OLLAMA_MODERATOR_MODEL` selecciona otro modelo instalado en ese Ollama.
Para Vercel, define `OLLAMA_BASE_URL` (por ejemplo `https://ollama.com` para
Ollama Cloud o la URL pública de tu servidor Ollama), `OLLAMA_API_KEY` si
requiere autenticación y `OLLAMA_MODERATOR_MODEL` con un modelo disponible
allí (por ejemplo `deepseek-v3.1:671b-cloud`). Sin `OLLAMA_BASE_URL` se usa
`http://127.0.0.1:11434`. También se aceptan `OLLAMA_URL` y `OLLAMA_MODEL`
como alias. Tras cambiar variables, vuelve a desplegar.
El servidor usa `/api/generate` con salida JSON estructurada y solicita
desactivar el razonamiento para evitar demoras innecesarias.
El modelo y Ollama deben estar disponibles en el equipo del servidor. La
generación de la moderación no tiene límite de tiempo en la aplicación ni en
su cliente HTTP, aunque el servidor o el servicio de alojamiento pueden
imponer sus propios límites. El servidor requiere Node.js 20.18.1 o posterior.

Para comprobarlo, reinicia Next.js, abre las herramientas del navegador en
«Red» y completa un debate. En la petición `POST /api/debate/moderator`,
«Carga útil» contiene `messages` con la transcripción; una respuesta correcta contiene
`moderation` con `agreements`, `disagreements` y
`openQuestion`, además de `turno` con `modelo`, `personalidad`, `texto` y
`expresion` para la conclusión de DeepSeek. La respuesta incluye también
`turnos`, una lista ordenada de las intervenciones del debate con `modelo` y
`texto`, separada de la conclusión de la moderadora.
Por ejemplo:

```json
{
  "moderation": {
    "agreements": ["Ambos reconocen beneficios."],
    "disagreements": ["Difieren sobre el coste."],
    "openQuestion": "¿Cómo se financiaría?"
  },
  "turno": { "modelo": "deepseek", "personalidad": "moderadora", "texto": "Hay puntos en común y diferencias.", "expresion": "ponder" },
  "turnos": [
    { "modelo": "openai", "texto": "La propuesta tiene beneficios." },
    { "modelo": "mistral", "texto": "El coste debe evaluarse." }
  ]
}
```

Las llamadas a `/api/show` y `/api/generate` se realizan desde
el servidor al Ollama local. No compartas la transcripción si contiene
información privada.

OpenAI y Mistral tienen selectores de personalidad independientes con seis
opciones: analítica, escéptica, pragmática, creativa, empática y estratega. Al
seleccionar una se muestra su descripción breve y se actualizan las
instrucciones del participante; estas también se pueden editar.
Las respuestas muestran como máximo cinco líneas hasta pulsar «Ver más»; el
contenido completo sigue formando parte del contexto y de la transcripción.
Requiere `OPENAI_API_KEY` y `MISTRAL_API_KEY` configurados en `.env.local`.

### Expresiones de BoopFace

Cada participante devuelve JSON con `texto` y `expresion`. El servidor añade
`modelo` y la `personalidad` seleccionada, y valida la expresión. La moderadora
devuelve también su conclusión y expresión junto a los acuerdos y desacuerdos.
Si falta la expresión o no es válida, se conserva el texto y se usa `idle`.
Ejemplo de turno:

```json
{
  "modelo": "mistral",
  "personalidad": "esceptica",
  "texto": "¿Qué evidencias respaldan la propuesta?",
  "expresion": "wary"
}
```

Los 28 estados disponibles para los tres avatares son:

| Estado | Valor | Estado | Valor |
| --- | --- | --- | --- |
| Reposo | `idle` | Aburrido | `bored` |
| Espera · giro | `waiting-spin` | Espera · vuelta | `waiting-wrap` |
| Espera · ola | `waiting-wave` | Escribiendo | `input` |
| Asentir | `affirm` | Éxito | `success` |
| Fallo | `failure` | Recelo | `wary` |
| Inspeccionar | `inspect` | Observar | `observe` |
| Pensar | `think` | Reflexionar | `ponder` |
| Reverencia | `bow` | Enfadado | `angry` |
| Rechazar | `refuse` | Negar | `shake` |
| Sorpresa | `surprise` | Amor | `love` |
| Guiño | `wink` | Presumido | `smug` |
| Rebotar | `bounce` | Rebotar presumido | `smug-bounce` |
| Mareado | `dizzy` | Aleatorio | `random` |
| Dormir | `sleep` | Despertar | `wake` |

Al llegar un turno se reproduce su expresión y, al navegar por los turnos, se
reproduce la del turno visible. Para
comprobar todos los estados sin llamar a los modelos, pulsa «Probar los 28
estados de BoopFace». El ejemplo reparte los turnos entre los tres avatares y
permite reproducir cada uno directamente. La tabla de estados se puede
desplazar para consultar la lista completa. Para observar `wake`, reproduce
antes `sleep` en DeepSeek y espera a que se duerma. Los estados de espera y
`input` permanecen activos hasta que otra acción los sustituye.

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

La respuesta JSON incluye los turnos y el veredicto de Mistral en `debate`,
con `role`, `provider` para cada asistente generado y `content`. La síntesis
de DeepSeek aparece por separado en `moderation`:

```json
{
  "debate": [
    { "role": "user", "content": "¿Debe ampliarse el transporte público?" },
    { "role": "assistant", "provider": "ollama", "content": "[Ollama] Primer argumento." },
    { "role": "assistant", "provider": "openai", "content": "[ChatGPT] Respuesta." },
    { "role": "assistant", "provider": "ollama", "content": "[Ollama] Réplica." },
    { "role": "assistant", "provider": "openai", "content": "[ChatGPT] Segunda respuesta." },
    { "role": "assistant", "provider": "ollama", "content": "[Ollama] Argumento final." },
    { "role": "assistant", "provider": "mistral", "content": "[Mistral] Ganador: Empate." }
  ],
  "moderation": {
    "agreements": ["El transporte público aporta beneficios."],
    "disagreements": ["Difieren sobre las prioridades de inversión."],
    "openQuestion": "¿Cómo se financiaría la ampliación?"
  }
}
```

La síntesis se obtiene de las intervenciones, sin incluir el veredicto. Si
falla la moderación, el endpoint devuelve un error y no un resultado completo.
La interfaz con streaming utiliza las rutas por separado; no llama a
`POST /api/debate`.

Las personalidades son opcionales; si se omiten, se usan las predeterminadas. Sigue admitiéndose el
formato anterior `{"messages":[{"role":"user","content":"..."}]}` en lugar de
`question`. No se pueden enviar ambos campos a la vez. Si se proporciona
`personalities`, deben incluirse textos no vacíos para `ollama` y `openai`.
Si el historial de entrada contiene mensajes de asistente sin `provider`, se
mantienen tal como se enviaron y no se atribuyen a un participante.
Esta ruta heredada conserva Mistral como árbitro; la interfaz principal usa
Mistral como participante.

## Endpoint de OpenAI

Añade tu clave al archivo `.env.local` (sin compartirla) y reinicia Next.js:

```env
OPENAI_API_KEY=tu_clave
```

OpenAI está fijado en `gpt-4o-mini`. Mistral usa el valor de `MISTRAL_MODEL`
configurado en `.env.local` o `mistral-small-latest` si no se define. Envía una
petición `POST /api/openai` con `{"messages":[{"role":"user","content":"Hola"}]}`.
Devuelve `{"message":"..."}`. Si se añade `"stream": true`, devuelve eventos
SSE y la página los muestra progresivamente.

## Endpoint de Mistral

La ruta `POST /api/mistral` acepta los mismos campos que la ruta de OpenAI y usa
`MISTRAL_API_KEY` junto con `MISTRAL_MODEL` (por defecto
`mistral-small-latest`). La clave se lee solo en el servidor desde `.env.local`;
no se muestra ni se envía al navegador.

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

# SigoPagando-
Proyecto open source para detectar, gestionar y controlar suscripciones y gastos recurrentes, anticipar próximos cobros y facilitar cancelaciones autorizadas. Recupera el control de tus finanzas con automatización, privacidad y transparencia.

## Arranque de la demo

Desde la raíz del repositorio, con **Node.js 24.16 o posterior de la serie 24**, ejecuta:

```sh
node server.js
```

Abre **[http://localhost:3000](http://localhost:3000)**. Usa ese nombre incluso si el servidor escucha en 127.0.0.1. El control de origen comprueba el nombre exacto. La primera visita crea una cuenta de demostración privada para ese navegador. El panel arranca con una base SQLite vacía, sin instalar paquetes ni configurar claves. Detén el proceso con Ctrl+C.

### Recorrido de aceptación

| Paso | Acción en el panel | Resultado que puedes comprobar |
| --- | --- | --- |
| 1 | Pulsa **Importar 2 copias** | Aparece Luma Studio, CLP 12.990 mensuales, un recibo único y una copia omitida. Volver a importar mantiene una sola suscripción. |
| 2 | Adelanta **+24 h** desde el 10 de enero de 2027 a las 12:00 en Santiago | El 11 a las 12:00 aparece el primer aviso por correo en Actividad. |
| 3 | Abre Actividad, vuelve a Resumen y adelanta **+24 h** | El 12 a las 12:00 aparece el seguimiento por móvil. Leer el aviso conserva el escalamiento. |
| 4 | Pulsa **Cancelar**, selecciona **en una hora** y **éxito**, marca la autorización y confirma | La orden queda autorizada. Puedes revocarla antes de adelantar el reloj. |
| 5 | Pulsa **+1 h** | El panel registra un intento, un comprobante `SIM-…` y el estado **Cancelada**. |
| 6 | En **Ajustes → Reiniciar demo**, confirma e importa otra vez. Autoriza una orden con **fallo** o **pendiente** | Tras **+1 h**, el servicio sigue activo y aparece el aviso de resultado. No se repite la baja. |

Para probar el último aviso, desde el paso 3 omite la decisión y avanza **+24 h** y después **+1 h**. Aparecerá el 13 a las 13:00, dos horas antes del plazo. Para probar las otras respuestas, elige **Mantener** para cerrar ese ciclo o **Recordarme en 2 horas** y avanza **+2 h**. Si solo queda una hora, el panel ofrece otro recordatorio anterior al plazo. El ajuste «Reiniciar demo» conserva tus preferencias. Una ventana privada inicia otra cuenta con los valores por defecto.

El ejemplo contiene fechas y condiciones ficticias. El cobro está fechado el 14 de enero a las 12:00 y el plazo de cancelación el 13 a las 15:00, ambos con desplazamiento −03:00. **Corregir datos** permite editar importe, moneda, frecuencia, próximas fechas, grado de certeza y reconocimiento. El editor acepta instantes ISO con zona, por ejemplo `2027-01-13T15:00:00-03:00`. Una fecha desconocida se puede dejar en blanco.

## Qué ejecuta la aplicación

Un proceso Node sirve la web, la API y dos tareas independientes. SQLite guarda las decisiones y el historial. No hay IA en la ruta de detección, aviso ni cancelación.

| Módulo | Responsabilidad |
| --- | --- |
| `src/mail.js` | Buzones Demo y Gmail, interfaz reservada para Outlook, OAuth y desconexión |
| `src/detect.js` | Reconocimiento de compras recurrentes, extracción conservadora y deduplicación |
| `src/engine.js` | Preferencias, avisos, ciclo, posposición, órdenes y proveedor simulado |
| `src/channels.js` | Cola persistente y entrega por correo o notificación móvil |
| `src/db.js` | Esquema, claves foráneas, transacciones y reloj por cuenta |
| `server.js` y `public/` | API con sesión y comprobaciones de origen, panel y controles de demo |

**Detección.** Una mención explícita de suscripción, frecuencia o próxima renovación identifica el servicio. Dos pagos del mismo origen, plan, importe y moneda en un intervalo compatible también pueden sugerir recurrencia. La proyección utiliza el intervalo observado y aparece como **estimada**. Los pagos aislados sin señal recurrente quedan en observación. La clave de servicio combina dominio remitente y etiqueta de servicio o plan. Un identificador de factura o referencias de contenido/mensaje evitan repetir la evidencia. El detector reconoce texto en español e inglés, códigos monetarios explícitos y formatos acotados. Un signo $ aislado o una fecha ambigua se mantienen desconocidos. «Confirmada» significa que el mensaje o el usuario indicó un instante explícito, no que el emisor haya sido autenticado como proveedor. Las correcciones del ciclo se conservan en los reescaneos.

**Avisos.** El escáner revisa cada minuto si pasaron 24 horas desde el último escaneo exitoso. El planificador de avisos y órdenes corre cada 15 segundos, incluso con el navegador cerrado mientras el servidor esté activo. En demo el tiempo solo avanza mediante los botones. Cada avance evalúa el nuevo instante. El salto directo hasta un plazo vencido registra el vencimiento y evita reproducir avisos históricos como si hubieran llegado a tiempo.

- **Insistente** avisa típicamente 72 h antes del cobro, insiste al día siguiente por el otro canal habilitado y reserva 2 h antes del plazo para el último aviso. Un plazo anterior adelanta la secuencia. Si solo hay un canal habilitado, lo reutiliza. La cuenta personal comienza en modo simple y puede activar el insistente en Ajustes. La demo lo trae activado para probar el recorrido.
- **Selectiva** aplica esa secuencia a servicios marcados como no reconocidos o que llegan al umbral en la misma moneda. **Simple** conserva el aviso inicial. En ambos casos, el panel registra plazos vencidos.
- El horario usa una zona IANA. Las ventanas son diurnas o de día completo. Se anticipan avisos para conservar margen. Un plazo desconocido, un vencimiento, una orden o un recordatorio solicitado pueden generar un aviso urgente. El panel advierte cuando el tiempo disponible es incierto.
- Cada etapa tiene una clave única por servicio y ciclo. Una visita o un gesto sobre una notificación dejan intacta la decisión. Los canales abren el panel privado para responder. «Mantener» se libera cuando llega evidencia de un nuevo ciclo. El planificador no crea ciclos ficticios para rellenar vacíos.

**Órdenes.** Solo una confirmación explícita en el panel puede programar la baja de un servicio concreto en el ciclo visible. La orden queda revocable hasta que el trabajador la toma. Un cambio en las fechas invalida una orden aún programada. El proveedor simulado ejecuta en la misma transacción y confirma una referencia vinculada al servicio y a la orden. Fallo, falta de confirmación o plazo vencido mantienen la suscripción activa. Una orden con intento registrado bloquea nuevos intentos automáticos para ese ciclo. Para servicios importados de Gmail se muestran instrucciones de gestión manual en el sitio o aplicación oficial. Ningún enlace extraído de correo entra en el flujo de ejecución.

## Gmail opcional para una instalación personal

El modo `live` usa la hora real y una cuenta local protegida por clave. El reloj artificial y el proveedor de baja simulado son exclusivos de la demo. Conserva el modo simulado de entrega para probar la importación sin emitir notificaciones externas.

1. En un proyecto de Google Cloud, habilita **Gmail API**, configura la pantalla de consentimiento y, si corresponde, agrega el usuario de prueba. Crea un cliente OAuth de tipo **Aplicación web**.
2. Registra **`http://localhost:3000/oauth/callback`** como URI de redirección exacta. Para un dominio propio usa HTTPS y ajusta `ORIGIN` al mismo origen. Gmail utiliza **`gmail.readonly`**, el alcance de lectura necesario para buscar mensajes y leer su contenido. No solicita envío ni modificación de Gmail. Es un alcance restringido y una distribución pública requiere revisar los requisitos de verificación de Google. [Alcances oficiales](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Flujo web OAuth](https://developers.google.com/identity/protocols/oauth2/web-server).
3. Copia `.env.example` a `.env`. Genera dos valores independientes ejecutando dos veces `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`. Usa uno para `ACCESS_KEY` y el otro para `TOKEN_KEY`. Completa las credenciales OAuth. Guarda el archivo solo en el equipo de la instancia.
4. Con la demo detenida, ejecuta `node --env-file=.env server.js`, abre el panel e ingresa la clave local. En **Ajustes → Conectar Gmail** completa el consentimiento. Usa **Escanear ahora** o espera al escaneo.
5. La primera búsqueda abarca hasta 90 días de mensajes candidatos. Las siguientes incluyen un solapamiento de dos días y paginan resultados. El detector procesa texto plano o el extracto de Gmail cuando no hay texto plano. No sigue URLs, descarga adjuntos ni persiste cuerpos completos. No compartas credenciales personales para ejecutar la suite.

| Variable | Uso |
| --- | --- |
| `APP_MODE` | `demo` por defecto; `live` para una instalación personal |
| `PORT`, `BIND_HOST`, `ORIGIN` | 3000, 127.0.0.1 y http://localhost:3000 por defecto. El origen público debe ser exacto. |
| `DB_PATH` | `data/demo.sqlite` o `data/live.sqlite`. Usa un archivo distinto por modo. |
| `ACCESS_KEY` | Clave de acceso personal de al menos 32 caracteres en modo live |
| `TOKEN_KEY` | 32 bytes en base64 para cifrar credenciales con AES-256-GCM |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Cliente web de Google |
| `DELIVERY_MODE` | `simulado` por defecto; `real` habilita los adaptadores externos solo en modo live |
| `RESEND_API_KEY`, `ALERT_FROM`, `ALERT_TO` | Resend, remitente verificado y destinatario de la única cuenta personal |
| `NTFY_TOPIC`, `NTFY_TOKEN` | Tema privado con control de acceso en ntfy.sh y token autorizado para publicar |

Para la entrega externa, configura el canal elegido en Ajustes. Resend debe aceptar al remitente y el móvil debe estar suscrito al tema privado de ntfy. Los avisos externos usan texto genérico y el origen del panel. Los detalles se consultan con sesión iniciada. **Aceptado** registra la respuesta positiva de la API, no la lectura de la notificación. Un envío incierto no se repite automáticamente. [API de Resend](https://resend.com/docs/api-reference/emails/send-email) · [Publicación en ntfy](https://docs.ntfy.sh/publish/).

## Privacidad y operación

Las sesiones usan un secreto aleatorio en cookie HttpOnly, SameSite=Lax y Secure bajo HTTPS. La base guarda su hash. Las mutaciones requieren JSON y el origen configurado. La autorización OAuth enlaza sesión, estado de un solo uso y PKCE. El token de actualización se cifra por cuenta y el de acceso solo vive durante el escaneo. Protege el archivo de configuración, el volumen y sus copias de respaldo: los metadatos financieros de SQLite están en claro.

**Desconectar** borra las credenciales locales e intenta revocar el permiso en Google. Si la revocación remota falla, el panel indica cómo revisarla. **Borrar datos importados** elimina también suscripciones, evidencias, órdenes, comprobantes y avisos de esa cuenta. Si Google revoca el permiso, el siguiente escaneo lo detecta e indica que debes reconectar. El borrado lógico no elimina copias de respaldo externas. Cada instalación live está diseñada para un único propietario; no incluye registro público o recuperación de cuentas. En demo, cada perfil de navegador recibe una cuenta aislada. Borrar su cookie pierde el acceso a esa demo.

## Docker y pruebas

Con Docker Engine y Compose activos, desde la raíz:

```sh
docker compose up --build
```

Abre [http://localhost:3000](http://localhost:3000). La imagen fija Node 24.16.0, corre como usuario sin privilegios y conserva SQLite en el volumen `datos`. El puerto publicado solo escucha en loopback. `docker compose down` detiene el servicio y conserva los datos. Para una instalación personal, configura las variables de live en el servicio, usa otra base o volumen, limita accesos y termina HTTPS en el proxy si se accede remotamente. Mantén una única réplica con disco persistente. Para una copia consistente, detén el proceso antes de copiar el directorio de datos completo.

```sh
node --test
```

Las pruebas ejecutan el servidor HTTP, SQLite y los canales con transporte de prueba. Cubren importación duplicada, formatos y zonas, decisiones, revocación OAuth, aislamiento, relectura, borrado, concurrencia de entregas y resultados de cancelación. GitHub Actions ejecuta la suite en Linux y Windows. En un tercer trabajo levanta el contenedor, espera su comprobación de disponibilidad y recorre la demo en Chrome con Playwright Core instalado únicamente para esa prueba.

## Límites de esta entrega

Outlook solo tiene un punto de extensión. Ningún proveedor comercial tiene integrada la baja automática. Gmail usa heurísticas conservadoras y puede omitir plantillas complejas o agrupar dos contratos del mismo servicio sin una etiqueta diferenciadora. No hay ingestión de extractos bancarios ni conversión de divisas. Los recibos que Gmail no devuelve en la búsqueda quedan fuera de la detección.

El servidor debe estar disponible para avisar a tiempo. Un reinicio conserva las decisiones y cierra los plazos que pasaron, pero no puede entregar en el pasado. Ante un corte en una entrega externa puede quedar un intento en curso o incierto. Las órdenes de baja reales y la reconciliación con proveedores siguen siendo trabajo futuro.

[Cómo contribuir](CONTRIBUTING.md) · [Licencia MIT](LICENSE)

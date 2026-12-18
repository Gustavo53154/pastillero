# Dispensador de medicamentos — guía para continuar

Este repositorio ya trae el backend (Convex), la web (React + Vite) y el firmware
(Arduino Mega 2560 + ESP32). Se preparó en otra sesión, donde **no** se pudo:
- conectar a una cuenta de Convex (no hubo login ni deployment),
- compilar el firmware (no se pudieron descargar los cores de Arduino/ESP32).

Lo que sí se verificó allí: `tsc` del backend y de la web, `eslint`, `vite build`
y 9 pruebas de punta a punta del backend con `convex-test` (`npm test`).
`convex/_generated/api.d.ts` se editó a mano para tipar los módulos nuevos;
`npx convex dev` lo regenera.

## Tareas pendientes (en este orden)

1. **Instalar:** `npm install`.
2. **Convex en la nube:**
   - `npx convex login status`. Si no hay sesión, pide al usuario que ejecute
     `npx convex login` (abre el navegador).
   - `npx convex dev --once --configure new --dev-deployment cloud --project dispensador`
     (si la cuenta tiene más de un equipo, agrega `--team <slug>`). Esto crea
     `.env.local` y regenera `convex/_generated`.
   - Clave del dispositivo (guárdala, va también en el firmware):
     `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`
     y luego `npx convex env set DEVICE_KEY <clave>`.
   - Datos iniciales: `npx convex run seed:init '{"demo": true}'`.
3. **Verificar:** `npm run typecheck && npm test && npm run lint && npm run build`.
   Luego `npm run dev` y prueba el ingreso con los usuarios de abajo.
4. **Git:** el usuario crea el repositorio en GitHub. Haz `git init` si falta,
   commit y push. `firmware/esp32c3/secrets.h` está en `.gitignore`: no lo subas.
5. **Vercel (producción):**
   - En el panel de Convex crea el deployment de producción y genera una
     *Production Deploy Key* (permiso `deployment:deploy`).
   - En Vercel: importar el repositorio. `vercel.json` ya fija el build
     (`npx convex deploy --cmd 'npm run build'`) y la salida (`dist`). Agrega la
     variable `CONVEX_DEPLOY_KEY` solo para *Production* y despliega.
   - En producción también: `npx convex env set DEVICE_KEY <clave> --prod` y
     `npx convex run seed:init --prod` (agrega `'{"demo": true}'` si quieren
     los usuarios de prueba allí).
6. **Firmware** (pide al usuario conectar las placas por USB):
   - Instala `arduino-cli` si no está. Cores: `arduino:avr` y `esp32:esp32`
     (índice extra `https://espressif.github.io/arduino-esp32/package_esp32_index.json`).
   - Librerías: `Adafruit SSD1306`, `Adafruit GFX Library`,
     `Adafruit Fingerprint Sensor Library`, `DHT sensor library`, `ArduinoJson` (7.x).
   - `firmware/esp32c3/secrets.h`: `CONVEX_URL` = URL `.convex.cloud` del
     deployment que se usará (producción una vez en Vercel) y `DEVICE_KEY` = la
     misma clave de Convex. El WiFi ya está: Torres / 12345678.
   - Compila y corrige lo que falle (nunca se compiló):
     `arduino-cli compile -b arduino:avr:mega firmware/mega`
     `arduino-cli compile -b esp32:esp32:esp32 firmware/esp32c3`
   - Sube con `arduino-cli upload -p <puerto> -b <fqbn> <carpeta>`.

## Usuarios de prueba (seed con demo)

| Rol | DNI | Contraseña | Nota |
|---|---|---|---|
| Admin | 10000001 | Admin12345 | |
| Dra. Carmen López | 20000001 | Medico12345 | Pacientes: Ana y Luis |
| Dr. Julio Ramos | 20000002 | Medico12345 | Paciente: Rosa |
| Ana Torres | 30000001 | Temporal123 | Debe cambiar la contraseña |
| Luis Paredes | 30000002 | Paciente12345 | Losartán 2/día, Metformina 3/día (sube a 2 por toma en 4 días) |
| Rosa Quispe | 30000003 | Paciente12345 | Losartán y Paracetamol 2/día |

Todos los pacientes deben registrar su huella en el sensor real la primera vez.
Las contraseñas deben tener al menos 10 caracteres (regla de Convex Auth).

## Reglas de negocio acordadas con el usuario

- Ingreso con DNI + contraseña (Convex Auth, método usuario+contraseña; el
  "username" es el DNI). No hay registro público: crean cuentas el admin
  (médicos y pacientes) y el médico (solo pacientes, asignados a él). Cada
  cuenta nueva recibe una contraseña temporal `Temp-NNNNN` y debe cambiarla al
  primer ingreso.
- Cada paciente tiene un médico; un médico tiene varios pacientes. Solo el admin
  reasigna. Al reasignar se conserva el historial.
- Horas de toma (Lima, UTC-5): 1/día → 06; 2/día → 06 y 18; 3/día → 06, 14 y 22.
- El médico programa con fecha de inicio (y fin opcional). Para aumentar la
  dosis desde una fecha agrega otra fila del mismo medicamento: manda la de
  `fromDate` más reciente que ya empezó.
- **Modo rápido** (huella sin web): entrega las dosis de hoy cuya hora ya llegó
  y no se tomaron (las atrasadas del día se acumulan). Mensajes de error: "ya
  tomaste la dosis de este turno", "no tienes dosis programadas", "aún no es hora".
- **Tomar dosis del día** (web): token de 3 dígitos en la OLED, vence en 120 s,
  3 intentos. Luego huella. Entrega todo lo que falta hoy. Tras entregar, la
  sesión se cierra para que pase el siguiente de la cola.
- **Huellero deshabilitado (modo excepcional):** el admin lo activa en la pestaña
  del dispensador. Mientras esté activo, la web avisa "por el momento el huellero
  está deshabilitado"; "Tomar dosis del día" pide el token y, al validarlo, el
  ESP32 recibe la entrega en el siguiente `poll` (campo `dispense`) y la hace sin
  huella (intake con modo `sin_huella`). Los pacientes sin huella no quedan
  bloqueados, y el registro de huella se bloquea. El modo rápido sigue igual.
- Primer ingreso del paciente: obligatorio registrar la huella (un solo dedo)
  con el mismo flujo de token.
- **Olvidé mi contraseña:** paciente con huella escribe su DNI y pone la huella
  en el dispensador. Médicos/admin piden una temporal al admin.
- Hardware: 3 módulos (M1–M3), 7 pastillas por módulo, un medicamento cargado
  por módulo; catálogo de 21 (7 por módulo), los no cargados se muestran en gris
  "no hay". Stock estimado (sin sensores ni balanza). Servo 180° con ~25,7° por
  pastilla. Las pastillas caen por una rampa: **no hay solenoide**. Recarga en
  dos pasos (las pastillas se cargan a mano en los espacios): "Preparar
  recarga" manda el comando `home` (servo a 0°, módulo queda `prepared` y sin
  entregar) → el admin carga → "Ya recargué" deja 7 pastillas.
- Respaldo sin internet en el ESP32 (snapshot cada 10 min en LittleFS).

## Arquitectura

- `convex/schema.ts` — tablas: users, medications, modules, refills, schedules,
  intakes, devices, deviceSessions, deviceCommands, dispenses.
- `convex/lib.ts` — hora de Lima, cálculo de dosis, permisos, creación de
  cuentas (`createAccount` usa `components.auth.public.markUserIdCreated`,
  `components.authUsername.public.setUsername` y
  `components.authPassword.public._internal_dangerous_setPassword`; esta última
  solo en casos ya verificados: admin, primer ingreso o huella).
- `convex/device.ts` — API del ESP32. El ESP32 llama a
  `POST <CONVEX_URL>/api/mutation` (o `/api/query`) con
  `{"path":"device:poll","args":{"key":...},"format":"json"}`. Funciones:
  `poll` (latido, pantalla de sesión, comandos), `finger`, `dispenseResult`,
  `commandResult`, `snapshot`, `syncOffline`. Todas validan `DEVICE_KEY`.
  El intervalo de poll lo decide el servidor (`next`): 1 s con sesión o
  comandos, 8 s en reposo, 20 s de 00:00 a 05:00 (≈300 mil llamadas al mes, dentro
  del plan gratuito de Convex).
- `convex/sessions.ts` — token, registro de huella y recuperación de contraseña.
- `convex/users.ts`, `meds.ts`, `schedules.ts`, `tracking.ts` — web.
- `src/` — React. `App.tsx` decide la pantalla según rol, contraseña temporal y
  huella.
- Firmware: el protocolo Mega ↔ ESP32 está documentado al inicio de
  `firmware/mega/mega.ino`. Conexiones en `docs/CONEXIONES.md`.

## Notas y mejoras posibles

- `DEVICE_KEY` se lee con `process.env` (con un `eslint-disable`). Se puede
  declarar en `convex/convex.config.ts` (`defineApp({ env: { DEVICE_KEY: v.string() } })`)
  y usar el `env` tipado de `_generated/server`, una vez que exista el deployment.
- El ESP32 usa `WiFiClientSecure::setInsecure()` (no valida el certificado de
  Convex). Para más seguridad, cargar el certificado raíz.
- Las pruebas usan un plugin de Vite (en `vitest.config.ts`) para cargar el WASM
  del hash de contraseñas, y fijan `CONVEX_CLOUD_URL` de prueba.
- Lo que no se probó: la web contra un backend real (solo compila) y el firmware
  (solo revisión de código).

<!-- BEGIN:convex-agent-rules -->

## This is NOT the Convex you know

<!-- prettier-ignore -->
This version of Convex may differ from your training data: APIs, conventions and
recommended components may all have changed. Before writing any Convex code,
read `node_modules/convex/docs/what-to-use-when.md` first, then the relevant
guide in `node_modules/convex/docs/`. They match the installed version.

<!-- prettier-ignore -->
If your user has no Convex account, `npx convex dev` runs a backend on this
machine only. To put the app online without an account, follow
`node_modules/convex/docs/auth.md`.

`npx convex dev` adds this block back if it's removed, so commit it with your
work.

<!-- To turn this off, run npx convex ai-files disable. -->
<!-- END:convex-agent-rules -->

# Dispensador de medicamentos

Web (React + Convex, en Vercel) y firmware (Arduino Mega 2560 + ESP32-C3) de un dispensador de pastillas con huella digital.

## Cómo funciona

- **Roles:** administrador, médico y paciente. Todos ingresan con **DNI y contraseña**.
- **Admin:** crea médicos y pacientes, asigna o cambia el médico de cada paciente, restablece contraseñas, borra huellas, elige qué medicamento hay en cada módulo, hace las recargas (Preparar recarga → cargar a mano → Ya recargué) y ve el estado del dispensador.
- **Médico:** crea pacientes (quedan asignados a él), programa las dosis (1, 2 o 3 tomas al día, con fecha de inicio y fin; para subir la dosis agrega una nueva fila con fecha futura) y hace el seguimiento (cumplimiento de 7 días, dosis de hoy y alertas de stock bajo).
- **Paciente:**
  - Primer ingreso: cambia la contraseña temporal y registra su huella (un solo dedo) frente al dispensador, con un token de 3 dígitos.
  - **Tomar dosis del día:** en la web pide un token, que aparece en la pantalla del dispensador y vence en 120 s. Lo escribe en el celular y pone la huella. Recibe todas las dosis que le faltan hoy, incluidas las de más tarde.
  - **Modo rápido:** sin entrar a la web, pone la huella y recibe las dosis cuya hora ya llegó (las atrasadas del día se acumulan).
  - **Olvidé mi contraseña:** escribe su DNI y pone la huella en el dispensador.
- **Horarios (hora de Lima):** 1 toma a las 06:00; 2 tomas a las 06:00 y 18:00; 3 tomas a las 06:00, 14:00 y 22:00.
- **Stock:** 3 módulos de 7 pastillas, con un medicamento cargado por módulo. Las pastillas caen por una rampa (sin solenoide). El stock se estima con cada entrega, sin sensores.
- **Sin internet:** el ESP32 guarda cada 10 minutos lo pendiente del día y puede entregar en modo rápido. Al volver la conexión, informa las entregas.

## Estructura

```
convex/            Backend (base de datos, permisos, API del dispositivo)
src/               Web (React)
tests/             Pruebas del backend (npm test)
firmware/mega/     Sketch del Arduino Mega 2560
firmware/esp32c3/  Sketch del ESP32-C3 (copia secrets.example.h a secrets.h)
docs/CONEXIONES.md Esquema de conexiones
```

## Comandos

```sh
npm install
npx convex dev            # backend de desarrollo (deja corriendo)
npm run dev               # backend + web local
npm test                  # pruebas del backend
npm run build             # compila la web
npx convex run seed:init '{"demo": true}'   # datos de prueba
```

Los pasos completos de instalación, despliegue en Vercel y carga del firmware están en `CLAUDE.md`.

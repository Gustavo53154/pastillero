# Conexiones del dispensador

Arduino Mega 2560 = hardware. ESP32 = WiFi y Convex. Los dos hablan por UART a 57600 baudios.

## ESP32 ↔ Arduino Mega

| ESP32 | Arduino Mega | Nota |
|---|---|---|
| GPIO5 (TX) | D17 (RX2) | Directo (3,3 V lo lee bien el Mega) |
| GPIO4 (RX) | D16 (TX2) | Directo: el Mega transmite en colector abierto |
| GND | GND | Obligatorio |
| VIN | 5V | O alimenta el ESP32 por su USB. Si se reinicia al conectar WiFi, usa una fuente de 5 V aparte (GND unido) |

No hacen falta resistencias: el programa del Mega (`firmware/mega/LineaAbierta.h`) nunca pone 5 V en D16 ni en D18; solo baja la línea a GND o la suelta, y el receptor la sube a 3,3 V. Con otro programa en el Mega estos cables directos **pueden dañar** el ESP32 o el sensor.

La placa es un ESP32 clásico (ESP32-D0WD-V3, no un C3): GPIO4 y GPIO5 suelen venir marcados como D4 y D5. No uses GPIO6 a GPIO11 (memoria flash).

## Huella ZA620_M5 ↔ Mega (Serial1)

| ZA620_M5 | Arduino Mega |
|---|---|
| TXD | D19 (RX1) |
| RXD | D18 (TX1), directo (colector abierto) |
| VCC | 3,3 V (según la hoja de datos de tu módulo) |
| GND | GND |

## Resto del hardware

| Componente | Pin del Mega |
|---|---|
| OLED SSD1306 0,96" (I2C, 0x3C) | SDA D20, SCL D21, VCC 5 V, GND |
| Servo módulo 1 | D2 (señal) |
| Servo módulo 2 | D3 (señal) |
| Servo módulo 3 | D4 (señal) |
| DHT22 / AM2302 | DATA D25, pull-up 10 kΩ a 5 V |
| Buzzer | D26 |

## Alimentación (importante)

- **Servos:** 3 servos pueden pedir más de 1 A. Aliméntalos con una fuente de 5 V aparte (por ejemplo 5 V / 3 A). Une su GND con el GND del Mega. Del Mega solo sale el cable de señal.
- **Todas las tierras (GND) unidas:** Mega, ESP32, fuente de servos y sensores.

## Servos: 7 pastillas por módulo

Cada servo de 180° tiene 8 posiciones: 0° (módulo lleno) y 7 pasos de ~25,7° (una pastilla por paso). La pastilla cae por la rampa a la bandeja: no hay solenoide ni compuerta. La posición se guarda en la EEPROM del Mega, así que sobrevive a un corte de luz.

Recarga desde la web (Inventario):
1. **Preparar recarga**: el servo vuelve a 0°.
2. Colocas a mano las 7 pastillas en los espacios del módulo.
3. **Ya recargué**: el módulo queda con 7. Mientras está en recarga no entrega.

Para calibrar, cambia `GRADOS_POR_PASTILLA`, `SERVO_MS` y `RAMPA_MS` al inicio de `firmware/mega/mega.ino`.

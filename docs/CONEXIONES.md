# Conexiones del dispensador

Arduino Mega 2560 = hardware. ESP32-C3 = WiFi y Convex. Los dos hablan por UART a 57600 baudios.

## ESP32-C3 ↔ Arduino Mega

| ESP32-C3 | Arduino Mega | Nota |
|---|---|---|
| GPIO5 (TX) | D17 (RX2) | Directo (3,3 V lo lee bien el Mega) |
| GPIO4 (RX) | D16 (TX2) | **Con divisor**: D16 → 1 kΩ → GPIO4, y 2 kΩ de GPIO4 a GND |
| GND | GND | Obligatorio |
| 5V | 5V | O alimenta el ESP32-C3 por su USB. Si se reinicia al conectar WiFi, usa una fuente de 5 V aparte (GND unido) |

```
Mega D16 ──[1 kΩ]──┬── ESP32-C3 GPIO4
                   │
                 [2 kΩ]
                   │
                  GND
```

No uses en el ESP32-C3 los pines GPIO2, GPIO8 y GPIO9 (arranque) ni GPIO18/19 (USB).

## Huella ZA620_M5 ↔ Mega (Serial1)

| ZA620_M5 | Arduino Mega |
|---|---|
| TXD | D19 (RX1) |
| RXD | D18 (TX1), con divisor 1 kΩ / 2 kΩ (igual que arriba) |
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
- **Todas las tierras (GND) unidas:** Mega, ESP32-C3, fuente de servos y sensores.

## Servos: 7 pastillas por módulo

Cada servo de 180° tiene 8 posiciones: 0° (módulo lleno) y 7 pasos de ~25,7° (una pastilla por paso). La pastilla cae por la rampa a la bandeja: no hay solenoide ni compuerta. La posición se guarda en la EEPROM del Mega, así que sobrevive a un corte de luz.

Recarga desde la web (Inventario):
1. **Preparar recarga**: el servo vuelve a 0°.
2. Colocas a mano las 7 pastillas en los espacios del módulo.
3. **Ya recargué**: el módulo queda con 7. Mientras está en recarga no entrega.

Para calibrar, cambia `GRADOS_POR_PASTILLA`, `SERVO_MS` y `RAMPA_MS` al inicio de `firmware/mega/mega.ino`.

/*
 * DISPENSADOR - Arduino Mega 2560 (control del hardware)
 *
 * El Mega maneja: huella ZA620_M5, OLED, 3 servos, buzzer y DHT22.
 * Las pastillas caen por una rampa (no hay solenoide ni compuerta).
 * Las decisiones (a quién entregar, cuántas pastillas) las toma Convex a
 * través del ESP32, que se conecta por Serial2.
 *
 * Conexiones:
 *   OLED SSD1306 I2C ......... SDA D20, SCL D21
 *   Servos módulos 1, 2, 3 ... D2, D3, D4
 *   DHT22 / AM2302 ........... D25 (pull-up 10k a 5V)
 *   Buzzer ................... D26
 *   ZA620_M5 (Serial1) ....... TXD -> D19 (RX1), RXD <- D18 (TX1) directo, colector abierto
 *   ESP32 (Serial2) ....... ESP GPIO5 (TX) -> D17 (RX2)
 *                              D16 (TX2) -> ESP GPIO4 (RX) directo, colector abierto
 *
 * Protocolo con el ESP32 (líneas de texto terminadas en '\n', 57600 baudios):
 *   ESP32 -> Mega                              Mega -> ESP32
 *   L|n|texto   línea n (0-3) de la OLED   ->  K
 *   S           dibujar la OLED            ->  K
 *   B|n         n pitidos                  ->  K
 *   D|a|b|c     entregar a,b,c pastillas   ->  R|da|db|dc|p1|p2|p3
 *   H|m         servo m a 0° (0 = todos)   ->  HOMED|p1|p2|p3   (para recargar a mano)
 *   E|id        registrar huella en id     ->  ENR|OK|id  /  ENR|DUP|id|otro  /  ENR|ERR|id|MOTIVO
 *   X|id        borrar huella id           ->  DEL|OK|id  /  DEL|ERR|id
 *   P           estado                     ->  PONG|fpOk|huellas|p1|p2|p3
 *   Eventos que el Mega manda solo:
 *   F|id|conf   huella reconocida
 *   N           dedo puesto pero no reconocido
 *   T|temp|hum  cada 30 s
 *   BOOT|fpOk|huellas|p1|p2|p3
 *
 * Pruebas por el Monitor Serie (USB, 115200):
 *   1/2/3 = una pastilla del módulo, h = todos los servos a 0°,
 *   e = registrar huella en la siguiente posición libre, p = estado.
 *
 * Librerías (Gestor de librerías): Adafruit SSD1306, Adafruit GFX,
 * Adafruit Fingerprint Sensor Library, DHT sensor library (Adafruit).
 */
#include <Wire.h>
#include <Servo.h>
#include <EEPROM.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <Adafruit_Fingerprint.h>
#include "DHT.h"
#include "LineaAbierta.h"

// ============================================================================
// Ajustes
// ============================================================================
const uint8_t NUM_MODULOS = 3;
const uint8_t SERVO_PINS[NUM_MODULOS] = {2, 3, 4};
const uint8_t PASTILLAS_POR_MODULO = 7;
// 7 posiciones de 0° a 180°: ~25.7° por pastilla. Calibra aquí si hace falta.
const float GRADOS_POR_PASTILLA = 180.0 / PASTILLAS_POR_MODULO;
const unsigned long SERVO_MS = 700;   // tiempo para que el servo llegue
const unsigned long RAMPA_MS = 1500;  // espera final para que la pastilla baje por la rampa

const uint8_t DHT_PIN = 25;
const uint8_t BUZZER_PIN = 26;

#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64
#define OLED_ADDR 0x3C

// TX en colector abierto (sin resistencias): D18 = PD3, D16 = PH1
LineaAbierta FP_SERIAL(Serial1, DDRD, PORTD, 3, UCSR1A, UCSR1B, UCSR1C, UBRR1H, UBRR1L);
LineaAbierta ESP_SERIAL(Serial2, DDRH, PORTH, 1, UCSR2A, UCSR2B, UCSR2C, UBRR2H, UBRR2L);
const uint32_t ESP_BAUD = 57600;
const uint32_t FP_BAUDS[] = {57600, 115200, 9600, 19200, 38400};

// ============================================================================
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);
Adafruit_Fingerprint finger(&FP_SERIAL);
DHT dht(DHT_PIN, DHT22);
Servo servos[NUM_MODULOS];

uint8_t pos[NUM_MODULOS] = {0, 0, 0}; // 0 = lleno, 7 = vacío
bool fpOk = false;
bool oledOk = false;
String lineas[4];

char espBuf[96];
uint8_t espLen = 0;
char usbBuf[16];
uint8_t usbLen = 0;

unsigned long ultimoEsp = 0;       // última línea recibida del ESP32
unsigned long ultimoDht = 0;
unsigned long ultimoSondeo = 0;
unsigned long ultimaHuella = 0;
bool esperandoRetiro = false;     // tras una lectura, esperar a que quiten el dedo
float ultimaTemp = NAN, ultimaHum = NAN;

// ============================================================================
// EEPROM: posiciones de los servos (sobreviven a un reinicio)
// ============================================================================
const uint8_t EE_MAGIC = 0xD7;

void guardarPos() {
  EEPROM.update(0, EE_MAGIC);
  for (uint8_t i = 0; i < NUM_MODULOS; i++) EEPROM.update(1 + i, pos[i]);
}

void cargarPos() {
  if (EEPROM.read(0) != EE_MAGIC) {
    for (uint8_t i = 0; i < NUM_MODULOS; i++) pos[i] = 0;
    guardarPos();
    return;
  }
  for (uint8_t i = 0; i < NUM_MODULOS; i++) {
    uint8_t p = EEPROM.read(1 + i);
    pos[i] = p > PASTILLAS_POR_MODULO ? 0 : p;
  }
}

int anguloDe(uint8_t p) {
  int a = (int)(p * GRADOS_POR_PASTILLA + 0.5);
  return a > 180 ? 180 : a;
}

// ============================================================================
// OLED y buzzer
// ============================================================================
void dibujar() {
  if (!oledOk) return;
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);
  int y = 0;
  for (uint8_t i = 0; i < 4; i++) {
    const String &t = lineas[i];
    bool grande = t.length() > 0 && t[0] == '#';
    display.setTextSize(grande ? 2 : 1);
    display.setCursor(0, y);
    display.print(grande ? t.substring(1) : t);
    if (i == 0) {
      display.drawLine(0, 10, 127, 10, SSD1306_WHITE);
      y = 14;
    } else {
      y += grande ? 18 : 12;
    }
  }
  display.display();
}

void pantalla(const String &a, const String &b = "", const String &c = "", const String &d = "") {
  lineas[0] = a;
  lineas[1] = b;
  lineas[2] = c;
  lineas[3] = d;
  dibujar();
}

void pitido(uint8_t veces, int on = 90, int off = 70) {
  for (uint8_t i = 0; i < veces; i++) {
    digitalWrite(BUZZER_PIN, HIGH);
    delay(on);
    digitalWrite(BUZZER_PIN, LOW);
    if (i + 1 < veces) delay(off);
  }
}

// ============================================================================
// Mensajes al ESP32
// ============================================================================
void aEsp(const String &s) {
  ESP_SERIAL.print(s);
  ESP_SERIAL.print('\n');
}

String posiciones() {
  return String(pos[0]) + "|" + String(pos[1]) + "|" + String(pos[2]);
}

// ============================================================================
// Huella
// ============================================================================
bool iniciarHuella() {
  for (uint8_t i = 0; i < sizeof(FP_BAUDS) / sizeof(FP_BAUDS[0]); i++) {
    FP_SERIAL.end();
    FP_SERIAL.begin(FP_BAUDS[i]);
    delay(200);
    for (uint8_t k = 0; k < 3; k++) {
      if (finger.verifyPassword()) {
        Serial.print(F("ZA620_M5 OK a "));
        Serial.println(FP_BAUDS[i]);
        return true;
      }
      delay(100);
    }
  }
  return false;
}

uint16_t huellasGuardadas() {
  if (!fpOk) return 0;
  finger.getTemplateCount();
  return finger.templateCount;
}

/** Espera un dedo y lo convierte en el buffer `slot`. */
bool esperarDedo(uint8_t slot, unsigned long ms) {
  unsigned long t0 = millis();
  while (millis() - t0 < ms) {
    if (finger.getImage() == FINGERPRINT_OK) return finger.image2Tz(slot) == FINGERPRINT_OK;
    delay(60);
  }
  return false;
}

bool esperarRetiro(unsigned long ms) {
  unsigned long t0 = millis();
  while (millis() - t0 < ms) {
    if (finger.getImage() == FINGERPRINT_NOFINGER) return true;
    delay(60);
  }
  return false;
}

/** Sondeo en reposo: avisa al ESP32 cuando alguien pone el dedo. */
void sondearHuella() {
  if (!fpOk || millis() - ultimoSondeo < 120) return;
  ultimoSondeo = millis();
  uint8_t p = finger.getImage();
  if (esperandoRetiro) {
    if (p == FINGERPRINT_NOFINGER) esperandoRetiro = false;
    return;
  }
  if (p != FINGERPRINT_OK) return;
  if (millis() - ultimaHuella < 1500) return;
  ultimaHuella = millis();
  esperandoRetiro = true;
  if (finger.image2Tz() != FINGERPRINT_OK) {
    aEsp("N");
    return;
  }
  if (finger.fingerFastSearch() == FINGERPRINT_OK) {
    aEsp("F|" + String(finger.fingerID) + "|" + String(finger.confidence));
    Serial.print(F("Huella #"));
    Serial.println(finger.fingerID);
  } else {
    aEsp("N");
  }
}

String registrar(uint16_t id) {
  if (!fpOk) return "ENR|ERR|" + String(id) + "|SENSOR";
  pitido(1);
  pantalla("REGISTRO HUELLA", "Coloca el dedo", "en el sensor");
  if (!esperarDedo(1, 25000)) return "ENR|ERR|" + String(id) + "|TIMEOUT";
  // ¿Ya existe esta huella?
  if (finger.fingerFastSearch() == FINGERPRINT_OK) {
    return "ENR|DUP|" + String(id) + "|" + String(finger.fingerID);
  }
  pitido(1);
  pantalla("REGISTRO HUELLA", "Retira el dedo");
  delay(800);
  if (!esperarRetiro(10000)) return "ENR|ERR|" + String(id) + "|TIMEOUT";
  pantalla("REGISTRO HUELLA", "Coloca el mismo", "dedo otra vez");
  if (!esperarDedo(2, 25000)) return "ENR|ERR|" + String(id) + "|TIMEOUT";
  if (finger.createModel() != FINGERPRINT_OK) return "ENR|ERR|" + String(id) + "|NOMATCH";
  if (finger.storeModel(id) != FINGERPRINT_OK) return "ENR|ERR|" + String(id) + "|STORE";
  pitido(2, 80, 60);
  pantalla("HUELLA GUARDADA", "Posicion " + String(id));
  esperandoRetiro = true;
  return "ENR|OK|" + String(id);
}

// ============================================================================
// Servos
// ============================================================================
void moverServo(uint8_t m) {
  servos[m].write(anguloDe(pos[m]));
  delay(SERVO_MS);
}

String entregar(uint8_t a, uint8_t b, uint8_t c) {
  uint8_t pedir[NUM_MODULOS] = {a, b, c};
  uint8_t dado[NUM_MODULOS] = {0, 0, 0};
  uint8_t total = 0;
  for (uint8_t m = 0; m < NUM_MODULOS; m++) {
    for (uint8_t k = 0; k < pedir[m]; k++) {
      if (pos[m] >= PASTILLAS_POR_MODULO) break; // módulo vacío
      pos[m]++;
      moverServo(m);
      guardarPos();
      dado[m]++;
      total++;
      pantalla("ENTREGANDO", "Modulo " + String(m + 1), "Pastilla " + String(k + 1) + " de " + String(pedir[m]));
      pitido(1, 60);
    }
  }
  if (total > 0) {
    pantalla("ENTREGANDO", "Retira tus pastillas", "de la bandeja");
    delay(RAMPA_MS);
  }
  return "R|" + String(dado[0]) + "|" + String(dado[1]) + "|" + String(dado[2]) + "|" + posiciones();
}

void aCero(uint8_t m) { // m: 1..3, 0 = todos
  for (uint8_t i = 0; i < NUM_MODULOS; i++) {
    if (m != 0 && m != i + 1) continue;
    pos[i] = 0;
    moverServo(i);
  }
  guardarPos();
}

// ============================================================================
// Comandos del ESP32
// ============================================================================
/** Devuelve el campo n (0 = comando) de una línea separada por '|'. */
String campo(const String &s, uint8_t n) {
  int ini = 0;
  for (uint8_t i = 0; i < n; i++) {
    ini = s.indexOf('|', ini);
    if (ini < 0) return "";
    ini++;
  }
  int fin = s.indexOf('|', ini);
  return fin < 0 ? s.substring(ini) : s.substring(ini, fin);
}

void comandoEsp(const String &s) {
  ultimoEsp = millis();
  char c = s[0];
  if (c == 'L') {
    int n = campo(s, 1).toInt();
    int ini = s.indexOf('|', 2);
    if (n >= 0 && n < 4 && ini > 0) lineas[n] = s.substring(ini + 1);
    aEsp("K");
  } else if (c == 'S') {
    dibujar();
    aEsp("K");
  } else if (c == 'B') {
    aEsp("K");
    pitido(campo(s, 1).toInt());
  } else if (c == 'D') {
    aEsp(entregar(campo(s, 1).toInt(), campo(s, 2).toInt(), campo(s, 3).toInt()));
  } else if (c == 'H') {
    aCero(campo(s, 1).toInt());
    aEsp("HOMED|" + posiciones());
  } else if (c == 'E') {
    aEsp(registrar(campo(s, 1).toInt()));
  } else if (c == 'X') {
    uint16_t id = campo(s, 1).toInt();
    bool ok = fpOk && finger.deleteModel(id) == FINGERPRINT_OK;
    aEsp(String(ok ? "DEL|OK|" : "DEL|ERR|") + String(id));
  } else if (c == 'P') {
    aEsp("PONG|" + String(fpOk ? 1 : 0) + "|" + String(huellasGuardadas()) + "|" + posiciones());
  }
}

void leerEsp() {
  while (ESP_SERIAL.available()) {
    char ch = ESP_SERIAL.read();
    if (ch == '\r') continue;
    if (ch == '\n') {
      espBuf[espLen] = 0;
      if (espLen > 0) comandoEsp(String(espBuf));
      espLen = 0;
    } else if (espLen < sizeof(espBuf) - 1) {
      espBuf[espLen++] = ch;
    }
  }
}

// ============================================================================
// Pruebas por USB
// ============================================================================
void leerUsb() {
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '1' || ch == '2' || ch == '3') {
      uint8_t n[3] = {0, 0, 0};
      n[ch - '1'] = 1;
      Serial.println(entregar(n[0], n[1], n[2]));
    } else if (ch == 'h') {
      aCero(0);
      Serial.println("HOMED|" + posiciones());
    } else if (ch == 'e') {
      Serial.println(registrar(huellasGuardadas() + 1));
    } else if (ch == 'p') {
      Serial.println("fpOk=" + String(fpOk) + " huellas=" + String(huellasGuardadas()) + " pos=" + posiciones());
    }
  }
}

// ============================================================================
void setup() {
  Serial.begin(115200);
  iniciarTimerLineas();
  ESP_SERIAL.begin(ESP_BAUD);
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);

  Wire.begin();
  Wire.setClock(400000);
  oledOk = display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR);
  display.setRotation(2);  // pantalla montada al revés: girar 180°
  if (!oledOk) Serial.println(F("OLED no encontrada en 0x3C"));
  pantalla("INICIANDO...", "Dispensador 3 mod");

  cargarPos();
  for (uint8_t i = 0; i < NUM_MODULOS; i++) {
    servos[i].attach(SERVO_PINS[i]);
    servos[i].write(anguloDe(pos[i]));
  }
  dht.begin();

  pantalla("INICIANDO...", "Buscando sensor", "de huella");
  fpOk = iniciarHuella();
  // ALTA = hay pull-up a 3,3 V en el RXD del sensor (necesario sin resistencias)
  Serial.print(F("Linea D18 en reposo: "));
  Serial.println(digitalRead(18) ? F("ALTA") : F("BAJA"));
  if (!fpOk) {
    pantalla("ERROR HUELLA", "ZA620 sin respuesta", "Revise RXD/TXD/VCC");
    delay(2000);
  }
  pitido(2, 80, 60);
  pantalla("DISPENSADOR", "Esperando conexion", "con el ESP32...");
  aEsp("BOOT|" + String(fpOk ? 1 : 0) + "|" + String(huellasGuardadas()) + "|" + posiciones());
  Serial.println(F("Listo. Prueba: 1/2/3, h, e, p"));
}

void loop() {
  leerEsp();
  leerUsb();
  sondearHuella();

  if (millis() - ultimoDht > 30000 || ultimoDht == 0) {
    ultimoDht = millis();
    float t = dht.readTemperature();
    float h = dht.readHumidity();
    if (!isnan(t) && !isnan(h)) {
      ultimaTemp = t;
      ultimaHum = h;
      aEsp("T|" + String(t, 1) + "|" + String(h, 0));
    }
  }

  // Sin noticias del ESP32 en 30 s: avisarlo en la pantalla
  static bool avisado = false;
  if (millis() - ultimoEsp > 30000) {
    if (!avisado) {
      avisado = true;
      String th = isnan(ultimaTemp) ? String("--") : String(String(ultimaTemp, 1) + "C " + String(ultimaHum, 0) + "%");
      pantalla("SIN CONEXION", "El ESP32 no responde", th, "Revise cables/WiFi");
      aEsp("BOOT|" + String(fpOk ? 1 : 0) + "|" + String(huellasGuardadas()) + "|" + posiciones());
    }
  } else {
    avisado = false;
  }
}

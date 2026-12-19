/*
 * TEST DE DISPENSADO — Arduino Mega 2560
 *
 * Programa aparte, solo para probar los servos y el buzzer. No usa huella,
 * WiFi ni ESP32. Cada 10 segundos entrega UNA pastilla de uno de los 3
 * módulos, respetando el stock de 7 pastillas por módulo.
 *
 * Qué hace:
 *   - Cuenta 10 s. Poco antes de terminar, el buzzer suena 3 veces.
 *   - Al llegar a los 10 s entrega 1 pastilla (el servo avanza 1 posición).
 *   - Rota por los módulos 1 -> 2 -> 3 y se salta los que ya están vacíos.
 *   - Cuando los 3 están vacíos se detiene (3 pitidos largos).
 *
 * Comandos por el Monitor Serie (115200 baudios, "Nueva línea"):
 *   r = reiniciar: servos a 0° y stock en 7 (cargar las pastillas a mano antes)
 *   s = mostrar el stock
 *   p = pausar / reanudar
 *
 * Conexiones (las mismas del dispensador): servos D2, D3, D4; buzzer D26;
 * OLED I2C 0x3C (opcional: si no está, el test sigue por el Monitor Serie).
 *
 * Las posiciones se guardan en la EEPROM con el MISMO formato del firmware
 * real (mega.ino), así que el stock de este test sigue coincidiendo con el
 * del dispensador al volver a cargar el programa normal.
 *
 * Librerías: Adafruit SSD1306, Adafruit GFX (Servo y EEPROM ya vienen).
 * Placa: Arduino Mega or Mega 2560.
 */
#include <Wire.h>
#include <Servo.h>
#include <EEPROM.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

// ============================================================================
// Ajustes
// ============================================================================
const uint8_t NUM_MODULOS = 3;
const uint8_t SERVO_PINS[NUM_MODULOS] = {2, 3, 4};
const uint8_t PASTILLAS_POR_MODULO = 7;
const float GRADOS_POR_PASTILLA = 180.0 / PASTILLAS_POR_MODULO; // ~25,7°
const unsigned long SERVO_MS = 700;      // tiempo para que el servo llegue

const uint8_t BUZZER_PIN = 26;

const unsigned long PERIODO_MS = 10000;  // una pastilla cada 10 s
const unsigned long AVISO_MS = 1000;     // los 3 pitidos empiezan 1 s antes
const int PITIDO_ON = 150;
const int PITIDO_OFF = 150;

#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64
#define OLED_ADDR 0x3C

// ============================================================================
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);
Servo servos[NUM_MODULOS];

uint8_t pos[NUM_MODULOS] = {0, 0, 0}; // 0 = lleno, 7 = vacío
bool oledOk = false;
bool pausa = false;
bool terminado = false;
uint8_t proximo = 0;                  // siguiente módulo a probar
unsigned long entregaEn = 0;          // instante (millis) de la próxima entrega
bool avisado = false;
unsigned long pausaDesde = 0;
unsigned long ultimoSeg = 0;

// ============================================================================
// EEPROM (mismo formato que mega.ino)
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

uint8_t stock(uint8_t m) { return PASTILLAS_POR_MODULO - pos[m]; }

uint8_t stockTotal() {
  uint8_t t = 0;
  for (uint8_t i = 0; i < NUM_MODULOS; i++) t += stock(i);
  return t;
}

// ============================================================================
// Pantalla y buzzer
// ============================================================================
void pantalla(const String &a, const String &b = "", const String &c = "", const String &d = "") {
  if (!oledOk) return;
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);
  display.setTextSize(1);
  display.setCursor(0, 0);
  display.print(a);
  display.drawLine(0, 10, 127, 10, SSD1306_WHITE);
  display.setCursor(0, 16);
  display.print(b);
  display.setCursor(0, 30);
  display.print(c);
  display.setCursor(0, 44);
  display.print(d);
  display.display();
}

void pitido(int on, int off, uint8_t veces) {
  for (uint8_t i = 0; i < veces; i++) {
    digitalWrite(BUZZER_PIN, HIGH);
    delay(on);
    digitalWrite(BUZZER_PIN, LOW);
    if (i + 1 < veces) delay(off);
  }
}

String textoStock() {
  return "M1:" + String(stock(0)) + " M2:" + String(stock(1)) + " M3:" + String(stock(2));
}

void mostrarStock() {
  Serial.print(F("Stock -> "));
  Serial.print(F("M1: ")); Serial.print(stock(0));
  Serial.print(F("  M2: ")); Serial.print(stock(1));
  Serial.print(F("  M3: ")); Serial.println(stock(2));
}

// ============================================================================
// Servos
// ============================================================================
void moverServo(uint8_t m) {
  servos[m].write(anguloDe(pos[m]));
  delay(SERVO_MS);
}

/** Elige el siguiente módulo con stock (rotando 1 -> 2 -> 3). -1 si no queda ninguno. */
int8_t elegirModulo() {
  for (uint8_t k = 0; k < NUM_MODULOS; k++) {
    uint8_t m = (proximo + k) % NUM_MODULOS;
    if (stock(m) > 0) {
      proximo = (m + 1) % NUM_MODULOS;
      return m;
    }
  }
  return -1;
}

void entregarUna() {
  int8_t m = elegirModulo();
  if (m < 0) {
    terminado = true;
    Serial.println(F("Todos los modulos estan vacios. Carga 7 pastillas por modulo y envia 'r'."));
    pantalla("TEST TERMINADO", "Modulos vacios", "Carga pastillas y", "envia 'r' (Serial)");
    pitido(500, 250, 3);
    return;
  }
  pos[m]++;
  pantalla("ENTREGANDO", "Modulo " + String(m + 1), "Pastilla entregada", textoStock());
  moverServo(m);
  guardarPos();
  Serial.print(F("Entregada 1 pastilla del modulo ")); Serial.println(m + 1);
  mostrarStock();
  if (stockTotal() == 0) {
    terminado = true;
    Serial.println(F("Fin: los 3 modulos quedaron vacios. Carga 7 pastillas por modulo y envia 'r'."));
    pantalla("TEST TERMINADO", "Modulos vacios", "Carga pastillas y", "envia 'r' (Serial)");
    pitido(500, 250, 3);
  }
}

void reiniciar() {
  for (uint8_t i = 0; i < NUM_MODULOS; i++) {
    pos[i] = 0;
    moverServo(i);
  }
  guardarPos();
  proximo = 0;
  terminado = false;
  avisado = false;
  entregaEn = millis() + PERIODO_MS;
  Serial.println(F("Reiniciado: servos a 0 grados y stock 7/7/7."));
  mostrarStock();
}

// ============================================================================
void setup() {
  Serial.begin(115200);
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);

  Wire.begin();
  oledOk = display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR);
  if (oledOk) display.setRotation(2); // pantalla girada 180°

  cargarPos();
  for (uint8_t i = 0; i < NUM_MODULOS; i++) {
    servos[i].attach(SERVO_PINS[i]);
    servos[i].write(anguloDe(pos[i]));
  }
  delay(SERVO_MS);

  Serial.println(F("=== TEST DE DISPENSADO: 1 pastilla cada 10 s ==="));
  Serial.println(F("Comandos: r = reiniciar (stock 7), s = stock, p = pausa"));
  mostrarStock();
  if (stockTotal() == 0) {
    terminado = true;
    Serial.println(F("Los 3 modulos estan vacios. Carga pastillas y envia 'r'."));
    pantalla("TEST", "Modulos vacios", "Carga pastillas y", "envia 'r' (Serial)");
  }
  pitido(60, 60, 1);
  entregaEn = millis() + PERIODO_MS;
}

void loop() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == 'r' || c == 'R') {
      reiniciar();
    } else if (c == 's' || c == 'S') {
      mostrarStock();
    } else if (c == 'p' || c == 'P') {
      pausa = !pausa;
      if (pausa) {
        pausaDesde = millis();
        Serial.println(F("Pausa."));
        pantalla("TEST EN PAUSA", textoStock(), "'p' para seguir");
      } else {
        entregaEn += millis() - pausaDesde; // no se pierde el conteo
        Serial.println(F("Reanudado."));
      }
    }
  }
  if (pausa || terminado) return;

  unsigned long ahora = millis();
  long falta = (long)(entregaEn - ahora); // ms hasta la próxima entrega

  // 3 pitidos antes de terminar los 10 s (duran ~750 ms: acaban antes de entregar)
  if (!avisado && falta <= (long)AVISO_MS) {
    avisado = true;
    pantalla("PREPARANDO", "Entrega en 1 s", textoStock());
    pitido(PITIDO_ON, PITIDO_OFF, 3);
    return;
  }

  if (falta <= 0) {
    avisado = false;
    entregarUna();
    entregaEn += PERIODO_MS;
    if ((long)(millis() - entregaEn) > 0) entregaEn = millis() + PERIODO_MS;
    return;
  }

  // Cuenta regresiva en pantalla y en el Monitor Serie (1 vez por segundo)
  if (ahora - ultimoSeg >= 1000) {
    ultimoSeg = ahora;
    int seg = (falta + 999) / 1000;
    pantalla("TEST DISPENSADO", "Siguiente en " + String(seg) + " s", textoStock());
    Serial.print(F("Siguiente pastilla en ")); Serial.print(seg); Serial.println(F(" s"));
  }
}

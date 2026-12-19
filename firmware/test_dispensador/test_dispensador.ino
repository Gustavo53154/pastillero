/*
 * TEST DE DISPENSADO — Arduino Mega 2560
 *
 * Programa aparte, solo para probar los servos y el buzzer. No usa huella,
 * WiFi ni ESP32.
 *
 * Qué hace:
 *   - Simula pacientes que reciben su dosis diaria cada 10 segundos. A cada
 *     paciente le tocan 1, 2 o 3 pastillas, iguales o distintas (de uno o de
 *     varios módulos). La lista está en PACIENTES, más abajo, y se edita fácil.
 *   - Cuenta 10 s. Poco antes de terminar, el buzzer suena 3 veces.
 *   - Al llegar a los 10 s entrega la dosis del paciente (el servo de cada
 *     módulo avanza una posición por pastilla).
 *   - Respeta el stock de 7 pastillas por módulo: si falta una pastilla de
 *     un módulo, la entrega queda parcial y se avisa.
 *   - Cuando los 3 módulos están vacíos se detiene (3 pitidos largos).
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

// Dosis diaria de cada paciente de prueba: pastillas de {M1, M2, M3}.
struct Paciente {
  const char *nombre;
  uint8_t n[NUM_MODULOS];
};
const Paciente PACIENTES[] = {
  {"Ana",    {1, 0, 0}},  // 1 pastilla
  {"Luis",   {0, 1, 1}},  // 2 distintas
  {"Rosa",   {0, 2, 0}},  // 2 iguales
  {"Carlos", {1, 1, 1}},  // 3 distintas
  {"Marta",  {0, 0, 3}},  // 3 iguales
  {"Pedro",  {2, 1, 0}},  // 3: 2 iguales + 1 distinta
};
const uint8_t NUM_PACIENTES = sizeof(PACIENTES) / sizeof(PACIENTES[0]);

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
uint8_t proximo = 0;                  // siguiente paciente
uint8_t sinEntrega = 0;               // turnos seguidos sin entregar nada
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

String textoDosis(const Paciente &p) {
  String t = "";
  for (uint8_t m = 0; m < NUM_MODULOS; m++) {
    if (!p.n[m]) continue;
    if (t.length()) t += " ";
    t += String(p.n[m]) + "xM" + String(m + 1);
  }
  return t;
}

void terminar() {
  terminado = true;
  Serial.println(F("Fin: no queda stock. Carga 7 pastillas por modulo y envia 'r'."));
  pantalla("TEST TERMINADO", "Modulos vacios", "Carga pastillas y", "envia 'r' (Serial)");
  pitido(500, 250, 3);
}

/** Entrega la dosis del siguiente paciente de la lista. */
void entregarTurno() {
  const Paciente &p = PACIENTES[proximo];
  proximo = (proximo + 1) % NUM_PACIENTES;
  uint8_t pedido = 0, dado = 0;
  Serial.print(F("Paciente ")); Serial.print(p.nombre);
  Serial.print(F(" - dosis: ")); Serial.println(textoDosis(p));
  pantalla(String("PACIENTE ") + p.nombre, "Dosis: " + textoDosis(p), "Entregando...", textoStock());
  for (uint8_t m = 0; m < NUM_MODULOS; m++) {
    for (uint8_t k = 0; k < p.n[m]; k++) {
      pedido++;
      if (stock(m) == 0) {
        Serial.print(F("  Modulo ")); Serial.print(m + 1); Serial.println(F(" vacio: falta 1 pastilla"));
        continue;
      }
      pos[m]++;
      moverServo(m);
      guardarPos();
      dado++;
      Serial.print(F("  Pastilla ")); Serial.print(dado); Serial.print(F(" de modulo ")); Serial.println(m + 1);
    }
  }
  bool completa = dado == pedido;
  pantalla(String("PACIENTE ") + p.nombre,
           completa ? "ENTREGA COMPLETA" : "ENTREGA PARCIAL",
           String(dado) + " de " + String(pedido) + " pastillas", textoStock());
  Serial.print(completa ? F("  Entrega completa: ") : F("  Entrega PARCIAL: "));
  Serial.print(dado); Serial.print(F(" de ")); Serial.println(pedido);
  mostrarStock();
  sinEntrega = dado == 0 ? sinEntrega + 1 : 0;
  if (stockTotal() == 0 || sinEntrega >= NUM_PACIENTES) terminar();
}

void reiniciar() {
  for (uint8_t i = 0; i < NUM_MODULOS; i++) {
    pos[i] = 0;
    moverServo(i);
  }
  guardarPos();
  proximo = 0;
  sinEntrega = 0;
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

  Serial.println(F("=== TEST DE DISPENSADO: un paciente cada 10 s (1, 2 o 3 pastillas) ==="));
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
    pantalla("PREPARANDO", String("Sigue: ") + PACIENTES[proximo].nombre, textoDosis(PACIENTES[proximo]), textoStock());
    pitido(PITIDO_ON, PITIDO_OFF, 3);
    return;
  }

  if (falta <= 0) {
    avisado = false;
    entregarTurno();
    entregaEn += PERIODO_MS;
    if ((long)(millis() - entregaEn) > 0) entregaEn = millis() + PERIODO_MS;
    return;
  }

  // Cuenta regresiva en pantalla y en el Monitor Serie (1 vez por segundo)
  if (ahora - ultimoSeg >= 1000) {
    ultimoSeg = ahora;
    int seg = (falta + 999) / 1000;
    pantalla("TEST DISPENSADO", String("Sigue: ") + PACIENTES[proximo].nombre + " en " + String(seg) + "s", textoDosis(PACIENTES[proximo]), textoStock());
    Serial.print(F("Sigue ")); Serial.print(PACIENTES[proximo].nombre); Serial.print(F(" en ")); Serial.print(seg); Serial.println(F(" s"));
  }
}

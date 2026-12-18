/*
 * DISPENSADOR - ESP32 (WiFi + Convex)
 *
 * Se conecta a la red WiFi, habla con Convex por HTTPS y le dice al Arduino
 * Mega qué hacer (pantalla, entregar pastillas, registrar huellas).
 *
 * Conexiones con el Mega (Serial2 del Mega, 57600 baudios):
 *   ESP32 GPIO5 (TX)  ->  Mega D17 (RX2)
 *   ESP32 GPIO4 (RX)  <-  Mega D16 (TX2) con divisor 1k (serie) / 2k (a GND)
 *   GND común, y el ESP32 alimentado por su pin 5V (o USB)
 *
 * Placa en Arduino IDE: "ESP32C3 Dev Module" (core esp32 de Espressif 3.x).
 * Activa "USB CDC On Boot: Enabled" para ver los mensajes por el USB.
 * Librería: ArduinoJson (Benoit Blanchon) 7.x.
 *
 * Copia secrets.example.h como secrets.h y completa CONVEX_URL y DEVICE_KEY.
 */
// epoch en milisegundos
#define ARDUINOJSON_USE_LONG_LONG 1
#include <WiFi.h>
#include <driver/gpio.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <LittleFS.h>
#include <time.h>
#include <sys/time.h>
#include "secrets.h"

#define FW_VERSION "1.0.0"

const int MEGA_RX = 4; // recibe de Mega D16 (directo; el Mega transmite en colector abierto)
const int MEGA_TX = 5; // envía a Mega D17
const uint32_t MEGA_BAUD = 57600;
HardwareSerial Mega(1);

// ============================================================================
// Estado
// ============================================================================
unsigned long nextPollAt = 0;
unsigned long pollEvery = 2000;
unsigned long lastTeleAt = 0;
unsigned long lastSnapshotAt = 0;
unsigned long lastScreenAt = 0;
unsigned long busyUntil = 0; // mostrando un mensaje: no redibujar la pantalla de reposo
int failures = 0;            // llamadas fallidas seguidas
bool online = false;

int64_t serverOffsetMs = 0; // epoch(ms) - millis()
bool haveTime = false;

String scrLines[4];
int64_t scrExpiresAt = 0; // pantalla de sesión enviada por Convex
String shown[4];          // lo que tiene ahora la OLED

float temp = NAN, hum = NAN;
int fpCount = -1;

bool lastNetErr = false; // la última llamada falló por red (no por un error de Convex)

void handleFingerOffline(int fingerId);

// Eventos del Mega que llegan mientras esperamos otra respuesta
String pendingEvents[6];
int pendingCount = 0;

// ============================================================================
// Hora
// ============================================================================
int64_t nowMs() {
  if (haveTime) return serverOffsetMs + (int64_t)millis();
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  if (tv.tv_sec > 1700000000) return (int64_t)tv.tv_sec * 1000 + tv.tv_usec / 1000;
  return 0;
}

void setServerTime(int64_t t) {
  serverOffsetMs = t - (int64_t)millis();
  haveTime = true;
  struct timeval tv = {(time_t)(t / 1000), 0};
  settimeofday(&tv, nullptr);
}

// Fecha y hora de Lima (UTC-5) a partir del epoch
void limaParts(int64_t ms, String &date, int &hour, int &minute) {
  time_t s = (time_t)(ms / 1000) - 5 * 3600;
  struct tm t;
  gmtime_r(&s, &t);
  char buf[11];
  snprintf(buf, sizeof(buf), "%04d-%02d-%02d", t.tm_year + 1900, t.tm_mon + 1, t.tm_mday);
  date = buf;
  hour = t.tm_hour;
  minute = t.tm_min;
}

// ============================================================================
// Comunicación con el Mega
// ============================================================================
String megaBuf;

bool readMegaLine(String &out) {
  while (Mega.available()) {
    char c = Mega.read();
    if (c == '\r') continue;
    if (c == '\n') {
      out = megaBuf;
      megaBuf = "";
      if (out.length() > 0) return true;
      continue;
    }
    if (megaBuf.length() < 120) megaBuf += c;
  }
  return false;
}

String field(const String &s, int n) {
  int ini = 0;
  for (int i = 0; i < n; i++) {
    ini = s.indexOf('|', ini);
    if (ini < 0) return "";
    ini++;
  }
  int fin = s.indexOf('|', ini);
  return fin < 0 ? s.substring(ini) : s.substring(ini, fin);
}

void handleTelemetry(const String &l) {
  if (l.startsWith("T|")) {
    temp = field(l, 1).toFloat();
    hum = field(l, 2).toFloat();
  } else if (l.startsWith("BOOT|") || l.startsWith("PONG|")) {
    fpCount = field(l, 2).toInt();
    for (int i = 0; i < 4; i++) shown[i] = "\x01"; // forzar redibujo
  }
}

/** Espera una línea del Mega que empiece con `prefix`. Guarda los eventos que lleguen. */
bool waitMega(const char *prefix, unsigned long timeoutMs, String &out) {
  unsigned long t0 = millis();
  String l;
  while (millis() - t0 < timeoutMs) {
    if (readMegaLine(l)) {
      if (l.startsWith(prefix)) {
        out = l;
        return true;
      }
      if (l[0] == 'F' || l[0] == 'N') {
        if (pendingCount < 6) pendingEvents[pendingCount++] = l;
      } else {
        handleTelemetry(l);
      }
    }
    delay(2);
  }
  return false;
}

bool megaCmd(const String &cmd, const char *reply, unsigned long timeoutMs, String &out) {
  Mega.print('\n');  // descarta el ruido que haya quedado en la línea
  Mega.print(cmd);
  Mega.print('\n');
  bool ok = waitMega(reply, timeoutMs, out);
  // Entregas y registros dibujan su propia pantalla en el Mega: redibujar todo después
  if (reply[0] != 'K' && cmd[0] != 'P') {
    for (int i = 0; i < 4; i++) shown[i] = "\x01";
  }
  return ok;
}

bool megaOk(const String &cmd) {
  String r;
  return megaCmd(cmd, "K", 800, r);
}

/** Dibuja 4 líneas en la OLED (solo manda las que cambiaron). */
void showLines(const String l[4]) {
  bool changed = false;
  for (int i = 0; i < 4; i++) {
    if (l[i] != shown[i]) {
      if (megaOk("L|" + String(i) + "|" + l[i])) shown[i] = l[i];
      changed = true;
    }
  }
  if (changed) megaOk("S");
}

void showMessage(JsonArrayConst lines, unsigned long ms) {
  String l[4];
  for (int i = 0; i < 4; i++) l[i] = i < (int)lines.size() ? String((const char *)(lines[i] | "")) : "";
  showLines(l);
  busyUntil = millis() + ms;
}

void showText(const char *a, const char *b, const char *c, const char *d, unsigned long ms) {
  String l[4] = {a, b, c, d};
  showLines(l);
  busyUntil = millis() + ms;
}

void beep(int n) {
  if (n > 0) megaOk("B|" + String(n));
}

// ============================================================================
// Convex (API HTTP: /api/mutation y /api/query)
// ============================================================================
bool convexCall(const char *kind, const char *path, JsonDocument &args, JsonDocument &out) {
  lastNetErr = true;
  if (WiFi.status() != WL_CONNECTED) return false;
  WiFiClientSecure client;
  client.setInsecure(); // sin validar el certificado (ver CLAUDE.md)
  HTTPClient http;
  String url = String(CONVEX_URL) + "/api/" + kind;
  if (!http.begin(client, url)) return false;
  http.setTimeout(10000);
  http.addHeader("Content-Type", "application/json");

  JsonDocument req;
  req["path"] = path;
  req["format"] = "json";
  args["key"] = DEVICE_KEY;
  req["args"] = args;
  String body;
  serializeJson(req, body);

  int code = http.POST(body);
  if (code <= 0) {
    Serial.printf("[convex] %s fallo de red: %s\n", path, http.errorToString(code).c_str());
    http.end();
    return false;
  }
  String resp = http.getString();
  http.end();
  lastNetErr = false;

  JsonDocument doc;
  if (deserializeJson(doc, resp)) {
    Serial.printf("[convex] %s respuesta no es JSON (%d)\n", path, code);
    lastNetErr = true;
    return false;
  }
  if (String((const char *)(doc["status"] | "")) != "success") {
    Serial.printf("[convex] %s error: %s\n", path, (const char *)(doc["errorMessage"] | "?"));
    // Respuesta del servidor (no es falla de red): estamos en línea
    failures = 0;
    online = true;
    return false;
  }
  out.set(doc["value"]);
  failures = 0;
  online = true;
  return true;
}

void markFailure() {
  failures++;
  if (failures >= 3) online = false;
}

// ============================================================================
// Respaldo sin internet (LittleFS)
//   /snap.json   lo que queda de hoy por huella (de device:snapshot)
//   /queue.txt   entregas hechas sin internet (una línea JSON por evento)
//   /results.txt resultados de entregas que no se pudieron informar
// ============================================================================
JsonDocument snap;

void loadSnapshot() {
  File f = LittleFS.open("/snap.json", "r");
  if (!f) return;
  deserializeJson(snap, f);
  f.close();
}

void saveSnapshot() {
  File f = LittleFS.open("/snap.json", "w");
  if (!f) return;
  serializeJson(snap, f);
  f.close();
}

void refreshSnapshot() {
  JsonDocument args, out;
  if (convexCall("query", "device:snapshot", args, out)) {
    snap.set(out);
    saveSnapshot();
    lastSnapshotAt = millis();
    Serial.printf("[snap] %d dosis pendientes guardadas\n", (int)snap["i"].size());
  } else if (lastNetErr) {
    markFailure();
  }
}

void appendLine(const char *file, const String &line) {
  File f = LittleFS.open(file, "a");
  if (!f) return;
  f.println(line);
  f.close();
}

/** Manda la cola de entregas sin internet. */
void syncQueue() {
  if (!LittleFS.exists("/queue.txt")) return;
  File f = LittleFS.open("/queue.txt", "r");
  if (!f) return;
  JsonDocument args;
  JsonArray events = args["events"].to<JsonArray>();
  while (f.available()) {
    String l = f.readStringUntil('\n');
    l.trim();
    if (l.length() == 0) continue;
    JsonDocument e;
    if (!deserializeJson(e, l)) events.add(e);
  }
  f.close();
  if (events.size() == 0) {
    LittleFS.remove("/queue.txt");
    return;
  }
  JsonDocument out;
  if (convexCall("mutation", "device:syncOffline", args, out)) {
    Serial.printf("[sync] %d dosis informadas\n", (int)(out["saved"] | 0));
    LittleFS.remove("/queue.txt");
  }
}

/** Reintenta informar entregas cuyo resultado no llegó a Convex. */
void syncResults() {
  if (!LittleFS.exists("/results.txt")) return;
  File f = LittleFS.open("/results.txt", "r");
  if (!f) return;
  String keep;
  while (f.available()) {
    String l = f.readStringUntil('\n');
    l.trim();
    if (l.length() == 0) continue;
    JsonDocument args, out;
    if (deserializeJson(args, l)) continue;
    if (!convexCall("mutation", "device:dispenseResult", args, out) && lastNetErr) keep += l + "\n";
  }
  f.close();
  LittleFS.remove("/results.txt");
  if (keep.length()) {
    File w = LittleFS.open("/results.txt", "w");
    if (w) {
      w.print(keep);
      w.close();
    }
  }
}

// ============================================================================
// Entrega
// ============================================================================
/** Manda D|a|b|c al Mega y devuelve lo entregado y las posiciones. */
bool megaDispense(int a, int b, int c, int delivered[3], int positions[3]) {
  String r;
  if (!megaCmd("D|" + String(a) + "|" + String(b) + "|" + String(c), "R|", 120000, r)) return false;
  for (int i = 0; i < 3; i++) {
    delivered[i] = field(r, 1 + i).toInt();
    positions[i] = field(r, 4 + i).toInt();
  }
  return true;
}

void processFingerResult(JsonVariantConst out);

void handleFingerOnline(int fingerId) {
  JsonDocument args, out;
  args["fingerId"] = fingerId;
  if (!convexCall("mutation", "device:finger", args, out)) {
    if (lastNetErr) {
      markFailure();
      handleFingerOffline(fingerId); // sin internet: modo respaldo
    } else {
      showText("ERROR", "Intenta otra vez", "", "", 4000);
      beep(3);
    }
    return;
  }
  processFingerResult(out);
}

/** Muestra el mensaje del servidor y, si toca, entrega (con huella o sin huella). */
void processFingerResult(JsonVariantConst out) {
  String action = out["action"] | "";
  showMessage(out["lines"].as<JsonArrayConst>(), 4000);
  if (action != "dispense") {
    beep(out["beep"] | 1);
    return;
  }
  JsonArrayConst counts = out["counts"].as<JsonArrayConst>();
  int delivered[3], positions[3];
  if (!megaDispense(counts[0] | 0, counts[1] | 0, counts[2] | 0, delivered, positions)) {
    showText("ERROR", "El Mega no", "respondio", "", 5000);
    beep(3);
    return;
  }
  JsonDocument rargs, rout;
  rargs["dispenseId"] = (const char *)(out["dispenseId"] | "");
  JsonArray d = rargs["delivered"].to<JsonArray>();
  JsonArray p = rargs["positions"].to<JsonArray>();
  for (int i = 0; i < 3; i++) {
    d.add(delivered[i]);
    p.add(positions[i]);
  }
  if (convexCall("mutation", "device:dispenseResult", rargs, rout)) {
    showMessage(rout["lines"].as<JsonArrayConst>(), 6000);
    beep(2);
  } else {
    // Se entregó pero no se pudo avisar: se guarda para reintentar
    String l;
    rargs.remove("key");
    serializeJson(rargs, l);
    appendLine("/results.txt", l);
    showText("ENTREGA COMPLETA", "Retira tus", "pastillas", "", 6000);
    beep(2);
  }
}

void handleFingerOffline(int fingerId) {
  int64_t now = nowMs();
  String date;
  int hour, minute;
  if (now == 0) {
    showText("SIN INTERNET", "Sin hora", "No se puede", "entregar", 5000);
    beep(3);
    return;
  }
  limaParts(now, date, hour, minute);
  if (fingerId <= 0) {
    showText("HUELLA NO", "REGISTRADA", "", "", 4000);
    beep(3);
    return;
  }
  if (String((const char *)(snap["date"] | "")) != date) {
    showText("SIN INTERNET", "No hay datos", "de hoy", "Intenta mas tarde", 5000);
    beep(3);
    return;
  }
  // i = [[fingerId, hora, modulo, cantidad, clave], ...]
  JsonArray items = snap["i"].as<JsonArray>();
  int counts[3] = {0, 0, 0};
  bool any = false;
  for (JsonArray it : items) {
    if ((int)it[0] != fingerId || (int)it[1] > hour) continue;
    int m = it[2];
    if (m >= 1 && m <= 3) {
      counts[m - 1] += (int)it[3];
      any = true;
    }
  }
  if (!any) {
    showText("SIN INTERNET", "No tienes dosis", "pendientes ahora", "", 5000);
    beep(3);
    return;
  }
  showText("SIN INTERNET", "Modo respaldo", "Entregando...", "", 3000);
  int delivered[3], positions[3];
  if (!megaDispense(counts[0], counts[1], counts[2], delivered, positions)) {
    showText("ERROR", "El Mega no", "respondio", "", 5000);
    return;
  }
  // Registrar las claves de los módulos que entregaron completo y quitarlas del respaldo
  JsonDocument ev;
  ev["f"] = fingerId;
  ev["ts"] = now;
  JsonArray k = ev["k"].to<JsonArray>();
  JsonArray p = ev["p"].to<JsonArray>();
  for (int i = 0; i < 3; i++) p.add(positions[i]);
  for (int idx = items.size() - 1; idx >= 0; idx--) {
    JsonArray it = items[idx];
    if ((int)it[0] != fingerId || (int)it[1] > hour) continue;
    int m = it[2];
    if (m < 1 || m > 3 || delivered[m - 1] < counts[m - 1]) continue;
    k.add((const char *)it[4]);
    items.remove(idx);
  }
  saveSnapshot();
  String line;
  serializeJson(ev, line);
  appendLine("/queue.txt", line);
  showText("ENTREGA COMPLETA", "(sin internet)", "Retira tus", "pastillas", 6000);
  beep(2);
}

void handleMegaEvent(const String &l) {
  if (l[0] == 'F') handleFingerOnline(field(l, 1).toInt());
  else if (l[0] == 'N') {
    if (online) handleFingerOnline(0);
    else {
      showText("HUELLA NO", "REGISTRADA", "", "", 4000);
      beep(3);
    }
  } else handleTelemetry(l);
  nextPollAt = millis() + 300; // refrescar pronto la pantalla de sesión
}

// ============================================================================
// Comandos de Convex (home, enroll, delete_finger)
// ============================================================================
void runCommand(JsonObjectConst c) {
  String kind = c["kind"] | "";
  String id = c["id"] | "";
  JsonDocument args, out;
  args["commandId"] = id;
  String r;
  if (kind == "home") {
    int m = c["module"] | 0;
    showText("RECARGA", m == 0 ? "Todos los modulos" : ("Modulo " + String(m)).c_str(), "Servo a 0 grados", "", 3000);
    bool ok = megaCmd("H|" + String(m), "HOMED|", 15000, r);
    args["ok"] = ok;
    if (ok) {
      JsonArray p = args["positions"].to<JsonArray>();
      for (int i = 0; i < 3; i++) p.add(field(r, 1 + i).toInt());
    }
  } else if (kind == "enroll") {
    int f = c["fingerId"] | 0;
    bool got = megaCmd("E|" + String(f), "ENR|", 90000, r);
    String st = field(r, 1);
    args["ok"] = got && st == "OK";
    args["fingerId"] = f;
    if (!got) args["info"] = "TIMEOUT";
    else if (st == "DUP") args["info"] = "DUP:" + field(r, 3);
    else if (st == "ERR") args["info"] = field(r, 3);
  } else if (kind == "delete_finger") {
    int f = c["fingerId"] | 0;
    bool ok = megaCmd("X|" + String(f), "DEL|", 5000, r) && field(r, 1) == "OK";
    args["ok"] = ok;
  } else {
    return;
  }
  for (int tries = 0; tries < 3; tries++) {
    if (convexCall("mutation", "device:commandResult", args, out)) {
      JsonArrayConst lines = out["lines"].as<JsonArrayConst>();
      if (lines.size() > 0) {
        showMessage(lines, 5000);
        beep(kind == "enroll" && args["ok"].as<bool>() ? 2 : 0);
      }
      return;
    }
    delay(1000);
  }
}

// ============================================================================
// Poll
// ============================================================================
void poll() {
  JsonDocument args, out;
  if (millis() - lastTeleAt > 60000 || lastTeleAt == 0) {
    if (!isnan(temp)) args["temp"] = temp;
    if (!isnan(hum)) args["hum"] = hum;
    args["rssi"] = WiFi.RSSI();
    args["fw"] = FW_VERSION;
    if (fpCount >= 0) args["fpCount"] = fpCount;
    lastTeleAt = millis();
  }
  if (!convexCall("mutation", "device:poll", args, out)) {
    if (lastNetErr) markFailure();
    else showText("ERROR CONVEX", "Revisa DEVICE_KEY", "y CONVEX_URL", "(monitor serie)", 4000);
    nextPollAt = millis() + 5000;
    return;
  }
  setServerTime(out["t"].as<int64_t>());
  pollEvery = out["next"] | 8000;
  nextPollAt = millis() + pollEvery;

  JsonVariantConst scr = out["screen"];
  if (scr.isNull()) {
    scrExpiresAt = 0;
  } else {
    scrExpiresAt = scr["expiresAt"].as<int64_t>();
    JsonArrayConst lines = scr["lines"].as<JsonArrayConst>();
    for (int i = 0; i < 4; i++) scrLines[i] = i < (int)lines.size() ? String((const char *)(lines[i] | "")) : "";
  }
  // Huellero deshabilitado: el servidor manda la entrega directamente
  if (!out["dispense"].isNull()) processFingerResult(out["dispense"]);
  for (JsonObjectConst c : out["commands"].as<JsonArrayConst>()) runCommand(c);
}

// ============================================================================
// Pantalla de reposo / de sesión
// ============================================================================
void updateScreen() {
  if (millis() < busyUntil || millis() - lastScreenAt < 500) return;
  lastScreenAt = millis();
  String l[4];
  int64_t now = nowMs();
  if (scrExpiresAt > now && now > 0) {
    long secs = (long)((scrExpiresAt - now + 999) / 1000);
    for (int i = 0; i < 4; i++) {
      l[i] = scrLines[i];
      l[i].replace("{s}", String(secs));
    }
  } else {
    String date;
    int h = 0, m = 0;
    char hm[24] = "--:--";
    if (now > 0) {
      limaParts(now, date, h, m);
      snprintf(hm, sizeof(hm), "%02d:%02d  %s/%s", h, m, date.substring(8, 10).c_str(), date.substring(5, 7).c_str());
    }
    l[0] = "DISPENSADOR";
    l[1] = hm;
    l[2] = isnan(temp) ? String("Temp: --") : String(String(temp, 1) + "C  Hum " + String(hum, 0) + "%");
    l[3] = WiFi.status() != WL_CONNECTED ? "SIN WIFI" : online ? "Coloca tu huella" : "SIN INTERNET";
  }
  showLines(l);
}

// ============================================================================
void connectWiFi() {
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  showText("WIFI", "Conectando a:", WIFI_SSID, "", 0);
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 20000) delay(250);
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("[wifi] conectado, IP %s\n", WiFi.localIP().toString().c_str());
    configTime(0, 0, "pool.ntp.org", "time.google.com");
  } else {
    Serial.println("[wifi] no se pudo conectar");
  }
}

void setup() {
  Serial.begin(115200);
  Mega.begin(MEGA_BAUD, SERIAL_8N1, MEGA_RX, MEGA_TX);
  // El Mega solo baja la línea; este pull-up la sube a 3,3 V
  gpio_pullup_en((gpio_num_t)MEGA_RX);
  delay(300);
  Serial.println("Dispensador ESP32 " FW_VERSION);
  if (!LittleFS.begin(true)) Serial.println("[fs] LittleFS no disponible");
  loadSnapshot();
  for (int i = 0; i < 4; i++) shown[i] = "\x01";
  String r;
  while (Mega.available()) Mega.read();  // ruido del arranque
  if (megaCmd("P", "PONG|", 2000, r)) handleTelemetry(r);
  else Serial.println("[mega] no responde (revise D16/D17 y GND)");
  connectWiFi();
  nextPollAt = millis();
}

void loop() {
  // 1) Eventos del Mega (primero los que llegaron mientras esperábamos)
  while (pendingCount > 0) {
    String e = pendingEvents[0];
    for (int i = 1; i < pendingCount; i++) pendingEvents[i - 1] = pendingEvents[i];
    pendingCount--;
    handleMegaEvent(e);
  }
  String l;
  if (readMegaLine(l)) handleMegaEvent(l);

  // 2) WiFi
  static unsigned long lastWifiTry = 0;
  if (WiFi.status() != WL_CONNECTED && millis() - lastWifiTry > 15000) {
    lastWifiTry = millis();
    WiFi.disconnect();
    WiFi.begin(WIFI_SSID, WIFI_PASS);
    online = false;
  }

  // 3) Poll a Convex
  if (WiFi.status() == WL_CONNECTED && (long)(millis() - nextPollAt) >= 0) {
    bool wasOnline = online;
    poll();
    if (online && !wasOnline) {
      syncQueue();
      syncResults();
      refreshSnapshot();
    }
  }

  // 4) Respaldo cada 10 minutos
  if (online && millis() - lastSnapshotAt > 600000) {
    refreshSnapshot();
    syncResults();
  }

  // 5) Latido al Mega cada 10 s (si no, muestra "SIN CONEXION") y número de huellas
  static unsigned long lastPing = 0;
  if (millis() - lastPing > 10000 && millis() >= busyUntil) {
    lastPing = millis();
    String r;
    if (megaCmd("P", "PONG|", 1000, r)) fpCount = field(r, 2).toInt();
  }

  // 6) Pantalla
  updateScreen();
  delay(5);
}

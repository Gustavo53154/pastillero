/*
 * UART del Mega (5 V) hacia equipos de 3,3 V SIN resistencias.
 *
 * El pin TX nunca entrega 5 V: para un 0 baja la línea a GND y para un 1 la
 * suelta (entrada), y el pull-up del receptor la sube a 3,3 V. La recepción
 * sigue usando el UART normal. Necesita Timer1 libre corriendo a F_CPU
 * (ver iniciarTimerLineas).
 */
#pragma once
#include <Arduino.h>

inline void iniciarTimerLineas() {
  TCCR1A = 0;
  TCCR1B = _BV(CS10);  // sin prescaler: 16 cuentas por microsegundo
}

class LineaAbierta : public Stream {
 public:
  LineaAbierta(HardwareSerial &uart, volatile uint8_t &ddr, volatile uint8_t &port,
               uint8_t bit, volatile uint8_t &ucsrb, uint8_t txen)
      : _uart(uart), _ddr(ddr), _port(port), _mask(_BV(bit)), _ucsrb(ucsrb), _txen(_BV(txen)) {}

  void begin(uint32_t baud) {
    uint8_t s = SREG;
    cli();
    _uart.begin(baud);
    _ucsrb &= ~_txen;  // el UART suelta el pin TX
    _ddr &= ~_mask;    // entrada: línea libre
    _port &= ~_mask;   // sin pull-up interno a 5 V
    SREG = s;
    _ciclos = F_CPU / baud;
  }
  void end() { _uart.end(); }

  int available() override { return _uart.available(); }
  int read() override { return _uart.read(); }
  int peek() override { return _uart.peek(); }
  void flush() override {}

  size_t write(uint8_t b) override {
    uint16_t trama = ((uint16_t)b << 1) | 0x200;  // start, 8 datos, stop
    uint16_t t = ahora() + 160;
    for (uint8_t i = 0; i < 10; i++) {
      // Las interrupciones solo se apagan unos microsegundos antes de cada
      // flanco, para no hacer temblar los servos.
      esperar(t - 96);
      uint8_t s = SREG;
      cli();
      while ((int16_t)(TCNT1 - t) < 0) {
      }
      if (trama & 1) _ddr &= ~_mask;
      else _ddr |= _mask;
      SREG = s;
      trama >>= 1;
      t += _ciclos;
    }
    esperar(t);  // duración del bit de parada
    return 1;
  }
  using Print::write;

 private:
  static uint16_t ahora() {
    uint8_t s = SREG;
    cli();
    uint16_t v = TCNT1;
    SREG = s;
    return v;
  }
  static void esperar(uint16_t t) {
    while ((int16_t)(ahora() - t) < 0) {
    }
  }

  HardwareSerial &_uart;
  volatile uint8_t &_ddr;
  volatile uint8_t &_port;
  const uint8_t _mask;
  volatile uint8_t &_ucsrb;
  const uint8_t _txen;
  uint16_t _ciclos = 278;
};

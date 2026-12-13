// main.cc - a teletext display: pages from the serial line, drawn whole.
//
//   tools/fcc -Os -T ld/fructus-writethru.ld -Iteletext teletext/main.cc \
//     teletext/rx.cc teletext/screen.cc teletext/font.cc -o build/teletext
//
// Each page that comes is drawn into the buffer not shown, which is then
// shown at the next vertical sync, and the other buffer is drawn next time.
// A page with flashing in it is drawn again at each change of the flash's
// phase.  Every page is drawn whole, 9-14 ms of a 16.7 ms frame: what that
// costs is printed with -DTELETEXT_TIMING.
//
// AN EVENT LOOP, fructus/events.h: main sets the display up, registers two
// handlers and gives itself over to events_run.  The bytes from the line
// come as EVENT_RX, and a page they complete is drawn at once; the display's
// line 480, in the front porch, comes once a frame as EVENT_LINE, and is the
// clock the flashing keeps.  Both have the display's state as their
// context.  The getters, events_uart_rx and events_display_line, are what
// link the two drivers.
#include "rx.h"
#include "screen.h"

#include <fructus/cycles.h>
#include <fructus/display.h>
#include <fructus/events.h>
#include <fructus/uart.h>

using namespace teletext;

namespace {

// Flashing: 0.75 Hz, on 3 parts to off 1 - on a second, off a third.  The
// processor runs on the pixel clock, which is the UART's too: 25.125 MHz
// from the PLL, the nearest it comes to VGA's 25.175.
constexpr uint32_t CLOCK = FRUCTUS_UART_CLOCK_HZ, FLASH_ON = CLOCK, FLASH_OFF = CLOCK / 3;

// The line whose event is the frame's tick: a multiple of 8, after the
// picture.
constexpr int16_t TICK_LINE = 480;

struct Display {
  bool show_a = false;          // which buffer is shown; WRITETHRU writes the other
  const Page *page = nullptr;   // the page shown: rx.cc leaves it until the next
  bool flashes = false;         // the page has flashing in it
  bool flash_on = true;         // the phase
  uint32_t flash_at = 0;        // when the phase last changed
};

Display display;

// Show the other buffer, and write to the one that was shown, once the
// change has taken effect: until then, stores above 0x8000 go to the code.
void flip(Display &d) {
  d.show_a = !d.show_a;
  DISPLAY_MODE = (d.show_a ? DISPLAY_SHOW_A : 0) | DISPLAY_WRITETHRU;
  display_sync();
}

#ifdef TELETEXT_TIMING
void number(uint32_t v) {
  char digits[10];
  int n = 0;
  do digits[n++] = '0' + v % 10; while (v /= 10);
  while (n) fructus_uart_putc(digits[--n]);
}
#endif

void draw(Display &d) {
#ifdef TELETEXT_TIMING
  uint32_t start = fructus_cycles();
#endif
  d.flashes = draw_page(d.page->text, d.flash_on);
#ifdef TELETEXT_TIMING
  uint32_t took = fructus_cycles() - start;
#endif
  flip(d);
#ifdef TELETEXT_TIMING
  number(took);
  fructus_uart_putc('\n');
#endif
}

// EVENT_RX: the bytes into the page being received, and a page completed
// drawn.
void bytes(struct event *e, void *context) {
  Display &d = *static_cast<Display *>(context);
  if (const Page *p = receive(e->data, e->length)) {
    d.page = p;
    draw(d);
  }
}

// EVENT_LINE, once a frame: the flashing's phase, and a page with flashing
// in it drawn again when it changes.
void tick(struct event *, void *context) {
  Display &d = *static_cast<Display *>(context);
  uint32_t period = d.flash_on ? FLASH_ON : FLASH_OFF;
  if (fructus_cycles() - d.flash_at < period) return;
  d.flash_at += period;
  d.flash_on = !d.flash_on;
  if (d.flashes) draw(d);
}

}  // namespace

int main() {
  setup_display();
  flip(display);      // A shown, B written
  setup_buffer();
  flip(display);      // B shown, A written
  setup_buffer();
  display.flash_at = fructus_cycles();

  events_on(events_uart_rx(), bytes, &display);
  events_on(events_display_line(), tick, &display);
  fructus_events.line[0] = TICK_LINE;
  DISPLAY_LINE_IRQ_WORD = DISPLAY_LINE_IRQ_ON;
  events_run();
}

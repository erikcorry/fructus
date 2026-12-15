// label.h - the keyboard's layout flashed up in a corner: label.cc.
#pragma once

#include <fructus/events.h>

namespace terminal {

// The line of the label's events, fructus_events.line[1]: the first after
// the picture, so the sprite changes out of sight.
constexpr int16_t LABEL_LINE = 480;

// The sprite's patterns and colours; once, at start.
void label_setup();

// EVENT_LAYOUT's handler: the label, from LABEL_LINE's next event, and the
// line interrupt on for it.
void label_layout(struct event *e, void *);

// At LABEL_LINE's event.  True when the label has just gone, and the line
// interrupt is no longer wanted for it.
bool label_line();

// Whether the label wants the line interrupt.
inline bool label_shown() { return fructus_events.line[1] != EVENT_NO_LINE; }

}  // namespace terminal

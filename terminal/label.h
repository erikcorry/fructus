// label.h - the keyboard's layout flashed up in a corner: label.cc.
#pragma once

#include <fructus/events.h>

namespace terminal {


// The sprite's patterns and colours; once, at start.
void label_setup();

// An EVENT_LAYOUT: the label, from the next label_blank.
void label_layout(const struct event_layout *l);

// Once a frame in the vertical blank, so that the sprite changes out of
// sight.  Whether the label wants the next.
bool label_blank();

}  // namespace terminal

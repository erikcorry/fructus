/* fructus/pointer.h - a mouse pointer, an arrow, in sprite 0.

   For a program that has events_usb_mouse's EVENT_MOUSE and wants an arrow
   on the screen for it: crt/pointer.c, a member of libc.a of its own.

       pointer_setup ();                          once

       at an EVENT_MOUSE:  pointer_move (m);
       at line 480's EVENT_LINE:  pointer_blank ();

   pointer_move adds the movement to fructus_pointer's place, as it is, with
   no acceleration, and keeps it on the screen; pointer_blank moves the
   sprite there.  `changed' says that it has something to do, so a program
   that keeps the line interrupt off may have it on only then.  The arrow is
   not shown until the mouse first moves, nor from pointer_hide until it
   moves again.

   It is black with a white outline, so that it shows on any colour, and
   its tip is at (x, y).  Sprite 0, pattern 0 and the sprite colours 14 and
   15 are the pointer's.  */

#ifndef FRUCTUS_POINTER_H
#define FRUCTUS_POINTER_H

#include <fructus/events.h>

#ifdef __cplusplus
extern "C" {
#endif

struct fructus_pointer {
  int16_t x, y;                /* 0-639 and 0-479, from the middle */
  uint8_t shown;
  uint8_t changed;             /* since the sprite was last written */
};

extern struct fructus_pointer fructus_pointer;

/* The arrow's pattern and colours.  */
void pointer_setup (void);

void pointer_move (const struct event_mouse *m);

void pointer_hide (void);

/* The sprite, if it has changed.  Meant for the vertical blank, but a
   handler may be late: the sprite is then written only if the beam is above
   both its old place and its new or below both, and otherwise left for the
   next frame, `changed' still set, so that it is never torn, nor shown
   twice in a frame or not at all.  */
void pointer_blank (void);

#ifdef __cplusplus
}
#endif

#endif

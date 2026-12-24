/* screen.h - what the updater shows: the sections, what it is doing, J11's
   pins 1-2, and when not to unplug the board.  updater/screen.cc.  */
#ifndef UPDATER_SCREEN_H
#define UPDATER_SCREEN_H

#include <stdint.h>
#include <fructus/chooser.h>

#ifdef __cplusplus
extern "C" {
#endif

/* The start of a descriptor, struct chooser_entry.  */
struct head {
  char magic[8];
  uint8_t id[8], version, kind, skip[14];
  char name[2][CHOOSER_FIELD];
  char version_text[CHOOSER_FIELD];
};

/* DFU's numbers for what went wrong, as the PC is told them; dfu-util has a
   sentence for each, and the screen one of its own.  */
enum { OK = 0, NOT_FOR_HERE = 1, NOT_A_PACKAGE = 2, MAY_NOT_WRITE = 3, NOT_ERASED = 5,
       NOT_VERIFIED = 7, TOO_LONG = 8, TOO_SHORT = 9, NO_ROOM = 11, UNEXPECTED = 15 };

enum { SCREEN_READY, SCREEN_RECEIVING, SCREEN_WIPING, SCREEN_COPYING,
       SCREEN_INSTALLED, SCREEN_WIPED, SCREEN_STOPPED, SCREEN_FAILED };

void screen_start (void);
/* What is happening to a section.  The file's name is by screen_file, before.  */
void screen_say (uint8_t what, uint8_t section, uint8_t why);
void screen_file (const char name[2][CHOOSER_FIELD]);
/* How far it is, of the whole.  */
void screen_progress (uint32_t at, uint32_t whole);
/* A copy into section k has been given up, and left it broken.  */
void screen_damaged (uint8_t k);
/* A little of the drawing, and of reading the sections' names, if the flash
   is free for that.  */
void screen_work (int flash_free);
/* All that has been said is on the screen.  */
int screen_is_up (void);

#ifdef __cplusplus
}
#endif

#endif

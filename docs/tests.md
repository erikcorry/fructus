# Tests

The suite is layered, and each layer catches something the one below it cannot.

- **It assembles.** Proves an encoding exists. Says nothing about whether it is
  the right one.
- **It round-trips.** [`tests/roundtrip.mjs`](../tests/roundtrip.mjs) assembles, decodes with
  [`tools/decode.js`](../tools/decode.js), re-assembles, and compares bytes. Two independent readings
  of the encoding checked against each other — this catches a field gathered in
  the wrong order or a signed immediate read unsigned, which validate clean and
  round-trip wrong.
- **It computes the right answer.** [`tests/sim-check.mjs`](../tests/sim-check.mjs) runs the actual
  assembled bytes on the simulator against an independently computed answer —
  not another transcription of the algorithm.
- **It survives every placement.** [`tests/libc-check.mjs`](../tests/libc-check.mjs) runs `libc/` against
  a reference built from a snapshot rather than a second copy of the algorithm,
  sweeping every overlap of source and destination in a window, at two bases and
  across the 0x8000 sign boundary. Two things the sweep depends on are asserted
  rather than assumed: no placement may leave the window, and the fill may not
  resemble a shifted copy of itself — a fill with a period, or merely with runs
  of equal bytes, makes a wrong-direction copy invisible. It also checks which
  loop `memmove` picked, since a version that always copies downwards writes
  exactly the right bytes and is three times slower.



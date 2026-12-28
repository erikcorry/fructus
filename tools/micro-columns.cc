// =============================================================================
// micro-columns.cc - which bits of the microcoded core's ROM a LUT can make
// =============================================================================
//
//   g++ -O3 -march=native -o build/micro-columns tools/micro-columns.cc
//   node tools/gen-micro.js --bits > build/micro-bits.txt
//   build/micro-columns build/micro-bits.txt SEED SECONDS [DIRECT...] > recipe
//
// The microprogram's word is wide and mostly don't-cares, and a block RAM
// holds eight columns of it.  A bit need not be in the ROM if it is a
// function of at most four others of the same word, or of the word's address,
// which rtl/micro/rom.sv keeps in flops: it is one LUT behind the ROM then.
// This looks for the fewest columns left.
//
// First bits that never disagree are merged, as one column.  Then each
// column in turn, in a random order, goes if a function of the columns still
// there gives it.  A function's inputs must be known wherever its output
// matters, which spends don't-cares other functions could have used, so of
// all the sets of inputs that will do it takes the one that spends the fewest,
// a column not yet an input to anything counting NEW more.  Many seeds find
// many answers; the fewest columns wins.
//
// DIRECT are fields to leave in the ROM, for being on the slowest paths.
//
// THE RECIPE, printed at each improvement, the last the best, goes into
// tools/micro-columns.txt: a line for each column kept, `rom' and its bits,
// and then one for each made, `lut', its bits, `<-' and its inputs' first
// bits.  tools/gen-micro.js follows it, checks every word, and keeps in the
// ROM what no longer fits after a change to the microprogram.
// =============================================================================

#include <algorithm>
#include <chrono>
#include <cstring>
#include <fstream>
#include <iostream>
#include <numeric>
#include <random>
#include <set>
#include <string>
#include <vector>
using namespace std;

static const int WORDS = 512, NEW = 60, MOST = 4;
struct Col {
  vector<string> bits;
  vector<signed char> v;                // a word's value, -1 where it does not matter
  bool direct = false, addr = false, gone = false;
  int used = 0;
};
struct Fit { int cost = 1 << 30; vector<int> in; vector<pair<int, int>> fill; };

// Whether column t is a function of columns `in', and at what cost; `fill'
// is the pattern each word with an unknown input is to have.  The words are
// taken in order, those with every input known first, as gen-micro.js does.
static bool fits(const vector<Col> &m, const Col &t, const vector<int> &rows, const vector<int> &in, Fit &best) {
  signed char out[1 << MOST];
  memset(out, -1, sizeof out);
  int k = in.size(), nx = 0;
  static int unknown[WORDS];
  for (int i : rows) {
    int p = 0; bool x = false;
    for (int j = 0; j < k; j++) { int q = m[in[j]].v[i]; if (q < 0) x = true; else p |= q << j; }
    if (x) { unknown[nx++] = i; continue; }
    if (out[p] < 0) out[p] = t.v[i]; else if (out[p] != t.v[i]) return false;
  }
  int cost = 0;
  for (int j = 0; j < k; j++) { const Col &c = m[in[j]]; if (!c.used && !c.direct && !c.addr) cost += NEW; }
  vector<pair<int, int>> fill;
  for (int n = 0; n < nx; n++) {
    int i = unknown[n], known = 0, open = 0, p = -1, empty = -1;
    for (int j = 0; j < k; j++) { int q = m[in[j]].v[i]; if (q < 0) open |= 1 << j, cost++; else known |= q << j; }
    for (int s = open;; s = (s - 1) & open) {
      if (out[known | s] == t.v[i]) { p = known | s; break; }
      if (out[known | s] < 0 && empty < 0) empty = known | s;
      if (!s) break;
    }
    if (p < 0) p = empty;
    if (p < 0) return false;
    out[p] = t.v[i];
    fill.push_back({i, p});
  }
  if (cost < best.cost) best = {cost, in, fill};
  return true;
}

int main(int argc, char **argv) {
  if (argc < 4) { cerr << "usage: micro-columns bits.txt SEED SECONDS [DIRECT...]\n"; return 2; }
  ifstream f(argv[1]);
  vector<Col> raw;
  for (string name, s; f >> name >> s;) {
    Col c; c.bits = {name};
    for (char ch : s) c.v.push_back(ch == 'x' ? -1 : ch - '0');
    raw.push_back(c);
  }
  set<string> direct(argv + 4, argv + argc);
  for (Col &c : raw) c.direct = direct.count(c.bits[0].substr(0, c.bits[0].find('.')));
  auto cares = [](const Col &c) { return count_if(c.v.begin(), c.v.end(), [](int q) { return q >= 0; }); };
  stable_sort(raw.begin(), raw.end(), [&](const Col &p, const Col &q) { return cares(p) > cares(q); });

  int fewest = 1 << 30;
  auto t0 = chrono::steady_clock::now();
  auto over = [&] { return chrono::duration<double>(chrono::steady_clock::now() - t0).count() > atof(argv[3]); };
  for (unsigned seed = atoi(argv[2]); !over(); seed++) {
    mt19937 r(seed);
    vector<Col> order = raw, m;
    for (size_t i = 0; i + 1 < order.size(); i++) if (r() % 4 == 0) swap(order[i], order[i + 1]);
    for (const Col &c : order) {
      Col *home = nullptr;
      for (Col &y : m) {
        if (y.direct != c.direct) continue;
        bool ok = true;
        for (int i = 0; i < WORDS && ok; i++) ok = c.v[i] < 0 || y.v[i] < 0 || c.v[i] == y.v[i];
        if (ok) { home = &y; break; }
      }
      if (!home) { m.push_back(c); continue; }
      for (int i = 0; i < WORDS; i++) if (home->v[i] < 0) home->v[i] = c.v[i];
      home->bits.push_back(c.bits[0]);
    }
    int left = m.size();
    vector<int> turn;
    for (int i = 0; i < left; i++) if (!m[i].direct) turn.push_back(i);
    shuffle(turn.begin(), turn.end(), r);
    for (int b = 0; b < 9; b++) {
      Col a; a.addr = true; a.bits = {"addr." + to_string(b)};
      for (int i = 0; i < WORDS; i++) a.v.push_back(i >> b & 1);
      m.push_back(a);
    }
    string luts;
    for (int t : turn) {
      if (over()) break;
      if (m[t].used) continue;
      vector<int> rows, cand;
      for (int i = 0; i < WORDS; i++) if (m[t].v[i] >= 0) rows.push_back(i);
      for (int i = 0; i < (int)m.size(); i++) if (i != t && !m[i].gone) cand.push_back(i);
      Fit best;
      for (int k = 1; k <= MOST && best.cost >= NEW; k++) {
        vector<int> ix(k), in(k);
        iota(ix.begin(), ix.end(), 0);
        for (int n = cand.size();;) {
          for (int j = 0; j < k; j++) in[j] = cand[ix[j]];
          fits(m, m[t], rows, in, best);
          int j = k - 1;
          while (j >= 0 && ix[j] == n - k + j) j--;
          if (j < 0) break;
          ix[j]++;
          for (int l = j + 1; l < k; l++) ix[l] = ix[l - 1] + 1;
        }
      }
      if (best.in.empty()) continue;
      for (auto [i, p] : best.fill)
        for (size_t j = 0; j < best.in.size(); j++) { auto &q = m[best.in[j]].v[i]; if (q < 0) q = p >> j & 1; }
      m[t].gone = true; left--;
      luts += "lut";
      for (auto &b : m[t].bits) luts += " " + b;
      luts += " <-";
      for (int q : best.in) { m[q].used++; luts += " " + m[q].bits[0]; }
      luts += "\n";
    }
    if (left < fewest && !over()) {
      fewest = left;
      cout << "# " << left << " columns, seed " << seed << (direct.empty() ? "" : "; in the ROM for speed:");
      for (auto &d : direct) cout << ' ' << d;
      cout << '\n';
      for (Col &c : m) if (!c.gone && !c.addr) { cout << "rom"; for (auto &b : c.bits) cout << ' ' << b; cout << '\n'; }
      cout << luts << '\n' << flush;
    }
  }
}

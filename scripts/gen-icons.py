#!/usr/bin/env python3
"""Generates public/icons.js: one pixel-art (12x12, 3-colour) SVG icon set for the Mini App.
Colours: 1 = main violet, 2 = deep purple, 3 = white highlight (theme variables --px-a/b/c)."""
import json, math, pathlib

N = 12
class G:
    def __init__(s): s.g = [[0]*N for _ in range(N)]
    def px(s, x, y, c=1):
        if 0 <= x < N and 0 <= y < N: s.g[y][x] = c
        return s
    def rect(s, x, y, w, h, c=1):
        for j in range(y, y+h):
            for i in range(x, x+w): s.px(i, j, c)
        return s
    def disc(s, cx, cy, r, c=1):
        for y in range(N):
            for x in range(N):
                if (x+.5-cx)**2 + (y+.5-cy)**2 <= r*r: s.px(x, y, c)
        return s
    def line(s, pts, c=1, thick=1):
        for (x, y) in pts:
            for t in range(thick): s.px(x, y+t, c)
        return s
    def rows(s): return [''.join('.123'[v] for v in r) for r in s.g]

icons = {}
def icon(name):
    def deco(f):
        g = G(); f(g); icons[name] = g.rows(); return f
    return deco

@icon('vote')
def _(g):
    g.rect(4,0,4,4,3); g.rect(5,1,2,1,2)
    g.rect(0,4,12,8,1); g.rect(1,5,10,6,2); g.rect(3,6,6,1,3)
@icon('stats')
def _(g):
    for x0, top in ((0,8),(4,5),(8,2)):
        g.rect(x0,top,3,1,3); g.rect(x0,top+1,3,10-top,1)
        for y in range(top+1,11): g.px(x0+2,y,2)
    g.rect(0,11,12,1,2)
@icon('idea')
def _(g):
    g.rect(3,0,6,1,1); g.rect(2,1,8,5,1); g.rect(3,6,6,1,1); g.rect(4,7,4,1,1)
    g.rect(3,2,1,2,3); g.px(4,1,3)
    g.rect(4,8,4,1,2); g.rect(4,9,4,1,3); g.rect(5,10,2,1,2)
@icon('bell')
def _(g):
    g.rect(5,0,2,1,1); g.rect(4,1,4,1,1); g.rect(3,2,6,4,1); g.rect(2,6,8,2,1); g.rect(1,8,10,1,1)
    g.rect(4,3,1,3,3); g.rect(5,9,2,2,3)
@icon('laptop')
def _(g):
    g.rect(1,1,10,7,1); g.rect(2,2,8,5,2); g.px(3,3,3); g.px(4,4,3)
    g.rect(0,9,12,2,1); g.rect(4,10,4,1,2)
@icon('tasks')
def _(g):
    for y in (0,4,8):
        g.rect(0,y,3,3,3); g.px(1,y+1,2)
        g.rect(4,y,8,1,1); g.rect(4,y+1,5,1,2)
@icon('gear')
def _(g):
    g.rect(4,0,4,12,1); g.rect(0,4,12,4,1); g.rect(2,2,8,8,1)
    g.rect(4,4,4,4,2); g.rect(5,5,2,2,3)
@icon('megaphone')
def _(g):
    g.rect(0,4,3,4,1); g.rect(3,3,2,6,1); g.rect(5,2,2,8,1); g.rect(7,1,3,10,1); g.rect(10,0,2,12,2)
    g.rect(1,8,2,3,2); g.px(1,5,3)
@icon('calendar')
def _(g):
    g.rect(1,2,10,10,3); g.rect(1,2,10,3,1); g.rect(3,0,1,3,2); g.rect(8,0,1,3,2)
    for x in (3,6): 
        for y in (6,8): g.rect(x,y,2,1,1)
    g.rect(1,11,10,1,2)
@icon('note')
def _(g):
    g.rect(2,0,8,12,3); g.rect(3,2,6,1,1); g.rect(3,4,6,1,1); g.rect(3,6,6,1,1); g.rect(3,8,3,1,1); g.rect(2,11,8,1,2)
@icon('pin')
def _(g):
    g.rect(3,0,6,2,1); g.rect(4,2,4,3,1); g.rect(2,5,8,1,1); g.rect(5,6,2,5,3); g.px(4,2,3)
@icon('spk_on')
def _(g):
    g.rect(0,4,3,4,1); g.rect(3,3,1,6,1); g.rect(4,2,1,8,1); g.rect(5,1,1,10,1)
    g.rect(8,4,1,4,3); g.rect(10,2,1,8,3)
@icon('spk_off')
def _(g):
    g.rect(0,4,3,4,1); g.rect(3,3,1,6,1); g.rect(4,2,1,8,1); g.rect(5,1,1,10,1)
    for i in range(4): g.px(8+i,4+i,3); g.px(11-i,4+i,3)
@icon('crown')
def _(g):
    g.rect(0,2,2,3,1); g.rect(5,1,2,4,1); g.rect(10,2,2,3,1); g.rect(0,5,12,4,1); g.rect(0,9,12,2,2)
    g.px(3,7,3); g.px(6,7,3); g.px(9,7,3); g.px(5,2,3)
@icon('check')
def _(g):
    for i in range(4): g.rect(1+i,5+i,2,2,1)          # short stroke going down
    for i in range(7): g.rect(4+i,8-i,2,2,1)          # long stroke going up
    g.px(1,5,3); g.px(10,2,3)
@icon('cross')
def _(g):
    for i in range(1,11):
        g.rect(i,i,2,1,1); g.rect(10-i,i,2,1,1)
    g.px(1,1,3); g.px(10,1,3)
@icon('warn')
def _(g):
    for y in range(10):
        w = 2 + y*2 if y < 5 else 12; 
    for y in range(11):
        w = 1 + y; x0 = 6 - (w+1)//2
        g.rect(x0, y, min(w,12), 1, 1)
    g.rect(5,3,2,4,3); g.rect(5,8,2,1,3)
@icon('trash')
def _(g):
    g.rect(4,0,4,2,1); g.rect(1,2,10,1,1); g.rect(2,3,8,9,1); g.rect(4,5,1,5,2); g.rect(7,5,1,5,2)
@icon('spark')
def _(g):
    g.rect(5,0,2,12,1); g.rect(0,5,12,2,1); g.rect(4,4,4,4,3)
@icon('send')
def _(g):
    g.rect(0,4,7,4,1); g.rect(1,5,5,1,3)
    for x,(t,h) in enumerate([(1,10),(2,8),(3,6),(4,4),(5,2)]): g.rect(7+x,t,1,h,1)
@icon('hourglass')
def _(g):
    for y in range(5):
        g.rect(y, y, 12-2*y, 1, 1) if y else g.rect(1,0,10,1,3)
    for y in range(5):
        g.rect(y, 11-y, 12-2*y, 1, 1) if y else g.rect(1,11,10,1,3)
    g.rect(5,5,2,2,2)
@icon('square')
def _(g):
    g.rect(1,1,10,10,1); g.rect(2,2,8,8,0)
@icon('disk')
def _(g):
    g.rect(1,1,10,3,3); g.rect(1,4,10,6,1); g.rect(1,10,10,1,2); g.px(8,7,3); g.px(9,7,3)
@icon('monitor')
def _(g):
    g.rect(0,1,12,8,1); g.rect(1,2,10,6,2); g.px(2,3,3); g.px(3,4,3); g.rect(5,9,2,1,1); g.rect(3,10,6,1,1)
@icon('clock')
def _(g):
    g.disc(6,6,5.6,1); g.disc(6,6,4.2,2); g.rect(5,2,2,5,3); g.rect(6,6,3,1,3)
@icon('chip')
def _(g):
    g.rect(2,2,8,8,1); g.rect(4,4,4,4,2); g.px(5,5,3)
    for i in (3,5,7,9):
        g.px(i,0,3); g.px(i,1,2); g.px(i,10,2); g.px(i,11,3); g.px(0,i,3); g.px(1,i,2); g.px(10,i,2); g.px(11,i,3)
@icon('snow')
def _(g):
    g.rect(5,0,2,12,1); g.rect(0,5,12,2,1)
    for i in range(2,5): g.px(i,i,3); g.px(11-i,i,3); g.px(i,11-i,3); g.px(11-i,11-i,3)
@icon('sun')
def _(g):
    g.disc(6,6,3.2,1); g.px(5,5,3)
    for (x,y) in [(5,0),(6,0),(5,11),(6,11),(0,5),(0,6),(11,5),(11,6),(1,1),(10,1),(1,10),(10,10)]: g.px(x,y,3)
@icon('city')
def _(g):
    g.rect(0,6,3,6,1); g.rect(3,3,3,9,1); g.rect(6,5,3,7,1); g.rect(9,1,3,11,1)
    for (x,y) in [(1,7),(4,4),(4,7),(7,6),(7,9),(10,2),(10,5),(10,8)]: g.px(x,y,3)
    g.rect(0,11,12,1,2)
@icon('fire')
def _(g):
    g.rect(5,0,2,2,1); g.rect(4,2,4,2,1); g.rect(3,4,6,2,1); g.rect(2,6,8,3,1); g.rect(3,9,6,2,1)
    g.rect(5,6,2,3,3); g.rect(4,9,4,2,3)
@icon('flower')
def _(g):
    g.rect(4,0,4,4,1); g.rect(4,8,4,4,1); g.rect(0,4,4,4,1); g.rect(8,4,4,4,1); g.rect(4,4,4,4,3); g.rect(5,5,2,2,2)
@icon('moon')
def _(g):
    g.disc(6,6,5.5,1); g.disc(8.5,4.5,4.3,0); g.px(3,5,3); g.px(3,6,3)
@icon('gamepad')
def _(g):
    g.rect(0,3,12,6,1); g.rect(1,9,3,1,1); g.rect(8,9,3,1,1)
    g.rect(2,5,3,1,3); g.rect(3,4,1,3,3); g.px(8,6,3); g.px(10,5,3); g.px(9,5,2); g.px(9,6,2)
@icon('zzz')
def _(g):
    g.rect(1,1,6,1,3); g.line([(6,2),(5,3),(4,4),(3,5),(2,6)],3); g.rect(1,7,6,1,3)
    g.rect(7,5,4,1,1); g.line([(10,6),(9,7),(8,8)],1); g.rect(7,9,4,1,1)
@icon('plus')
def _(g):
    g.rect(5,1,2,10,1); g.rect(1,5,10,2,1)
@icon('x')
def _(g):
    # X logo
    for i in range(2, 10):
        g.px(i, i, 1); g.px(i, 11-i, 1)
        g.px(i-1, i, 1); g.px(i+1, i, 1)
        g.px(i-1, 11-i, 1); g.px(i+1, 11-i, 1)
    g.px(1,1,1); g.px(2,1,1); g.px(1,2,1)
    g.px(10,1,1); g.px(9,1,1); g.px(10,2,1)
    g.px(1,10,1); g.px(2,10,1); g.px(1,9,1)
    g.px(10,10,1); g.px(9,10,1); g.px(10,9,1)
@icon('discord')
def _(g):
    # pixel Clyde / controller-like mark
    g.rect(3,2,6,1,1); g.rect(2,3,8,5,1); g.rect(1,5,10,3,1)
    g.rect(1,8,2,2,1); g.rect(9,8,2,2,1)
    g.rect(3,10,2,1,1); g.rect(7,10,2,1,1)
    g.rect(4,4,1,2,3); g.rect(7,4,1,2,3)  # eyes
    g.px(3,6,2); g.px(8,6,2)

def stamp(g, rows):
    assert len(rows) == N and all(len(r) == N for r in rows), rows
    for y, row in enumerate(rows):
        for x, ch in enumerate(row):
            if ch in '123': g.px(x, y, int(ch))

@icon('gallery')
def _(g):
    # picture frame: violet border, a tiny landscape inside
    g.rect(0, 0, 12, 12, 1)
    g.rect(1, 1, 10, 10, 2)
    g.rect(2, 2, 8, 5, 3)
    g.rect(3, 3, 2, 2, 2)          # sun
    g.rect(2, 6, 8, 1, 1)          # horizon
    g.rect(3, 7, 2, 2, 1); g.rect(6, 7, 3, 2, 1)
    g.rect(4, 9, 4, 1, 3)

@icon('heart')
def _(g):
    stamp(g, [
        '............',
        '..33....33..',
        '.3222..2223.',
        '.3211121113.',
        '.3211111113.',
        '..32111113..',
        '...321113...',
        '....3213....',
        '.....11.....',
        '............',
        '............',
        '............',
    ])

@icon('heart_on')
def _(g):
    stamp(g, [
        '............',
        '..11....11..',
        '.1111..1111.',
        '.1131111311.',
        '.1111111111.',
        '..11111111..',
        '...111111...',
        '....1111....',
        '.....11.....',
        '............',
        '............',
        '............',
    ])

@icon('share')
def _(g):
    stamp(g, [
        '.....33.....',
        '....3113....',
        '...31..13...',
        '.....11.....',
        '.....11.....',
        '..11.11.11..',
        '..11111111..',
        '..11....11..',
        '..12....21..',
        '..12....21..',
        '..11111111..',
        '............',
    ])

out = {k: v for k, v in icons.items()}
for k, rows in out.items():
    assert len(rows) == N and all(len(r) == N for r in rows), k

js = '''/* Pixel 8-bit icon set (generated by scripts/gen-icons.py). 12x12, 3 colours via --px-a/b/c, crisp edges. */
(function (root) {
  var BITMAPS = %s;
  function path(rows, ch) {
    var d = '';
    for (var y = 0; y < rows.length; y++) {
      var x = 0, r = rows[y];
      while (x < r.length) {
        if (r[x] !== ch) { x++; continue; }
        var s = x; while (x < r.length && r[x] === ch) x++;
        d += 'M' + s + ' ' + y + 'h' + (x - s) + 'v1h-' + (x - s) + 'z';
      }
    }
    return d;
  }
  var cache = {};
  function px(name, cls) {
    var rows = BITMAPS[name]; if (!rows) return '';
    var svg = cache[name] || (cache[name] =
      '<path class="pa" d="' + path(rows, '1') + '"/><path class="pb" d="' + path(rows, '2') + '"/><path class="pc" d="' + path(rows, '3') + '"/>');
    return '<svg class="px' + (cls ? ' ' + cls : '') + '" viewBox="0 0 12 12" shape-rendering="crispEdges" aria-hidden="true" focusable="false">' + svg + '</svg>';
  }
  function hydrate(scope) {
    (scope || document).querySelectorAll('[data-px]').forEach(function (el) { el.outerHTML = px(el.getAttribute('data-px'), el.getAttribute('data-cls') || ''); });
  }
  root.PX = { names: Object.keys(BITMAPS), bitmaps: BITMAPS, svg: px, hydrate: hydrate };
  root.px = px;
  if (typeof module !== 'undefined' && module.exports) module.exports = root.PX;
  if (root.document) {
    if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', function () { hydrate(); });
    else hydrate();
  }
})(typeof window !== 'undefined' ? window : globalThis);
''' % json.dumps(out, ensure_ascii=False, separators=(',', ':'))
pathlib.Path(__file__).resolve().parent.parent.joinpath('public/icons.js').write_text(js)
print(len(out), 'icons:', ' '.join(out))

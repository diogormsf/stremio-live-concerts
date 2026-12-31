#!/usr/bin/env python3
"""Generate a clean, antialiased 256x256 PNG logo for the Stremio Live Concerts addon.

Pure Python 3 stdlib only (zlib, struct, math).
"""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

WIDTH = 256
HEIGHT = 256


def clamp(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return lo if v < lo else (hi if v > hi else v)


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    t = clamp((x - edge0) / (edge1 - edge0))
    return t * t * (3.0 - 2.0 * t)


def mix(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def mix_color(c1: tuple[float, float, float], c2: tuple[float, float, float], t: float) -> tuple[float, float, float]:
    return (mix(c1[0], c2[0], t), mix(c1[1], c2[1], t), mix(c1[2], c2[2], t))


def alpha_over(
    dst: tuple[float, float, float, float],
    src_rgb: tuple[float, float, float],
    src_a: float,
) -> tuple[float, float, float, float]:
    sa = clamp(src_a)
    da = dst[3]
    out_a = sa + da * (1.0 - sa)
    if out_a <= 1e-6:
        return (0.0, 0.0, 0.0, 0.0)
    r = (src_rgb[0] * sa + dst[0] * da * (1.0 - sa)) / out_a
    g = (src_rgb[1] * sa + dst[1] * da * (1.0 - sa)) / out_a
    b = (src_rgb[2] * sa + dst[2] * da * (1.0 - sa)) / out_a
    return (r, g, b, out_a)


def sd_rounded_box(px: float, py: float, cx: float, cy: float, hx: float, hy: float, r: float) -> float:
    dx = abs(px - cx) - hx + r
    dy = abs(py - cy) - hy + r
    return math.hypot(max(dx, 0.0), max(dy, 0.0)) + min(max(dx, dy), 0.0) - r


def sd_circle(px: float, py: float, cx: float, cy: float, r: float) -> float:
    return math.hypot(px - cx, py - cy) - r


def sd_segment(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    pax, pay = px - ax, py - ay
    bax, bay = bx - ax, by - ay
    h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay + 1e-12))
    return math.hypot(pax - bax * h, pay - bay * h)


def sd_equilateral_triangle_right(px: float, py: float, cx: float, cy: float, size: float) -> float:
    # Pointing right, centered slightly visually right-shifted
    x = px - cx
    y = py - cy
    v0 = (-size * 0.62, -size * 0.72)
    v1 = (-size * 0.62, size * 0.72)
    v2 = (size * 0.85, 0.0)
    d0 = sd_segment(x, y, v0[0], v0[1], v1[0], v1[1])
    d1 = sd_segment(x, y, v1[0], v1[1], v2[0], v2[1])
    d2 = sd_segment(x, y, v2[0], v2[1], v0[0], v0[1])
    min_d = min(d0, d1, d2)

    def sign(ax: float, ay: float, bx: float, by: float) -> float:
        return (x - bx) * (ay - by) - (ax - bx) * (y - by)

    b1 = sign(v0[0], v0[1], v1[0], v1[1]) < 0.0
    b2 = sign(v1[0], v1[1], v2[0], v2[1]) < 0.0
    b3 = sign(v2[0], v2[1], v0[0], v0[1]) < 0.0
    inside = (b1 == b2) and (b2 == b3)
    return -min_d if inside else min_d


def render_pixel(x: float, y: float) -> tuple[float, float, float, float]:
    # Base rounded square tile
    tile_d = sd_rounded_box(x, y, 128.0, 128.0, 120.0, 120.0, 52.0)
    tile_a = clamp(0.5 - tile_d)
    if tile_a <= 0.0:
        return (0.0, 0.0, 0.0, 0.0)

    # Diagonal rich dark-indigo / Stremio purple backdrop
    grad_t = clamp((x * 0.45 + y * 0.55) / 256.0)
    bg = mix_color((0.08, 0.06, 0.16), (0.14, 0.08, 0.28), grad_t)

    # Ambient stage spotlight glow from top-left and top-right
    glow_l = math.exp(-(((x - 68.0) / 86.0) ** 2 + ((y - 42.0) / 96.0) ** 2))
    glow_r = math.exp(-(((x - 188.0) / 86.0) ** 2 + ((y - 42.0) / 96.0) ** 2))
    glow_c = math.exp(-(((x - 128.0) / 90.0) ** 2 + ((y - 134.0) / 80.0) ** 2))

    col = (
        bg[0] + 0.34 * glow_l + 0.46 * glow_r + 0.18 * glow_c,
        bg[1] + 0.18 * glow_l + 0.15 * glow_r + 0.08 * glow_c,
        bg[2] + 0.68 * glow_l + 0.32 * glow_r + 0.35 * glow_c,
    )

    # Subtle spotlight cones descending from upper stage corners
    def cone_alpha(ox: float, oy: float, tx: float, ty: float, spread: float) -> float:
        vx, vy = tx - ox, ty - oy
        vlen = math.hypot(vx, vy)
        ux, uy = vx / vlen, vy / vlen
        dx, dy = x - ox, y - oy
        proj = dx * ux + dy * uy
        if proj < 0.0 or proj > 260.0:
            return 0.0
        perp = abs(-dx * uy + dy * ux)
        half_w = 8.0 + proj * spread
        edge = smoothstep(half_w + 18.0, half_w - 8.0, perp)
        fade = (1.0 - proj / 260.0) ** 1.45
        return edge * fade

    cone_l = cone_alpha(48.0, 22.0, 148.0, 210.0, 0.22)
    cone_r = cone_alpha(208.0, 22.0, 108.0, 210.0, 0.22)
    col = mix_color(col, (0.55, 0.39, 1.0), cone_l * 0.18)
    col = mix_color(col, (0.98, 0.68, 0.26), cone_r * 0.16)

    px = (clamp(col[0]), clamp(col[1]), clamp(col[2]), tile_a)

    # Subtle inner border highlight
    border_d = abs(tile_d + 2.5) - 1.5
    border_a = clamp(0.5 - border_d) * 0.28 * tile_a
    border_col = mix_color((0.68, 0.52, 1.0), (1.0, 0.72, 0.35), clamp(x / 256.0))
    px = alpha_over(px, border_col, border_a)

    # Glowing soundwave / equalizer bars (concert motif) across middle-bottom
    bars = [
        (52.0, 30.0),
        (72.0, 56.0),
        (92.0, 42.0),
        (164.0, 42.0),
        (184.0, 58.0),
        (204.0, 30.0),
    ]
    for bx, half_h in bars:
        bd = sd_rounded_box(x, y, bx, 134.0, 6.2, half_h, 6.2)
        ba = clamp(0.5 - bd)
        if ba > 0.0:
            bt = clamp((y - (134.0 - half_h)) / (2.0 * half_h))
            bar_col = mix_color((0.99, 0.76, 0.32), (0.54, 0.36, 0.98), bt)
            px = alpha_over(px, bar_col, ba * 0.92 * tile_a)

    # Central glowing disc (stage ring)
    ring_outer = sd_circle(x, y, 128.0, 128.0, 50.0)
    ring_glow = math.exp(-((max(ring_outer, 0.0) / 14.0) ** 2)) * 0.30
    px = alpha_over(px, (0.62, 0.42, 1.0), ring_glow * tile_a)

    # Central solid badge disc with violet-to-magenta-amber gradient
    disc_a = clamp(0.5 - ring_outer)
    if disc_a > 0.0:
        dt = clamp(((x - 78.0) * 0.55 + (y - 78.0) * 0.45) / 100.0)
        disc_col = mix_color((0.46, 0.29, 0.98), (0.93, 0.39, 0.56), dt * 0.78)
        disc_col = mix_color(disc_col, (0.99, 0.71, 0.27), clamp((dt - 0.55) / 0.45))
        px = alpha_over(px, disc_col, disc_a * tile_a)

    # Subtle crisp white ring inside disc
    inner_ring_d = abs(sd_circle(x, y, 128.0, 128.0, 44.5)) - 1.5
    px = alpha_over(px, (1.0, 1.0, 1.0), clamp(0.5 - inner_ring_d) * 0.32 * tile_a)

    # Crisp white play triangle (movie + live concert)
    tri_d = sd_equilateral_triangle_right(x, y, 130.0, 128.0, 22.0)
    # Slightly soften triangle corners by subtracting small radius
    tri_a = clamp(0.5 - (tri_d - 2.2))
    if tri_a > 0.0:
        px = alpha_over(px, (0.98, 0.98, 1.0), tri_a * tile_a)

    # Subtle stage horizon bar at bottom
    horizon_d = sd_rounded_box(x, y, 128.0, 206.0, 68.0, 3.2, 3.2)
    ha = clamp(0.5 - horizon_d)
    if ha > 0.0:
        ht = clamp((x - 60.0) / 136.0)
        hcol = mix_color((0.48, 0.36, 0.98), (0.99, 0.74, 0.30), ht)
        px = alpha_over(px, hcol, ha * 0.65 * tile_a)

    # Tiny "LIVE" indicator dot at top-right of inner frame
    dot_glow = math.exp(-((max(sd_circle(x, y, 198.0, 58.0, 7.0), 0.0) / 9.0) ** 2)) * 0.55
    px = alpha_over(px, (1.0, 0.30, 0.36), dot_glow * tile_a)
    dot_a = clamp(0.5 - sd_circle(x, y, 198.0, 58.0, 7.0))
    px = alpha_over(px, (1.0, 0.34, 0.38), dot_a * tile_a)

    return px


def write_png(path: Path, width: int, height: int, rgba_rows: list[bytes]) -> None:
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    raw = b"".join(b"\x00" + row for row in rgba_rows)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, level=9)) + chunk(b"IEND", b"")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)


def main() -> None:
    rows: list[bytes] = []
    # 2x2 supersampling for crisp edges
    offsets = ((0.25, 0.25), (0.75, 0.25), (0.25, 0.75), (0.75, 0.75))
    for y in range(HEIGHT):
        row = bytearray(WIDTH * 4)
        for x in range(WIDTH):
            r = g = b = a = 0.0
            for ox, oy in offsets:
                pr, pg, pb, pa = render_pixel(x + ox, y + oy)
                r += pr * pa
                g += pg * pa
                b += pb * pa
                a += pa
            a /= 4.0
            if a > 1e-6:
                r = (r / 4.0) / a
                g = (g / 4.0) / a
                b = (b / 4.0) / a
            i = x * 4
            row[i] = int(round(clamp(r) * 255))
            row[i + 1] = int(round(clamp(g) * 255))
            row[i + 2] = int(round(clamp(b) * 255))
            row[i + 3] = int(round(clamp(a) * 255))
        rows.append(bytes(row))

    out = Path(__file__).resolve().parent.parent / "assets" / "logo.png"
    write_png(out, WIDTH, HEIGHT, rows)
    print(f"Generated {out} ({out.stat().st_size} bytes)")


if __name__ == "__main__":
    main()

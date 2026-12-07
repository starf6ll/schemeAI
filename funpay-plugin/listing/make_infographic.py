"""Vector infographics for FreezerAI FunPay lots.

The layout is built on an 8 pt grid: one 64 px edge on all four sides, three
equal columns of (1152 - 48) / 3 = 368 px and 24 px gutters. Every block is
positioned from those constants, so nothing is hand-tuned and the margins stay
identical across all volumes.

Usage:
    python make_infographic.py                 # render every Claude volume
    python make_infographic.py 1 1000          # render selected volumes (millions)
"""

from __future__ import annotations

import html
import os
import random
import subprocess
import sys
from pathlib import Path

EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
HERE = Path(__file__).resolve().parent
OUT = HERE / "out" / "infographics"

W, H = 1280, 720
SCALE = 1.5  # 1920 x 1080 output: sharp on FunPay without bloating the repo
EDGE_PX = 64
GUTTER = 24
CONTENT_W = W - EDGE_PX * 2
COL_W = (CONTENT_W - GUTTER * 2) / 3

# Palette lifted from web/styles.css (dark theme) so the lot art matches the site.
SKY = "#0c1729"
SURFACE = "#142238"
RAISED = "#1b2c45"
TEXT = "#edf5fd"
MUTED = "#aec1d9"
LINE = "#304663"
ACTION = "#b7dcfb"
ON_ACTION = "#10233b"
WARM = "#ffda95"

FONT = "Segoe UI, Inter, system-ui, -apple-system, Arial, sans-serif"


def fmt_ru(n: int) -> str:
    return f"{n:,}".replace(",", "\u2009")


def vol_label_ru(millions: float) -> str:
    if millions >= 1000:
        return "1\u2009МЛРД"
    if millions == int(millions):
        return f"{int(millions)}\u2009МЛН"
    return f"{millions:.1f}".replace(".", ",") + "\u2009МЛН"


def esc(value: str) -> str:
    return html.escape(value, quote=True)


def text(x, y, value, size=16, weight=400, fill=TEXT, anchor="start", spacing=None, opacity=None):
    attrs = [
        f'x="{x:.2f}"',
        f'y="{y:.2f}"',
        f'font-family="{FONT}"',
        f'font-size="{size}"',
        f'font-weight="{weight}"',
        f'fill="{fill}"',
    ]
    if anchor != "start":
        attrs.append(f'text-anchor="{anchor}"')
    if spacing is not None:
        attrs.append(f'letter-spacing="{spacing}"')
    if opacity is not None:
        attrs.append(f'opacity="{opacity}"')
    return f"<text {' '.join(attrs)}>{esc(value)}</text>"


def rect(x, y, w, h, fill, rx=0, stroke=None, opacity=None, extra=""):
    attrs = [f'x="{x:.2f}"', f'y="{y:.2f}"', f'width="{w:.2f}"', f'height="{h:.2f}"', f'fill="{fill}"']
    if rx:
        attrs.append(f'rx="{rx}"')
    if stroke:
        attrs.append(f'stroke="{stroke}"')
    if opacity is not None:
        attrs.append(f'opacity="{opacity}"')
    if extra:
        attrs.append(extra)
    return f"<rect {' '.join(attrs)}/>"


def line(x1, y1, x2, y2, color=LINE, width=1):
    return (
        f'<line x1="{x1:.2f}" y1="{y1:.2f}" x2="{x2:.2f}" y2="{y2:.2f}" '
        f'stroke="{color}" stroke-width="{width}"/>'
    )


def brand_mark(x, y, size=44, tile=SURFACE, glyph=ACTION):
    """The two-triangle FreezerAI mark, same geometry as favicon.svg."""
    scale = size / 48
    return (
        f'<g transform="translate({x:.2f} {y:.2f}) scale({scale:.4f})">'
        f'<rect width="48" height="48" rx="14" fill="{tile}"/>'
        f'<path d="M24 5c1 0 1.8.5 2.4 1.3l7 10.4c.9 1.3-.1 3-1.6 3H16.2c-1.5 0-2.5-1.7-1.6-3l7-10.4C22.2 5.5 23 5 24 5Z" fill="{glyph}"/>'
        f'<path d="M24 18c1.5 0 2.8.7 3.6 1.9l11 16.4c1 1.5-.1 3.5-2 3.5H11.4c-1.9 0-3-2-2-3.5l11-16.4c.8-1.2 2.1-1.9 3.6-1.9Z" fill="{glyph}"/>'
        f"</g>"
    )


def snow_layer(seed=7):
    rng = random.Random(seed)
    dots = []
    for _ in range(70):
        x = rng.uniform(24, W - 24)
        y = rng.uniform(24, H - 24)
        r = rng.choice([1.0, 1.0, 1.5, 2.0, 2.5])
        o = rng.uniform(0.05, 0.2)
        dots.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r}" fill="#e8f4ff" opacity="{o:.2f}"/>')
    return "".join(dots)


def icon(kind, cx, cy, color=ACTION):
    """24 px stroke icons drawn from primitives (no external assets)."""
    g = f'<g fill="none" stroke="{color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'
    if kind == "bolt":
        g += '<path d="M13 2 4.5 13.5H11l-1 8.5 8.5-11.5H12l1-8.5Z"/>'
    elif kind == "key":
        g += '<circle cx="8" cy="15" r="4.2"/><path d="M11.2 12.2 20 3.4M17.2 6.2l2.4 2.4M14.8 8.6l2.2 2.2"/>'
    elif kind == "gift":
        g += (
            '<rect x="3.5" y="9" width="17" height="4.2" rx="1.2"/>'
            '<path d="M5.2 13.2V20h13.6v-6.8M12 9v11"/>'
            '<path d="M12 9c-2.6 0-4.6-.9-4.6-2.6C7.4 5 8.4 4.2 9.6 4.2c2 0 2.4 2.6 2.4 4.8Z"/>'
            '<path d="M12 9c2.6 0 4.6-.9 4.6-2.6 0-1.4-1-2.2-2.2-2.2-2 0-2.4 2.6-2.4 4.8Z"/>'
        )
    g += "</g>"
    return f'<g transform="translate({cx - 12:.2f} {cy - 12:.2f})">{g}</g>'


def feature_card(x, y, w, h, kind, title, subtitle):
    parts = [
        rect(x, y, w, h, SURFACE, rx=16),
        rect(x, y, 3, h, ACTION, rx=1.5),
        f'<circle cx="{x + 44:.2f}" cy="{y + h / 2:.2f}" r="22" fill="{RAISED}"/>',
        icon(kind, x + 44, y + h / 2),
        text(x + 84, y + h / 2 - 4, title, 21, 600),
        text(x + 84, y + h / 2 + 20, subtitle, 13.5, 500, MUTED, spacing=0.6),
    ]
    return "".join(parts)


def build(volume_millions: float, models_line: str) -> str:
    millions = int(round(volume_millions * 1_000_000))
    header_tile = 44
    hero_top = 152
    cards_y = 408
    cards_h = 104
    chips_y = 560
    footer_line_y = 616

    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" role="img" aria-label="{esc(fmt_ru(millions))} tokens">',
        "<defs>",
        '<radialGradient id="glow" cx="0.78" cy="0.12" r="0.75">'
        f'<stop offset="0" stop-color="{ACTION}" stop-opacity="0.20"/>'
        '<stop offset="0.55" stop-color="#3f6d9c" stop-opacity="0.08"/>'
        '<stop offset="1" stop-color="#0c1729" stop-opacity="0"/>'
        "</radialGradient>",
        '<linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">'
        f'<stop offset="0" stop-color="{ACTION}" stop-opacity="0"/>'
        f'<stop offset="1" stop-color="{ACTION}" stop-opacity="0.10"/>'
        "</linearGradient>",
        "</defs>",
        rect(0, 0, W, H, SKY),
        rect(0, 0, W, H, "url(#glow)"),
    ]

    # Oversized brand glyph, right side of the hero, as a quiet watermark.
    parts.append(
        f'<g transform="translate({W - EDGE_PX - 268:.2f} 60) scale(5.35)" opacity="0.05">'
        f'<path d="M24 4c1.2 0 2.2.6 2.9 1.6l7.8 11.6c1 1.5-.1 3.5-1.9 3.5H15.2c-1.8 0-2.9-2-1.9-3.5l7.8-11.6C21.8 4.6 22.8 4 24 4Z" fill="{ACTION}"/>'
        f'<path d="M24 18c1.7 0 3.2.8 4.1 2.2l12.1 18.1c1.2 1.8-.1 4.2-2.3 4.2H10.1c-2.2 0-3.5-2.4-2.3-4.2l12.1-18.1C20.8 18.8 22.3 18 24 18Z" fill="{ACTION}"/>'
        "</g>"
    )

    parts.append(snow_layer())

    # Header
    parts.append(brand_mark(EDGE_PX, EDGE_PX, header_tile))
    parts.append(text(EDGE_PX + header_tile + 16, EDGE_PX + 21, "FREEZERAI", 19, 700, TEXT, spacing=2.4))
    parts.append(text(EDGE_PX + header_tile + 16, EDGE_PX + 39, "API · TOKENS", 11.5, 600, MUTED, spacing=2.2))
    parts.append(
        text(W - EDGE_PX, EDGE_PX + 20, "CLAUDE API", 12, 700, ACTION, anchor="end", spacing=2.6)
    )
    parts.append(
        text(W - EDGE_PX, EDGE_PX + 38, "UNIFIED ACCESS", 11.5, 500, MUTED, anchor="end", spacing=2.2)
    )

    # Hero
    parts.append(text(EDGE_PX, hero_top + 14, "CLAUDE", 13, 700, ACTION, spacing=3.4))
    number_y = hero_top + 128
    parts.append(text(EDGE_PX, number_y, fmt_ru(millions), 100, 300, TEXT, spacing=-2))
    parts.append(text(EDGE_PX, number_y + 34, "ТОКЕНОВ · TOKENS", 14, 600, MUTED, spacing=3.0))
    parts.append(text(EDGE_PX, number_y + 82, models_line, 18, 400, MUTED))

    # Three equal feature cards
    features = [
        ("bolt", "Автовыдача", "INSTANT DELIVERY"),
        ("key", "Без подписки", "NO SUBSCRIPTION"),
        ("gift", "+10% за отзыв", "REVIEW BONUS"),
    ]
    for index, (kind, title, subtitle) in enumerate(features):
        x = EDGE_PX + index * (COL_W + GUTTER)
        parts.append(feature_card(x, cards_y, COL_W, cards_h, kind, title, subtitle))

    # Client chips: one centred line, dot separators, same 64 px edges.
    clients = ["Claude Code", "Codex CLI", "OpenCode", "Cursor", "VS Code"]
    chip_font = 15
    sep = "   ·   "
    line_text = sep.join(clients)
    parts.append(text(W / 2, chips_y + 44, line_text, chip_font, 500, MUTED, anchor="middle", spacing=1.4))
    parts.append(line(EDGE_PX, footer_line_y, W - EDGE_PX, footer_line_y, LINE, 1))

    # Footer
    parts.append(
        text(EDGE_PX, H - EDGE_PX, "https://freezerai.vercel.app", 15, 600, ACTION)
    )
    parts.append(
        text(W - EDGE_PX, H - EDGE_PX, "docs · dashboard · models", 15, 500, MUTED, anchor="end")
    )

    parts.append("</svg>")
    return "".join(parts)


def render(volume: float, models_line: str) -> Path:
    OUT.mkdir(parents=True, exist_ok=True)
    svg = build(volume, models_line)
    tag = f"{volume:g}".replace(".", "_")
    svg_path = OUT / f"claude_{tag}m.svg"
    png_path = OUT / f"claude_{tag}m.png"
    html_path = OUT / f"claude_{tag}m.html"
    svg_path.write_text(svg, encoding="utf-8")
    html_path.write_text(
        '<!doctype html><meta charset="utf-8">'
        "<style>html,body{margin:0;padding:0;background:#0c1729}svg{display:block}</style>"
        + svg,
        encoding="utf-8",
    )
    subprocess.run(
        [
            EDGE,
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            "--no-first-run",
            "--window-size=1280,720",
            f"--force-device-scale-factor={SCALE}",
            f"--screenshot={png_path}",
            html_path.as_uri(),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return png_path


MODELS = "Claude Fable 5.2 · Opus 5.5 · Sonnet 5.5 · + другие модели"

if __name__ == "__main__":
    targets = [float(a.replace(",", ".")) for a in sys.argv[1:]] or [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 30, 35, 40, 45, 50, 100, 150, 200, 250, 300, 400, 500, 600, 800, 1000]
    for volume in targets:
        path = render(volume, MODELS)
        print(f"{path} {os.path.getsize(path)} bytes")

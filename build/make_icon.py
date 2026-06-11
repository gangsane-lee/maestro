"""MAESTRO 앱 아이콘 생성 (1회성 스크립트).

컨셉: 에이전트 노드 5개를 잇는 네트워크가 알파벳 'M'을 형성하고,
중앙 노드(오케스트레이터 허브)가 가장 크게 빛난다. cyan→violet 그라데이션.

출력:
- electron/resources/icon.ico  (16~256 멀티 사이즈)
- electron/resources/icon.png  (512)
- frontend/public/favicon.png  (64)
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).parents[1]
S = 1024          # 작업 캔버스 (4x supersample 효과를 위해 크게 그려 다운스케일)
BG = (11, 18, 32, 255)          # #0b1220 다크 네이비
CYAN = (34, 211, 238)           # #22d3ee
VIOLET = (167, 139, 250)        # #a78bfa


def lerp_color(a: tuple, b: tuple, t: float) -> tuple:
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def color_at(x: float) -> tuple:
    """x 좌표(220~804)에 따라 cyan→violet 보간."""
    t = max(0.0, min(1.0, (x - 220) / (804 - 220)))
    return lerp_color(CYAN, VIOLET, t)


def rounded_bg(draw: ImageDraw.ImageDraw) -> None:
    radius = 220
    draw.rounded_rectangle([0, 0, S - 1, S - 1], radius=radius, fill=BG)


def glow_circle(img: Image.Image, xy: tuple, r: int, color: tuple) -> None:
    """반투명 동심원 몇 겹으로 글로우 효과."""
    overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    for mult, alpha in ((2.6, 28), (1.9, 55), (1.4, 90)):
        rr = r * mult
        d.ellipse([xy[0] - rr, xy[1] - rr, xy[0] + rr, xy[1] + rr], fill=(*color, alpha))
    img.alpha_composite(overlay)


def thick_line(draw: ImageDraw.ImageDraw, p1: tuple, p2: tuple, width: int) -> None:
    """세그먼트를 잘게 쪼개 그라데이션 선으로."""
    steps = 48
    for i in range(steps):
        t0, t1 = i / steps, (i + 1) / steps
        a = (p1[0] + (p2[0] - p1[0]) * t0, p1[1] + (p2[1] - p1[1]) * t0)
        b = (p1[0] + (p2[0] - p1[0]) * t1, p1[1] + (p2[1] - p1[1]) * t1)
        c = color_at((a[0] + b[0]) / 2)
        draw.line([a, b], fill=(*c, 255), width=width)
        draw.ellipse([b[0] - width / 2, b[1] - width / 2, b[0] + width / 2, b[1] + width / 2], fill=(*c, 255))


def make_base() -> Image.Image:
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    rounded_bg(draw)

    # M 꼭짓점 (좌하 → 좌상 → 중앙 → 우상 → 우하)
    A = (235, 790)
    B = (235, 305)
    C = (512, 645)
    D = (789, 305)
    E = (789, 790)
    LINE_W = 46

    thick_line(draw, A, B, LINE_W)
    thick_line(draw, B, C, LINE_W)
    thick_line(draw, C, D, LINE_W)
    thick_line(draw, D, E, LINE_W)

    # 에이전트 노드 4개 + 중앙 오케스트레이터 허브 1개
    for p, r in ((A, 52), (B, 52), (D, 52), (E, 52)):
        c = color_at(p[0])
        glow_circle(img, p, r, c)
        d2 = ImageDraw.Draw(img)
        d2.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=(*c, 255))
        # 안쪽 하이라이트
        hr = int(r * 0.45)
        d2.ellipse([p[0] - hr, p[1] - hr - r * 0.25, p[0] + hr, p[1] + hr - r * 0.25],
                   fill=(255, 255, 255, 70))

    # 허브 노드 — 더 크고 흰 코어
    hub_r = 72
    hub_c = color_at(C[0])
    glow_circle(img, C, hub_r, hub_c)
    d2 = ImageDraw.Draw(img)
    d2.ellipse([C[0] - hub_r, C[1] - hub_r, C[0] + hub_r, C[1] + hub_r], fill=(*hub_c, 255))
    core = int(hub_r * 0.5)
    d2.ellipse([C[0] - core, C[1] - core, C[0] + core, C[1] + core], fill=(245, 250, 255, 235))
    return img


def main() -> None:
    base = make_base()

    res_dir = ROOT / "electron" / "resources"
    res_dir.mkdir(parents=True, exist_ok=True)

    base.resize((512, 512), Image.LANCZOS).save(res_dir / "icon.png")

    sizes = [16, 24, 32, 48, 64, 128, 256]
    imgs = [base.resize((s, s), Image.LANCZOS) for s in sizes]
    imgs[-1].save(res_dir / "icon.ico", format="ICO",
                  sizes=[(s, s) for s in sizes], append_images=imgs[:-1])

    pub = ROOT / "frontend" / "public"
    pub.mkdir(parents=True, exist_ok=True)
    base.resize((64, 64), Image.LANCZOS).save(pub / "favicon.png")

    print("icons written:")
    for p in (res_dir / "icon.ico", res_dir / "icon.png", pub / "favicon.png"):
        print(f"  {p.relative_to(ROOT)}  ({p.stat().st_size} bytes)")


main()

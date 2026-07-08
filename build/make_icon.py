"""MAESTRO 앱 아이콘 생성 (1회성 스크립트, 2026-07-09 리디자인).

컨셉: 헤더 로고 마크(components/icons.tsx LogoMark)와 동일 아이덴티티 —
다크 네이비 라운드 사각 배지 + 블루→바이올렛 그라디언트 볼트(⚡) + 소프트 글로우.
앱 UI(웹)와 OS 아이콘(바로가기·탭)이 같은 브랜드 마크를 공유한다.

출력:
- launcher/resources/icon.ico  (16~256 멀티 사이즈 — 바로가기/작업표시줄)
- launcher/resources/icon.png  (512 — 참조용)
- frontend/public/favicon.png  (256 — 브라우저 탭·apple-touch-icon)
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).parents[1]
S = 1024  # 작업 캔버스 — 크게 그려 LANCZOS 다운스케일로 안티앨리어싱

# 브랜드 팔레트 (frontend LogoMark · 로그인 오로라와 동일 계열)
NAVY_TOP = (13, 17, 30)       # #0d111e
NAVY_BOT = (18, 22, 43)       # #12162b
BLUE = (96, 165, 250)         # #60a5fa
VIOLET = (167, 139, 250)      # #a78bfa

# 볼트 폴리곤 — icons.tsx LogoMark 패스(viewBox 24)와 동일 좌표
BOLT_24 = [(13.2, 5.5), (8.5, 13.0), (11.9, 13.0), (10.8, 18.5),
           (15.5, 11.0), (12.1, 11.0), (13.2, 5.5)]


def diag_gradient(size: int, a: tuple, b: tuple,
                  span: tuple[float, float] | None = None) -> Image.Image:
    """좌상→우하 대각 그라디언트 RGBA 이미지.

    span=(s_min, s_max): x+y 값이 이 구간에서 0→1이 되도록 정규화 — 마크가
    캔버스 일부만 차지할 때 전체 색 범위가 마크 위에 온전히 나타나게 한다.
    (정규화 없이는 중간 구간만 샘플링돼 밋밋한 중간색으로 뭉개진다)
    """
    s_min, s_max = span if span else (0.0, 2.0 * size - 2)
    grad = Image.new("RGBA", (size, size))
    px = grad.load()
    for y in range(size):
        for x in range(size):
            t = max(0.0, min(1.0, (x + y - s_min) / (s_max - s_min)))
            px[x, y] = tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3)) + (255,)
    return grad


def vertical_gradient(size: int, a: tuple, b: tuple) -> Image.Image:
    grad = Image.new("RGBA", (size, size))
    d = ImageDraw.Draw(grad)
    for y in range(size):
        t = y / (size - 1)
        c = tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))
        d.line([(0, y), (size, y)], fill=(*c, 255))
    return grad


def bolt_points(scale: float, cx: float, cy: float) -> list[tuple[float, float]]:
    """viewBox 24 좌표를 캔버스 좌표로 — (12,12)가 (cx,cy)에 오도록."""
    return [((x - 12.0) * scale + cx, (y - 12.0) * scale + cy) for x, y in BOLT_24]


def make_base() -> Image.Image:
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    radius = 236

    # 1) 배지 배경 — 세로 그라디언트 네이비를 라운드 사각으로 마스킹
    bg = vertical_gradient(S, NAVY_TOP, NAVY_BOT)
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=radius, fill=255)
    img.paste(bg, (0, 0), mask)

    # 2) 코너 앰비언트 글로우 — 좌상 블루 / 우하 바이올렛 (은은하게)
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([-320, -320, 460, 460], fill=(*BLUE, 46))
    gd.ellipse([560, 560, 1340, 1340], fill=(*VIOLET, 42))
    glow = glow.filter(ImageFilter.GaussianBlur(150))
    glow.putalpha(Image.composite(glow.getchannel("A"), Image.new("L", (S, S), 0), mask))
    img.alpha_composite(glow)

    # 3) 볼트 글로우 — 블러 처리한 볼트 실루엣을 뒤에 깔아 발광감
    scale = 50.0  # 볼트 높이 13유닛 × 50 ≈ 650px
    pts = bolt_points(scale, S / 2, S / 2)
    halo = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(halo).polygon(pts, fill=(*BLUE, 170))
    halo = halo.filter(ImageFilter.GaussianBlur(70))
    img.alpha_composite(halo)

    # 4) 볼트 본체 — 대각 그라디언트를 볼트 bbox에 정규화해 색 범위 전체를 사용
    bolt_mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(bolt_mask).polygon(pts, fill=255)
    sums = [x + y for x, y in pts]
    grad = diag_gradient(S, BLUE, VIOLET, span=(min(sums), max(sums)))
    img.paste(grad, (0, 0), bolt_mask)

    # 5) 볼트 상단 하이라이트 — 위쪽 40%만 밝게 (유리 커팅 느낌)
    hi = Image.new("L", (S, S), 0)
    hd = ImageDraw.Draw(hi)
    for y in range(int(S * 0.28), int(S * 0.46)):
        a = round(70 * (1 - (y - S * 0.28) / (S * 0.18)))
        hd.line([(0, y), (S, y)], fill=max(a, 0))
    hi = Image.composite(hi, Image.new("L", (S, S), 0), bolt_mask)
    white = Image.new("RGBA", (S, S), (255, 255, 255, 0))
    white.putalpha(hi)
    img.alpha_composite(white)

    # 6) 그라디언트 헤어라인 보더 — 배지 윤곽 정리
    ring = Image.new("L", (S, S), 0)
    rd = ImageDraw.Draw(ring)
    rd.rounded_rectangle([7, 7, S - 8, S - 8], radius=radius - 6, outline=255, width=13)
    border = diag_gradient(S, BLUE, VIOLET)
    border.putalpha(ring.point(lambda v: v * 105 // 255))
    img.alpha_composite(border)

    return img


def main() -> None:
    base = make_base()

    res_dir = ROOT / "launcher" / "resources"
    res_dir.mkdir(parents=True, exist_ok=True)

    base.resize((512, 512), Image.LANCZOS).save(res_dir / "icon.png")

    sizes = [16, 24, 32, 48, 64, 128, 256]
    imgs = [base.resize((s, s), Image.LANCZOS) for s in sizes]
    imgs[-1].save(res_dir / "icon.ico", format="ICO",
                  sizes=[(s, s) for s in sizes], append_images=imgs[:-1])

    pub = ROOT / "frontend" / "public"
    pub.mkdir(parents=True, exist_ok=True)
    base.resize((256, 256), Image.LANCZOS).save(pub / "favicon.png")

    print("icons written:")
    for p in (res_dir / "icon.ico", res_dir / "icon.png", pub / "favicon.png"):
        print(f"  {p.relative_to(ROOT)}  ({p.stat().st_size} bytes)")


main()

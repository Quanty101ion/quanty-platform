#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# (doc-строка raw, чтобы пути Windows не ломались)
r"""
Водяной знак Кванти (голова + подпись) в правом нижнем углу артов.

Примеры:
  python watermark.py art.png
  python watermark.py a.png b.jpg -o out_dir
  python watermark.py "D:\артысюда\indigo_kvanti_10" -o "D:\артысюда\indigo_kvanti_10_wm"
  python watermark.py arts_dir --text "Quanty_101_ion" --size 12 --opacity 45

Параметры:
  --text      подпись под головой (по умолчанию "Quanty_101_ion"; "" — без подписи)
  --size      ширина знака в % от короткой стороны картинки (по умолчанию 12)
  --opacity   непрозрачность знака в % (по умолчанию 45)
  --margin    отступ от краёв в % от короткой стороны (по умолчанию 2.5)
  --watermark готовый PNG знака (по умолчанию kvanti_watermark.png рядом со скриптом;
              если задан --text, отличный от текста по умолчанию, знак собирается заново)

Оригиналы никогда не перезаписываются; результат кладётся в папку вывода
(по умолчанию <папка первого входа>/watermarked). Разрешение и формат сохраняются.
"""
import argparse
import os
import sys

from PIL import Image, ImageFilter, ImageOps

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_WM = os.path.join(HERE, "kvanti_watermark.png")
DEFAULT_TEXT = "Quanty_101_ion"
EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"}


def load_watermark(path=None, text=None):
    if path:
        return Image.open(path).convert("RGBA")
    if text is not None and text != DEFAULT_TEXT:
        sys.path.insert(0, HERE)
        from make_watermark import build
        return build(text)
    if os.path.exists(DEFAULT_WM):
        return Image.open(DEFAULT_WM).convert("RGBA")
    sys.path.insert(0, HERE)
    from make_watermark import build
    return build(DEFAULT_TEXT if text is None else text)


def apply_watermark(img, wm, size=12.0, opacity=45.0, margin=2.5,
                    shadow=True, shadow_opacity=35.0):
    """Возвращает копию img с водяным знаком справа внизу."""
    base = img.convert("RGBA")
    W, H = base.size
    short = min(W, H)
    tw = max(8, round(short * size / 100.0))
    th = max(1, round(wm.height * tw / wm.width))
    mark = wm.resize((tw, th), Image.LANCZOS)
    m = round(short * margin / 100.0)
    x = W - m - tw
    y = H - m - th

    layer = Image.new("RGBA", base.size, (0, 0, 0, 0))
    if shadow:
        # мягкая тёмная тень + лёгкое светлое свечение: знак читается и на светлом, и на тёмном фоне
        a = mark.getchannel("A")
        blur = max(1.0, short * 0.004)
        off = max(1, round(short * 0.002))
        glow = a.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.GaussianBlur(blur * 1.6))
        glow = glow.point(lambda v: int(v * shadow_opacity / 100.0 * 0.55))
        white = Image.new("RGBA", mark.size, (255, 255, 255, 0))
        white.putalpha(glow)
        layer.alpha_composite(white, (max(0, x), max(0, y)))
        sh = a.filter(ImageFilter.GaussianBlur(blur))
        sh = sh.point(lambda v: int(v * shadow_opacity / 100.0))
        dark = Image.new("RGBA", mark.size, (0, 0, 0, 0))
        dark.putalpha(sh)
        layer.alpha_composite(dark, (min(W - tw, x + off), min(H - th, y + off)))

    mk = mark.copy()
    mk.putalpha(mark.getchannel("A").point(lambda v: int(v * opacity / 100.0)))
    layer.alpha_composite(mk, (x, y))
    return Image.alpha_composite(base, layer)


def collect(inputs):
    files = []
    for p in inputs:
        if os.path.isdir(p):
            for n in sorted(os.listdir(p)):
                f = os.path.join(p, n)
                if os.path.isfile(f) and os.path.splitext(n)[1].lower() in EXTS:
                    files.append(f)
        elif os.path.isfile(p):
            files.append(p)
        else:
            print("Не найдено:", p, file=sys.stderr)
    return files


def save(out, src_path, dst_path):
    ext = os.path.splitext(dst_path)[1].lower()
    with Image.open(src_path) as src:
        icc = src.info.get("icc_profile")
    kw = {"icc_profile": icc} if icc else {}
    if ext in (".jpg", ".jpeg"):
        out.convert("RGB").save(dst_path, quality=95, subsampling=0, **kw)
    elif ext == ".webp":
        out.save(dst_path, quality=95, method=6, **kw)
    elif ext == ".bmp":
        out.convert("RGB").save(dst_path)
    else:
        out.save(dst_path, **kw)


def main():
    ap = argparse.ArgumentParser(description="Водяной знак Кванти в правом нижнем углу")
    ap.add_argument("inputs", nargs="+", help="файлы и/или папки")
    ap.add_argument("-o", "--output", help="папка вывода")
    ap.add_argument("--watermark", help="PNG водяного знака")
    ap.add_argument("--text", default=None, help=f'подпись (по умолчанию "{DEFAULT_TEXT}")')
    ap.add_argument("--size", type=float, default=12.0, help="ширина знака, %% короткой стороны")
    ap.add_argument("--opacity", type=float, default=45.0, help="непрозрачность, %%")
    ap.add_argument("--margin", type=float, default=2.5, help="отступ, %% короткой стороны")
    ap.add_argument("--no-shadow", action="store_true")
    ap.add_argument("--suffix", default="_wm", help="суффикс к имени файла")
    a = ap.parse_args()

    files = collect(a.inputs)
    if not files:
        sys.exit("Нет входных изображений")
    first = a.inputs[0]
    base_dir = first if os.path.isdir(first) else os.path.dirname(os.path.abspath(first))
    out_dir = os.path.abspath(a.output or os.path.join(base_dir, "watermarked"))
    os.makedirs(out_dir, exist_ok=True)
    wm = load_watermark(a.watermark, a.text)

    for f in files:
        src = os.path.abspath(f)
        name, ext = os.path.splitext(os.path.basename(src))
        dst = os.path.join(out_dir, f"{name}{a.suffix}{ext}")
        if os.path.abspath(dst) == src or os.path.dirname(src) == out_dir and os.path.basename(src) == os.path.basename(dst):
            dst = os.path.join(out_dir, f"{name}{a.suffix}_2{ext}")
        if os.path.exists(dst) and os.path.samefile(dst, src):
            print("Пропуск (это оригинал):", src); continue
        with Image.open(src) as im:
            im = ImageOps.exif_transpose(im)
            res = apply_watermark(im, wm, a.size, a.opacity, a.margin, not a.no_shadow)
            if im.mode not in ("RGBA", "LA") and "transparency" not in im.info:
                res = res.convert("RGB") if ext.lower() not in (".png",) or im.mode == "RGB" else res
        save(res, src, dst)
        print(dst)


if __name__ == "__main__":
    main()

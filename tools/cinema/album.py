"""校验相册并生成总览和交付包，使用系统 Python 与 Pillow。"""
import hashlib
import json
from pathlib import Path
import sys
import zipfile

from PIL import Image, ImageDraw, ImageFont, ImageStat

# 目录顺序、总览用英文名与精选机位。
PICKS = {
    "chronoai-lobby": ("ChronoAI Lobby", 1),
    "flower-town": ("Flower Town", 1),
    "street-corner": ("Street Corner", 3),
    "chronoai-office": ("ChronoAI Office", 3),
    "marina-bay-office": ("Bay Office", 2),
    "marina-bay": ("Marina Bay", 1),
}
CREDIT = "Marina Bay    /    Map Data © 2026 SLA    ·    © OpenStreetMap contributors, OpenFreeMap, OpenMapTiles"


def sheet(folder, picks):
    width, height = (1050, 450) if picks else (630, 270)
    columns, rows = (2, 3) if picks else (5, 6)
    pad, gap, top, footer = 40, 14, 102, 60
    page = Image.new("RGB", (columns * (width+gap) - gap + pad*2,
                            rows * (height+60) + top + footer), "#101214")
    draw = ImageDraw.Draw(page)
    def label(x,y,txt,size,tint="#ecece8",align="la"):
        try:
            font = ImageFont.truetype("Arial Bold.ttf" if size > 18 else "Arial.ttf", size)
        except OSError:
            font = ImageFont.load_default(size=size)
        draw.text((x,y),txt,fill=tint,font=font,anchor=align)
    gold = "#f4bd82"
    label(pad,29,"CHRONO    /    " + ("SELECTS" if picks else "CONTACT SHEET"), 36)
    label(page.width-pad,40,"BLENDER CYCLES     /     21 : 9",21,gold,"ra")
    index = 0
    for key,(name,selected) in PICKS.items():
        for num in ([selected] if picks else range(1,6)):
            x = pad + index % columns * (width+gap)
            y = top + index // columns * (height+60)
            with Image.open(folder / "frames" / f"{key}-{num:02}.png") as frame:
                page.paste(frame.resize((width,height),Image.Resampling.LANCZOS),(x,y))
            label(x,y+height+12,f"{num:02}",20,gold)
            label(x+46,y+height+12,name,20)
            index += 1
    label(pad,page.height-footer+10,CREDIT,18,"#b5b7b7")
    page.save(folder / ("selects.jpg" if picks else "contact.jpg"),quality=94,subsampling=0)


def album(folder):
    records, pixels, files = [], set(), []
    for key in PICKS:
        for n in range(1,6):
            stem = f"{key}-{n:02}"
            png, meta = [folder / "frames" / (stem + ext) for ext in (".png",".json")]
            info = json.loads(meta.read_text())
            with Image.open(png) as image:
                image.load()
                fingerprint = hashlib.sha256(image.tobytes()).hexdigest()
                if (info["id"] != key or image.size != (3360,1440) or fingerprint in pixels
                        or ImageStat.Stat(image.convert("L")).stddev[0] < 3):
                    raise ValueError("检查机位 " + stem)
                pixels.add(fingerprint)
            records.append(dict(file=png.name, pngSha256=hashlib.sha256(png.read_bytes()).hexdigest(), **info))
            files.extend([png,meta])
    for picks in (True,False):
        sheet(folder,picks)
    manifest = folder / "manifest.json"
    manifest.write_text(json.dumps(dict(
        attribution=CREDIT, license="https://www.openstreetmap.org/copyright",
        notes="本地静帧，滨海湾使用本地水域轮廓、补充的桥岸模型和示意地表。光影与海面为离线布景。",
        frames=records),ensure_ascii=False,indent=2)+"\n")
    package = folder / "chrono-cinema.zip"
    with zipfile.ZipFile(package,"w") as z:
        for path in [*files,manifest,folder/"contact.jpg",folder/"selects.jpg"]:
            z.write(path,path.relative_to(folder))
    with zipfile.ZipFile(package) as z:
        if z.testzip() is not None:
            raise ValueError("压缩包校验失败")
    print("已核对",len(pixels),"张不同的宽银幕静帧，交付包",package.stat().st_size,"字节")


if __name__ == "__main__":
    album(Path(sys.argv[1]))

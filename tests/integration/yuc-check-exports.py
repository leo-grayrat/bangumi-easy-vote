"""Inspect exported PNGs against the original visuals and generate review sheets."""
import json
import pathlib
import sys
from PIL import Image, ImageChops, ImageStat, ImageDraw, ImageFont

out = pathlib.Path("validation-results")
failures = []
for report_path in sorted(out.glob("20*.json")):
    report = json.loads(report_path.read_text(encoding="utf-8"))
    season = report["season"]
    directory = pathlib.Path("exports") / season
    cards = []
    for result in report.get("results", []):
        if result["status"] != "ok":
            continue
        try:
            with Image.open(directory / result["infoCard"]["filename"]) as im, Image.open(directory / result["visual"]["filename"]) as orig:
                card = im.convert("RGB")
                source = orig.convert("RGB")
                assert abs(card.width - 2267) <= 2, card.size
                # Source visual occupies the left 180 CSS px; verify its identity at a common scale.
                width = round(card.width * 180 / 680)
                height = round(width * source.height / source.width)
                assert height <= card.height + 3, (card.size, source.size)
                expected = source.resize((90,112))
                # Text boxes can extend a few pixels above the image. Accept only a
                # small vertical translation, not a different image or scale.
                def visual_error(top):
                    target = card.crop((0,top,width,top+height)).resize((90,112))
                    return sum(ImageStat.Stat(ImageChops.difference(target,expected)).mean)/3
                offsets = [0]
                for top in range(1, min(12, card.height-height)+1):
                    # Only allow an offset if the preceding strip is blank white.
                    if min(c[0] for c in card.crop((0,0,width,top)).getextrema()) >= 245:
                        offsets.append(top)
                difference, top = min((visual_error(y),y) for y in offsets)
                assert difference < 22, f"visual mismatch MAE={difference:.2f}"
                if top:
                    print("VISUAL_OFFSET", season, result["requestedTitle"], top, round(difference,2))
                # The table must contain nonwhite pixels, not an empty export.
                right = card.crop((width,0,card.width,card.height))
                assert min(c[0] for c in right.getextrema()) < 160, "blank table"
                preview = card.resize((540, round(card.height * 540 / card.width)), Image.Resampling.LANCZOS)
                cards.append((result["infoCard"]["filename"],preview,round(difference,2)))
        except Exception as exc:
            failures.append((season,result["requestedTitle"],str(exc)))
    for offset in range(0,len(cards),12):
        part=cards[offset:offset+12]
        row_heights=[max(x[1].height for x in part[i:i+2])+32 for i in range(0,len(part),2)]
        sheet=Image.new("RGB",(1100,sum(row_heights)+16),"#eeeeee")
        draw=ImageDraw.Draw(sheet)
        y=8
        for i,row_height in enumerate(row_heights):
            for j,(name,im,mae) in enumerate(part[i*2:i*2+2]):
                x=8+j*550
                draw.text((x,y),f"{offset+i*2+j+1:02} | MAE {mae}",fill="black")
                sheet.paste(im,(x,y+20))
            y+=row_height
        sheet.save(out / f"{season}-sheet-{offset//12+1:02}.jpg",quality=88)
    print("IMAGE_CHECK",season,"verified",len(cards),"of",report.get("requested"))
print("IMAGE_FAILURES",json.dumps(failures,ensure_ascii=False))
if failures:
    sys.exit(1)

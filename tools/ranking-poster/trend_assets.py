"""Original geometric trend arrows, matching the browser's geometry."""
from PIL import Image, ImageDraw

SHAPES = {
    "up": (54, 59, [(27,3),(51,28),(37,28),(37,55),(17,55),(17,28),(3,28)], "#36c120"),
    "down": (54, 59, [(17,4),(37,4),(37,31),(51,31),(27,56),(3,31),(17,31)], "#dd0000"),
    "flat": (66, 49, [(3,16),(42,16),(42,4),(63,24),(42,45),(42,33),(3,33)], "#ffb018"),
}

def make_trend_icon(state):
    if state not in SHAPES:
        raise ValueError(f"unknown trend state: {state}")
    width, height, points, color = SHAPES[state]
    scale = 4
    image = Image.new("RGBA", (width * scale, height * scale))
    ImageDraw.Draw(image).polygon([(x * scale, y * scale) for x, y in points], fill=color)
    return image.resize((width, height), Image.Resampling.LANCZOS)

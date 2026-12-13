"""Identify the actual image format rather than trusting HTTP Content-Type."""
from io import BytesIO
from PIL import Image

EXTENSIONS = {"PNG":".png","JPEG":".jpg","WEBP":".webp","GIF":".gif",
              "AVIF":".avif","BMP":".bmp","ICO":".ico"}

def image_extension(data, allowed=None):
    try:
        with Image.open(BytesIO(data)) as image:
            extension = EXTENSIONS.get(image.format)
            if extension is None or (allowed is not None and extension not in allowed):
                raise ValueError("不支持此图片格式。")
            image.verify()
    except (OSError,SyntaxError,Image.DecompressionBombError) as error:
        raise ValueError("图片无法读取或已损坏。") from error
    return extension

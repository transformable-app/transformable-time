"""Generate the app's clock mark. Pillow is only needed to regenerate this asset."""
from PIL import Image, ImageDraw
from pathlib import Path
import subprocess
root = Path(__file__).resolve().parent.parent
size = 1024
# Match the dark theme's brand mark in src/styles.css.
background = '#a7c697'  # --green
foreground = '#17271c'  # --on-accent
detail = '#344b37'  # --selected

def clock(draw, foreground, detail):
    draw.ellipse((220, 220, 804, 804), outline=foreground, width=40)
    draw.line((512, 334, 512, 516, 649, 580), fill=foreground, width=40, joint='curve')
    for x,y in [(512,334),(649,580)]:
        draw.ellipse((x-20,y-20,x+20,y+20), fill=foreground)
    draw.ellipse((730, 194, 810, 274), fill=detail)

image = Image.new('RGBA', (size, size), (0, 0, 0, 0))
draw = ImageDraw.Draw(image)
draw.rounded_rectangle((48, 48, 976, 976), radius=215, fill=background)
clock(draw, foreground, detail)
image.save(root / 'assets/icon.png')

# macOS tints the monochrome template for the current menu bar appearance.
template = Image.new('RGBA', (size, size))
clock(ImageDraw.Draw(template), 'black', 'black')
template = template.crop((142, 142, 882, 882))
for scale, suffix in [(1, ''), (2, '@2x')]:
    pixels = 18 * scale
    template.resize((pixels, pixels), Image.Resampling.LANCZOS).save(
        root / f'assets/clockTemplate{suffix}.png', dpi=(72 * scale, 72 * scale)
    )

iconset=root / 'assets/icon.iconset'
iconset.mkdir(exist_ok=True)
for n in [16,32,128,256,512]:
    for scale in [1,2]:
        suffix='@2x' if scale==2 else ''
        image.resize((n*scale,n*scale),Image.Resampling.LANCZOS).save(iconset / f'icon_{n}x{n}{suffix}.png')
subprocess.run(['iconutil','-c','icns',str(iconset),'-o',str(root/'assets/icon.icns')],check=True)

#!/bin/sh
# Regenerates the Android launcher icons from the app icon. Needs ImageMagick 7.
# Usage: apps/mobile/scripts/generate-icons.sh [source.png]  (1024x1024)
set -eu
cd "$(dirname "$0")/../../.."
SOURCE=${1:-apps/desktop/build/icon.png}
RES=apps/mobile/android/app/src/main/res

# Center and width of the tile inside the 1024px source.
CENTER_X=518
CENTER_Y=502
TILE=888

png() { magick -define png:exclude-chunks=date,time "$@"; }
calc() { awk "BEGIN { printf \"%d\", $1 + 0.5 }"; }

for spec in mdpi:1 hdpi:1.5 xhdpi:2 xxhdpi:3 xxxhdpi:4; do
  density=${spec%:*}
  scale=${spec#*:}
  dir="$RES/mipmap-$density"
  legacy=$(calc "48 * $scale")
  canvas=$(calc "108 * $scale")

  # Before Android 8: the tile as it is, and a circle cut out of it.
  png "$SOURCE" -resize "${legacy}x${legacy}" "$dir/ic_launcher.png"
  side=$((TILE - 60))
  half=$((legacy / 2))
  png "$SOURCE" -crop "${side}x${side}+$((CENTER_X - side / 2))+$((CENTER_Y - side / 2))" +repage \
    -resize "${legacy}x${legacy}" \
    \( -size "${legacy}x${legacy}" xc:none -fill white -draw "circle $half,$half $half,1" \) \
    -compose DstIn -composite "$dir/ic_launcher_round.png"

  # Adaptive icon: the tile spans 80 of 108dp, so that every mask (72dp) cuts inside its
  # bevel and the seam and buttons stay in the 66dp safe circle.
  width=$(calc "1024 * 80 * $scale / $TILE")
  x=$(calc "54 * $scale - $CENTER_X * 80 * $scale / $TILE")
  y=$(calc "54 * $scale - $CENTER_Y * 80 * $scale / $TILE")
  png -size "${canvas}x${canvas}" xc:none \( "$SOURCE" -resize "${width}x${width}" \) \
    -geometry "+$x+$y" -composite "$dir/ic_launcher_foreground.png"
done

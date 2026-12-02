// The watermark drawing itself, kept apart from the server so it can be tested alone.
import { decode, Image } from "npm:imagescript@4.2.1";
import { FONT_BASE64 } from "./font.ts";

/**
 * Largest photo (in pixels) that gets stamped. A 12 MP photo peaks at about 210 MB while it is
 * decoded and stamped, close to the edge function's memory limit, so bigger ones are not
 * stamped; the buyer sees a notice instead.
 */
export const MAX_PIXELS = 16_000_000;
const FONT = Uint8Array.from(atob(FONT_BASE64), (c) => c.charCodeAt(0));

/** Writes the watermark over a photo: the username in white, tiled diagonally at about half strength. */
export async function stamp(original: Uint8Array, username: string): Promise<Uint8Array> {
  const img = await decode(original);
  if (!(img instanceof Image)) throw new Error("animated photo");
  const { width: w, height: h } = img;
  if (w * h > MAX_PIXELS) throw new Error("photo too large to stamp");

  // Text size scales with the photo so the mark reads the same on small and large images
  const size = Math.max(18, Math.round(Math.min(w, h) / 22));
  const label = await Image.renderText(`@${username}`, {
    font: FONT,
    size,
    color: 0xffffff80,
    strokeWidth: Math.max(1, Math.round(size / 14)),
    strokeColor: 0x00000066,
  });
  const tile = label.rotate(-30);
  const stepX = Math.round(tile.width * 1.3);
  const stepY = Math.round(tile.height * 2.6);
  for (let row = 0, y = -tile.height; y < h; row++, y += stepY) {
    const offset = row % 2 ? stepX / 2 : 0;
    for (let x = -tile.width + offset; x < w; x += stepX) {
      img.composite(tile, { x: Math.round(x), y: Math.round(y) });
    }
  }
  return await img.encodeJPEG({ quality: 88 });
}

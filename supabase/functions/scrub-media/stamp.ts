// The watermark drawing itself. Every uploaded image is stamped here, once, when it is uploaded.
import { decode, Image } from "npm:imagescript@4.2.1";

/**
 * Largest photo (in pixels) that gets stamped. A 12 MP photo peaks at about 210 MB while it is
 * decoded and stamped, close to the edge function's memory limit, so bigger ones are not
 * stamped; the buyer sees a notice instead.
 */
export const MAX_PIXELS = 16_000_000;
/** Plus Jakarta Sans 700, Latin subset (WOFF), from the same npm package, under the OFL 1.1 license */
const FONT_URL =
  "https://cdn.jsdelivr.net/npm/@fontsource/plus-jakarta-sans@5.3.0/files/plus-jakarta-sans-latin-700-normal.woff";
let font: Uint8Array | null = null;

/** Downloads the font once per function instance */
async function loadFont(): Promise<Uint8Array> {
  if (!font) {
    const res = await fetch(FONT_URL);
    if (!res.ok) throw new Error(`font download failed: ${res.status}`);
    font = new Uint8Array(await res.arrayBuffer());
  }
  return font;
}

/**
 * Writes "Taboo-Desires_<username>" over a photo in the bottom-left corner, in the site's violet
 * (#5B21B6) at 50% opacity. The photo is re-encoded from its pixels, so any metadata is dropped.
 */
export async function stamp(original: Uint8Array, username: string): Promise<Uint8Array> {
  const img = await decode(original);
  if (!(img instanceof Image)) throw new Error("animated photo");
  const { width: w, height: h } = img;
  if (w * h > MAX_PIXELS) throw new Error("photo too large to stamp");

  // Text size scales with the photo so the mark reads the same on small and large images
  const size = Math.max(18, Math.round(Math.min(w, h) / 22));
  const label = await Image.renderText(`Taboo-Desires_${username}`, {
    font: await loadFont(),
    size,
    color: 0x5b21b680,
  });
  // One stamp in the bottom-left corner, horizontal, with a margin of about 2% of the shorter side
  const margin = Math.max(12, Math.round(Math.min(w, h) * 0.02));
  img.composite(label, { x: margin, y: h - label.height - margin });
  return await img.encodeJPEG({ quality: 88 });
}

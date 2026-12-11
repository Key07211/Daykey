import fp12 from '@fontsource/fusion-pixel-12px-proportional-sc/files/fusion-pixel-12px-proportional-sc-latin-400-normal.woff2?url';
import fp10 from '@fontsource/fusion-pixel-10px-proportional-sc/files/fusion-pixel-10px-proportional-sc-latin-400-normal.woff2?url';

// Fusion Pixel (OFL), with Chinese, for the two pixel themes. The minimal theme uses the system font.
export function loadFonts() {
  for (const [family, url] of [['FP12', fp12], ['FP10', fp10]]) {
    const face = new FontFace(family, `url(${url}) format('woff2')`, { display: 'swap' });
    document.fonts.add(face);
    face.load().catch(() => {});
  }
}

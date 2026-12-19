# Brand Asset Drop-In Guide

Drop your final high-resolution transparent logo assets in this folder with zero code changes:

- `ludo-thunder-logo.png` — **`512×512` px**, transparent PNG (used by `<BrandLogo />` on `/login` and `/`).
- `icon-192.png` — **`192×192` px**, opaque `#090612` or transparent PNG (optional PWA Android icon).
- `icon-512.png` — **`512×512` px**, opaque `#090612` PNG (optional PWA splash/maskable icon).

To activate `ludo-thunder-logo.png`, set:

```env
VITE_BRAND_LOGO_URL=/brand/ludo-thunder-logo.png
```

Until `VITE_BRAND_LOGO_URL` is set (or if the image fails to load), `<BrandLogo />` automatically falls back to the built-in neon-violet/magenta inline SVG shield emblem with zero 404 console errors.

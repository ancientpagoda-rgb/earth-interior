# Earth Interior Explorer

An interactive 3D Earth built from real geoscientific data, viewable in the
browser. It combines three layers in one scene:

| Layer | Data | Source |
| --- | --- | --- |
| Mantle tomography | 3D shear-wave velocity anomaly volume | SEMUCB-WM1 (French & Romanowicz, 2014), via the EarthScope/IRIS EMC archive |
| Core magnetic field | Spherical-harmonic coefficients (epoch 2025) | IGRF-14, IAGA / NOAA NCEI |
| Magma sources | 1,222 Holocene volcanoes (lat/lon/elev/type) | Smithsonian Global Volcanism Program, Volcanoes of the World 5.3.4 |
| Topography + water | global relief grid, 1 deg | ETOPO1 ice-surface (10 arcmin), fatiando-data mirror |

## What it honestly shows

We cannot see inside the Earth. Each layer is an *inference* drawn from indirect
measurements:

- The tomography is seismic shear-wave speed anomaly (percent relative to a 1D
  reference model), an indirect proxy for temperature and composition, **not
  melt itself**. Magma bodies are far too small to resolve on a global grid.
- The magnetic field lines are the IGRF main field at Earth's surface,
  evaluated from dipole and higher harmonics. Field lines are traced
  numerically outward from the magnetic equator.
- Volcanoes mark where magma reaches the crust; they are plotted at the
  surface, not at depth.

Resolution is limited by where we have measurements, not by compute. The
mantle grid here is 2 deg x 2 deg x 284 depth layers (full depth resolution of
the source model) down to the core–mantle boundary at 2,890 km, which is close
to what global tomography can honestly support. Below that are the core layers:
a CMB shell colored by the deepest tomography, the liquid outer core, and the
solid inner core at true radii. Zoom inside the Earth to explore them.

## Layout

```
web/                 static site (no build step)
  index.html
  app.js             three.js scene: tomography, IGRF, volcanoes
  igrf.js            IGRF-14 field evaluation + field-line tracing
  style.css
  data/              generated assets (committed)
scripts/
  build_data.py      netCDF / IGRF / GVP  ->  compact web assets
  debug_page.mjs     headless-Chromium test harness (console + screenshot)
data/raw/            original downloads (NOT committed)
```

## Controls

- **Layers**: toggle tomography, core field, volcanoes.
- **Book layers (peel)**: the strata book. Nine pages at real structural
  boundaries, outermost first: surface topography (real relief), ocean water
  (only over sea), crust to the Moho, lithosphere, upper mantle, transition
  zone, lower mantle, D'' layer, and the core-mantle boundary. Pages are open
  toward the viewer (a 90 deg wedge is cut away) so the layers read as nested
  arcs. Each page has its own hue by depth (cyan at the surface through green,
  yellow and orange to magenta at the core), and within a page the brightness
  and ink density track the strength of the seismic anomaly. Drag the peel
  slider to strip outer pages; the panel names the top remaining page.
  `?layers=1` opens directly in this mode.
- **Depth**: which mantle depth slice the tomography shows (slice mode).
- **Peel radius**: display radius of the tomography shell in slice mode, or the
  outermost visible shell in book mode. The depth value is what is real; the
  radius is lifted for visibility.
- Drag to orbit, scroll to zoom (all the way inside the Earth to the core).
  Hover a volcano for its name and type. `?r=<radius>` deep-links a camera
  distance.

## Rebuild the data

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r scripts/requirements.txt
# place the raw files in data/raw/ (see build_data.py docstring), then:
python scripts/build_data.py
```

## Run locally

```bash
cd web && python3 -m http.server 8123
# open http://127.0.0.1:8123
```

## Test in a headless browser

Requires `chromium` on PATH and a running local server:

```bash
node scripts/debug_page.mjs http://127.0.0.1:8123/index.html shot.png 7000
```

## Deploy

Cloudflare serves the static `web/` directory as a Workers project
(`wrangler.jsonc` points `assets.directory` at `web`):

```bash
wrangler login
wrangler deploy          # publishes to https://earth-interior.<account>.workers.dev
```

Or push to GitHub and let the Actions workflow in
`.github/workflows/deploy.yml` publish.

## Citations

- French, S. W., & Romanowicz, B. (2014). Whole-mantle radially anisotropic
  shear velocity structure from spectral-element waveform tomography.
  *Geophysical Journal International*, 199(3), 1304-1327.
- International Association of Geomagnetism and Aeronomy (2024). IGRF-14.
- Global Volcanism Program (2026). Volcanoes of the World (v5.3.4).
  Smithsonian Institution.

## License

Code: MIT. Data assets keep their original licenses and must be cited as above.

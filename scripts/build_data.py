#!/usr/bin/env python3
"""Build compact web assets for the Earth Interior Explorer.

Inputs (raw, not committed):
  data/raw/SEMUCB-WM1_dvs.nc          - SEMUCB-WM1 shear-velocity anomaly model
  data/raw/igrf14coeffs.txt           - IGRF-14 spherical-harmonic coefficients
  data/raw/GVP_Volcano_List_Holocene*.xls - Smithsonian GVP Holocene volcanoes

Outputs (committed, consumed by web/app.js):
  web/data/tomo.bin                  - quantized dVs volume (int8)
  web/data/tomo_meta.json            - grid shape / ranges / scaling
  web/data/igrf14.json               - coefficients for one epoch
  web/data/volcanoes.bin            - volcano positions (int16 lat/lon/elev)
  web/data/volcanoes_meta.json      - volcano names/types
"""
import glob
import json
import os
import struct

import netCDF4
import numpy as np
import pandas as pd

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
OUT = os.path.join(ROOT, "web", "data")
os.makedirs(OUT, exist_ok=True)


def build_tomography():
    # Coarsen depth (keep every Nth layer) but keep full lateral resolution.
    path = os.path.join(RAW, "SEMUCB-WM1_dvs.nc")
    ds = netCDF4.Dataset(path)
    depth = ds["depth"][:]
    lat = ds["latitude"][:]
    lon = ds["longitude"][:]
    v = np.ma.filled(ds["v"][:].astype(float), np.nan)  # (depth, lat, lon), percent dVs
    ds.close()

    step = 1  # full depth resolution (284 layers); lateral grid already full
    depth = depth[::step]
    v = v[::step]
    nz, ny, nx = v.shape
    finite = np.isfinite(v)
    vmin = float(np.nanmin(v))
    vmax = float(np.nanmax(v))
    # Map [-vmax_abs, +vmax_abs] symmetric to int8; NaN -> -128 sentinel.
    amax = max(abs(vmin), abs(vmax))
    scale = amax / 127.0
    q = np.round(np.nan_to_num(v, nan=0.0) / scale).clip(-127, 127).astype(np.int8)
    q[~finite] = -128
    q.tofile(os.path.join(OUT, "tomo.bin"))

    meta = {
        "source": "SEMUCB-WM1 (French & Romanowicz 2014), shear-wave velocity anomaly",
        "variable": "dVs (%) relative to 1D reference",
        "shape": [nz, ny, nx],
        "depth_km": [float(x) for x in depth],
        "lat_range": [float(lat.min()), float(lat.max())],
        "lon_range": [float(lon.min()), float(lon.max())],
        "value_scale": scale,
        "value_min": vmin,
        "value_max": vmax,
        "nan_sentinel": -128,
        "note": "This is seismic velocity anomaly, an indirect proxy for temperature/"
                "composition - not melt itself. Magma bodies are far too small to resolve here.",
    }
    with open(os.path.join(OUT, "tomo_meta.json"), "w") as f:
        json.dump(meta, f, indent=1)
    print(f"tomo: {q.shape} -> {q.size} bytes, dVs [{vmin:.2f},{vmax:.2f}]")

    # Pre-extract radial velocity profiles at the volcano site of each LLSVP-ish
    # feature is overkill; the browser interpolates from the volume directly.


def build_igrf(epoch=2025.0):
    path = os.path.join(RAW, "igrf14coeffs.txt")
    with open(path) as f:
        lines = [ln.rstrip("\n") for ln in f if ln.strip()]
    # First non-comment line: "c/s deg ord IGRF ..." ; second: "g/h n m 1900.0 ..."
    header = [ln for ln in lines if ln.startswith(("c/s", "g/h"))]
    epoch_cols = header[1].split()[3:]
    try:
        idx = epoch_cols.index(f"{epoch:.1f}")
    except ValueError:
        raise SystemExit(f"epoch {epoch} not in {epoch_cols}")
    coeffs = {}
    data_lines = [ln for ln in lines if ln.split()[0] in ("g", "h") and ln.split()[1].isdigit()]
    for ln in data_lines:
        parts = ln.split()
        kind, n, m = parts[0], int(parts[1]), int(parts[2])
        val = float(parts[3 + idx])
        coeffs[f"{kind}{n}_{m}"] = val
    out = {"epoch": epoch, "unit": "nT", "source": "IGRF-14", "coeffs": coeffs}
    with open(os.path.join(OUT, "igrf14.json"), "w") as f:
        json.dump(out, f)
    print(f"igrf: epoch {epoch}, {len(coeffs)} coefficients")


def build_volcanoes():
    files = glob.glob(os.path.join(RAW, "GVP_Volcano_List_Holocene*.xls"))
    if not files:
        # fall back to a JSON export if present
        js = glob.glob(os.path.join(RAW, "volcanoes*.json"))
        if js:
            data = json.load(open(js[0]))
            rows = []
            for d in data:
                rows.append((d["volcano_name"], float(d["latitude"]), float(d["longitude"]),
                             float(d.get("elevation", 0)), d.get("primary_volcano_type", "")))
        else:
            print("volcanoes: no raw file found, skipping")
            return
    else:
        # File is Excel 2003 "XML Spreadsheet" (.xls extension, not binary).
        import re
        import xml.etree.ElementTree as ET
        ns = {"m": "urn:schemas-microsoft-com:office:spreadsheet"}
        text = open(files[0], encoding="utf-8", errors="replace").read()
        # Strip control chars and fix bare ampersands the GVP export leaves unescaped.
        text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", text)
        text = re.sub(r"&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)", "&amp;", text)
        # Escape '<' that does not begin a real tag (e.g. "crust (< 15 km)").
        text = re.sub(r"<(?![A-Za-z/!?])", "&lt;", text)
        tree = ET.ElementTree(ET.fromstring(text))
        rows = []
        for row in tree.iter("{urn:schemas-microsoft-com:office:spreadsheet}Row"):
            vals = []
            for cell in row.findall("m:Cell", ns):
                data = cell.find("m:Data", ns)
                vals.append(data.text if data is not None and data.text is not None else "")
            rows.append(vals)
        header = [h.strip().lower() for h in rows[1]]

        def col(name):
            for i, h in enumerate(header):
                if h.startswith(name):
                    return i
            return None

        ci = {k: col(k) for k in ("volcano name", "latitude", "longitude",
                                 "elevation", "primary volcano type")}
        parsed = []
        for r in rows[2:]:
            if len(r) <= max(v for v in ci.values() if v is not None):
                continue
            try:
                parsed.append((r[ci["volcano name"]],
                               float(r[ci["latitude"]]),
                               float(r[ci["longitude"]]),
                               float(r[ci["elevation"]] or 0),
                               r[ci["primary volcano type"]]))
            except (TypeError, ValueError):
                continue
        rows = parsed

    buf = bytearray()
    meta = []
    for name, la, lo, el, typ in rows:
        buf += struct.pack("<hhh", int(round(la * 100)), int(round(lo * 100)),
                           int(round(max(-500, min(9000, el)))))
        meta.append({"name": name, "type": typ})
    with open(os.path.join(OUT, "volcanoes.bin"), "wb") as f:
        f.write(buf)
    with open(os.path.join(OUT, "volcanoes_meta.json"), "w") as f:
        json.dump({"count": len(meta), "source": "Smithsonian GVP Holocene volcanoes",
                   "encoding": "int16 lat*100, lon*100, elevation_m", "items": meta}, f)
    print(f"volcanoes: {len(meta)}")


def build_topography():
    path = os.path.join(RAW, "earth-topography-10arcmin.nc")
    if not os.path.exists(path):
        print("topography: no raw file, skipping")
        return
    from scipy.interpolate import RegularGridInterpolator
    ds = netCDF4.Dataset(path)
    lat = np.asarray(ds["latitude"][:], dtype=float)
    lon = np.asarray(ds["longitude"][:], dtype=float)
    z = np.ma.filled(ds["topography"][:].astype(float), np.nan)
    ds.close()
    if lat[0] > lat[-1]:
        lat = lat[::-1]
        z = z[::-1, :]
    # Regrid to the same 1 deg grid convention as the tomography: lat -90..90, lon -180..180.
    tlat = np.linspace(-90, 90, 181)
    tlon = np.linspace(-180, 180, 361)
    interp = RegularGridInterpolator((lat, lon), z, bounds_error=False, fill_value=None)
    LON, LAT = np.meshgrid(tlon, tlat)
    out = interp(np.stack([LAT.ravel(), LON.ravel()], axis=-1)).reshape(LAT.shape)
    q = np.round(np.nan_to_num(out)).astype(np.int16)
    q.tofile(os.path.join(OUT, "topo.bin"))
    meta = {
        "source": "ETOPO1 ice-surface topography, 10 arcmin (fatiando-data), regridded to 1 deg",
        "unit": "m above mean sea level",
        "shape": [181, 361],
        "lat_range": [-90, 90],
        "lon_range": [-180, 180],
        "min": float(out.min()),
        "max": float(out.max()),
    }
    with open(os.path.join(OUT, "topo_meta.json"), "w") as f:
        json.dump(meta, f, indent=1)
    print(f"topo: {q.shape} range [{out.min():.0f}, {out.max():.0f}] m")


if __name__ == "__main__":
    build_tomography()
    build_igrf()
    build_volcanoes()
    build_topography()

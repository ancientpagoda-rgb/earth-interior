// IGRF-14 spherical-harmonic magnetic field (Schmidt semi-normalised).
// Reference: IAGA V-MOD / NOAA NCEI geomagnetic field synthesis.
//
// Coefficients are supplied as {g1_0, g1_1, h1_1, ...} in nT.
// field() returns geocentric spherical components (Br, Btheta, Bphi) in nT,
// with theta measured from the north pole.

const A_KM = 6371.2; // IGRF geomagnetic reference radius

export class IGRF {
  constructor(coeffs) {
    this.g = {};
    this.h = {};
    let nmax = 0;
    for (const [key, val] of Object.entries(coeffs)) {
      const kind = key[0];
      const [n, m] = key.slice(1).split("_").map(Number);
      nmax = Math.max(nmax, n);
      if (kind === "g") this.g[`${n},${m}`] = val;
      else this.h[`${n},${m}`] = val;
    }
    this.nmax = nmax;
    // Schmidt quasi-normalisation factors S[n][m].
    const N = nmax;
    this.S = Array.from({ length: N + 1 }, () => new Array(N + 1).fill(0));
    this.S[0][0] = 1;
    for (let n = 1; n <= N; n++) {
      this.S[n][0] = this.S[n - 1][0] * (2 * n - 1) / n;
      for (let m = 1; m <= n; m++) {
        this.S[n][m] = m === 1
          ? this.S[n][m - 1] * Math.sqrt((n - m + 1) * 2 / (n + m))
          : this.S[n][m - 1] * Math.sqrt((n - m + 1) / (n + m));
      }
    }
  }

  // Evaluate field at geocentric colatitude theta (rad), longitude phi (rad), r (km).
  field(theta, phi, r) {
    const N = this.nmax;
    const x = Math.cos(theta);
    const sx = Math.sin(theta) || 1e-9; // guard at poles

    // Unnormalised associated Legendre P[n][m] and its Schmidt-normalised form.
    const P = Array.from({ length: N + 1 }, () => new Array(N + 1).fill(0));
    P[0][0] = 1;
    for (let n = 1; n <= N; n++) {
      for (let m = 0; m <= n; m++) {
        if (n === m) P[n][m] = (m === 1 ? sx : sx * P[n - 1][m - 1]);
        else if (n === 1) P[n][m] = x * P[n - 1][m];
        else P[n][m] = ((2 * n - 1) * x * P[n - 1][m] - (n + m - 1) * P[n - 2][m]) / (n - m);
      }
    }
    for (let n = 0; n <= N; n++)
      for (let m = 0; m <= n; m++) P[n][m] *= this.S[n][m];

    let Br = 0, Bt = 0, Bp = 0;
    for (let n = 1; n <= N; n++) {
      const ar = Math.pow(A_KM / r, n + 2);
      for (let m = 0; m <= n; m++) {
        const cp = Math.cos(m * phi), sp = Math.sin(m * phi);
        const g = this.g[`${n},${m}`] || 0;
        const h = this.h[`${n},${m}`] || 0;
        const gh = g * cp + h * sp;
        const gh2 = h * cp - g * sp;
        Br += (n + 1) * ar * gh * P[n][m];
        Bp += ar * m * gh2 * P[n][m] / sx;
        // dP/dtheta from dP/dx = (n*x*P[n][m] - (n+m)*P[n-1][m]) / (x^2 - 1), times -sin.
        if (n >= 1) {
          const dPdx = (n * x * P[n][m] - (n + m) * P[n - 1][m]) / (x * x - 1);
          const dPdtheta = -sx * dPdx;
          Bt += -ar * gh * dPdtheta;
        }
      }
    }
    return { Br, Bt, Bp };
  }

  // Geocentric cartesian field direction (x toward lon 0, y toward north pole,
  // z toward lon 90 east). Returns a unit vector.
  _dir(t, p, r) {
    const { Br, Bt, Bp } = this.field(t, p, r);
    const st = Math.sin(t), ct = Math.cos(t);
    const bx = Br * st * Math.cos(p) + Bt * ct * Math.cos(p) - Bp * Math.sin(p);
    const by = Br * ct - Bt * st;
    const bz = Br * st * Math.sin(p) + Bt * ct * Math.sin(p) + Bp * Math.cos(p);
    const mag = Math.hypot(bx, by, bz) || 1e-9;
    return [bx / mag, by / mag, bz / mag];
  }

  // Trace a field line from a geocentric lat/lon seed at radius startR (km).
  // Returns [[x,y,z], ...] in km, tracing both directions.
  traceLine(latDeg, lonDeg, startR, { steps = 1200, ds = 70, rMin = 3480, rMax = 45000 } = {}) {
    const t0 = (90 - latDeg) * Math.PI / 180;
    const p0 = lonDeg * Math.PI / 180;

    const march = (sign) => {
      let t = t0, p = p0, r = startR;
      const out = [];
      for (let i = 0; i < steps; i++) {
        const [dx, dy, dz] = this._dir(t, p, r);
        const x = r * Math.sin(t) * Math.cos(p) + sign * dx * ds;
        const y = r * Math.cos(t) + sign * dy * ds;
        const z = r * Math.sin(t) * Math.sin(p) + sign * dz * ds;
        r = Math.hypot(x, y, z);
        if (r < rMin || r > rMax) break;
        t = Math.acos(Math.max(-1, Math.min(1, y / r)));
        p = Math.atan2(z, x);
        out.push([x, y, z]);
      }
      return out;
    };
    const back = march(-1).reverse();
    return back.concat(march(1));
  }
}

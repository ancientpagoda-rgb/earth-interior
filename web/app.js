import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { IGRF } from "./igrf.js";

const R = 1; // display radius of the Earth
const EARTH_KM = 6371;
const CMB_KM = 3480; // core-mantle boundary radius

// ---------- scene ----------
const app = document.getElementById("app");
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x04060d);

const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.01, 100);
camera.position.set(3.0, 1.6, 2.6);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 0.05;
controls.maxDistance = 8;
controls.autoRotate = true;
controls.autoRotateSpeed = 0.35;

scene.add(new THREE.AmbientLight(0xffffff, 1.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(5, 3, 4);
scene.add(sun);

// Earth reference sphere (very faint) + graticule for orientation.
const earth = new THREE.Mesh(
  new THREE.SphereGeometry(R * 0.999, 96, 64),
  new THREE.MeshStandardMaterial({ color: 0x0a1424, roughness: 1, metalness: 0,
    transparent: true, opacity: 0.0, depthWrite: false })
);
earth.renderOrder = -2;
scene.add(earth);

const graticule = new THREE.LineSegments(
  new THREE.WireframeGeometry(new THREE.SphereGeometry(R * 1.0005, 24, 16)),
  new THREE.LineBasicMaterial({ color: 0x1b2a44, transparent: true, opacity: 0.35 })
);
scene.add(graticule);

// ---------- helpers ----------
const DEG = Math.PI / 180;
const $ = (id) => document.getElementById(id);
function toVec(lat, lon, radius) {
  const la = lat * DEG, lo = lon * DEG;
  return new THREE.Vector3(
    radius * Math.cos(la) * Math.cos(lo),
    radius * Math.sin(la),
    radius * Math.cos(la) * Math.sin(lo)
  );
}

// Diverging palette for dVs: blue (fast) -> dark (neutral) -> red (slow).
// Diverging palette for dVs: blue (fast) -> neutral (dark) -> red (slow).
function anomalyColor(v, maxAbs) {
  const t = Math.max(-1, Math.min(1, v / maxAbs));
  const c = new THREE.Color();
  if (t >= 0) {
    // neutral -> hot orange-red
    c.setRGB(0.25 + 0.75 * t, 0.27 + 0.40 * t, 0.32 - 0.20 * t);
  } else {
    // neutral -> vivid blue
    const u = -t;
    c.setRGB(0.25 - 0.10 * u, 0.27 + 0.40 * u, 0.32 + 0.68 * u);
  }
  return c;
}

function makeSliceGeometry(samples) {
  // samples: array of { pos: Vector3, color: Color }
  const positions = new Float32Array(samples.length * 3);
  const colors = new Float32Array(samples.length * 3);
  samples.forEach((s, i) => {
    positions[i * 3] = s.pos.x; positions[i * 3 + 1] = s.pos.y; positions[i * 3 + 2] = s.pos.z;
    colors[i * 3] = s.color.r; colors[i * 3 + 1] = s.color.g; colors[i * 3 + 2] = s.color.b;
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return g;
}

// ---------- load data ----------
const meta = await (await fetch("data/tomo_meta.json")).json();
const [NZ, NY, NX] = meta.shape;
const tomoBuf = new Int8Array(await (await fetch("data/tomo.bin")).arrayBuffer());
const SCALE = meta.value_scale;
const MAXABS = Math.min(8, Math.max(Math.abs(meta.value_min), Math.abs(meta.value_max)));
const latMin = meta.lat_range[0], latMax = meta.lat_range[1]; // -90..90
const lonMin = meta.lon_range[0], lonMax = meta.lon_range[1]; // -180..180
const depths = meta.depth_km;
const R_CMB = CMB_KM / EARTH_KM;

// trilinear sample of dVs at (depthKm, lat, lon)
function sampleTomo(depthKm, lat, lon) {
  // depth -> fractional index
  let dz = 0;
  while (dz < depths.length - 2 && depths[dz + 1] < depthKm) dz++;
  const tz = Math.max(0, Math.min(1, (depthKm - depths[dz]) / (depths[dz + 1] - depths[dz] || 1)));
  const ix = (lon - lonMin) / (lonMax - lonMin) * (NX - 1);
  const iy = (lat - latMin) / (latMax - latMin) * (NY - 1);
  const x0 = Math.floor(ix), y0 = Math.floor(iy);
  const fx = ix - x0, fy = iy - y0;
  const x1 = Math.min(NX - 1, x0 + 1), y1 = Math.min(NY - 1, y0 + 1);
  const at = (z, y, x) => {
    const q = tomoBuf[z * NY * NX + y * NX + x];
    return q === -128 ? NaN : q * SCALE;
  };
  const mix = (a, b, f) => a + (b - a) * f;
  const z0 = dz, z1 = Math.min(NZ - 1, dz + 1);
  const s = (z) => mix(
    mix(at(z, y0, x0), at(z, y0, x1), fx),
    mix(at(z, y1, x0), at(z, y1, x1), fx),
    fy
  );
  const v = mix(s(z0), s(z1), tz);
  return isNaN(v) ? 0 : v;
}

const radiusForDepth = (depthKm) => Math.max(R_CMB, (EARTH_KM - depthKm) / EARTH_KM);

// ---------- tomography group ----------
const tomoGroup = new THREE.Group();
scene.add(tomoGroup);
const sliceMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide,
  transparent: true, opacity: 0.72, depthWrite: false });
const merMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide,
  transparent: true, opacity: 0.5, depthWrite: false });

// Equatorial slice (lat sweep x lon sweep at fixed depth), rendered on a
// display shell whose radius is user-controlled ("peel") so it stays visible.
function buildEquator(depthIdx) {
  const depthKm = depths[depthIdx];
  const rr = peelRadius;
  const samples = [];
  const NL = 180, NLON = 360;
  for (let i = 0; i <= NL; i++) {
    const lat = -90 + (180 * i) / NL;
    for (let j = 0; j <= NLON; j++) {
      const lon = -180 + (360 * j) / NLON;
      const v = sampleTomo(depthKm, lat, lon);
      samples.push({ pos: toVec(lat, lon, rr), color: anomalyColor(v, MAXABS) });
    }
  }
  return samples;
}

// Meridional slice (lat sweep x depth sweep at fixed longitude).
function buildMeridian(lonDeg) {
  const samples = [];
  const NLAT = 120, NDEP = 60;
  for (let i = 0; i <= NDEP; i++) {
    const depthKm = depths[0] + (depths[depths.length - 1] - depths[0]) * i / NDEP;
    const rr = radiusForDepth(depthKm);
    for (let j = 0; j <= NLAT; j++) {
      const lat = -90 + (180 * j) / NLAT;
      const v = sampleTomo(depthKm, lat, lonDeg);
      samples.push({ pos: toVec(lat, lonDeg, rr), color: anomalyColor(v, MAXABS) });
    }
  }
  return samples;
}

let eqMesh, merMeshes = [];
let peelRadius = 0.7; // display radius of the equatorial slice (not a physical radius)
function rebuildTomography(depthIdx) {
  if (eqMesh) { eqMesh.geometry.dispose(); tomoGroup.remove(eqMesh); }
  eqMesh = new THREE.Mesh(makeSliceGeometry(buildEquator(depthIdx)), sliceMat);
  tomoGroup.add(eqMesh);
  document.getElementById("depthLabel").textContent = `${depths[depthIdx].toFixed(0)} km depth`;
}

function buildMeridians() {
  for (const m of merMeshes) { m.geometry.dispose(); tomoGroup.remove(m); }
  merMeshes = [];
  for (const lon of [0, 90]) {
    const m = new THREE.Mesh(makeSliceGeometry(buildMeridian(lon)), merMat);
    merMeshes.push(m);
    tomoGroup.add(m);
  }
}
rebuildTomography(20);
buildMeridians();

// ---------- topography + strata book ----------
// Real relief (ETOPO1, 1 deg) drives the surface and water pages; the deeper
// pages sit at true structural boundaries and are colored by tomography.
// ---------- topography (1 deg grid from ETOPO1) ----------
const topoMeta = await (await fetch("data/topo_meta.json")).json();
const topoBuf = new Int16Array(await (await fetch("data/topo.bin")).arrayBuffer());
const [TOPO_NY, TOPO_NX] = topoMeta.shape;
function sampleTopo(lat, lon) {
  const ix = (lon - topoMeta.lon_range[0]) / (topoMeta.lon_range[1] - topoMeta.lon_range[0]) * (TOPO_NX - 1);
  const iy = (lat - topoMeta.lat_range[0]) / (topoMeta.lat_range[1] - topoMeta.lat_range[0]) * (TOPO_NY - 1);
  const x0 = Math.max(0, Math.min(TOPO_NX - 2, Math.floor(ix)));
  const y0 = Math.max(0, Math.min(TOPO_NY - 2, Math.floor(iy)));
  const fx = ix - x0, fy = iy - y0;
  const at = (y, x) => topoBuf[y * TOPO_NX + x];
  const mix = (a, b, f) => a + (b - a) * f;
  return mix(mix(at(y0, x0), at(y0, x0 + 1), fx),
             mix(at(y0 + 1, x0), at(y0 + 1, x0 + 1), fx), fy);
}

const shellGroup = new THREE.Group();
shellGroup.visible = false;
scene.add(shellGroup);
let strataBuilt = false;
let bookMode = false;

// Pages of the strata book, outermost first, at real structural boundaries.
// Opacity grows with depth so inner pages stay readable through the stack.
const STRATA = [
  { name: "Surface topography", r: 1.0, kind: "topo", opacity: 0.85 },
  { name: "Ocean water", r: 0.999, kind: "water", opacity: 0.5 },
  { name: "Crust (to Moho, 35 km)", r: (EARTH_KM - 35) / EARTH_KM, kind: "tomo", opacity: 0.55 },
  { name: "Lithosphere (to 120 km)", r: (EARTH_KM - 120) / EARTH_KM, kind: "tomo", opacity: 0.55 },
  { name: "Upper mantle (to 410 km)", r: (EARTH_KM - 410) / EARTH_KM, kind: "tomo", opacity: 0.55 },
  { name: "Transition zone (410-660 km)", r: (EARTH_KM - 660) / EARTH_KM, kind: "tomo", opacity: 0.55 },
  { name: "Lower mantle (~1,500 km)", r: (EARTH_KM - 1500) / EARTH_KM, kind: "tomo", opacity: 0.55 },
  { name: "D'' layer (~2,700 km)", r: (EARTH_KM - 2700) / EARTH_KM, kind: "tomo", opacity: 0.6 },
  { name: "Core-mantle boundary", r: CMB_KM / EARTH_KM, kind: "tomo", opacity: 0.65 },
];

// Topography ramp: sea floor blues, lowlands green, peaks brown to white.
function topoColor(e) {
  const stops = [
    [-9000, [0.03, 0.10, 0.28]],
    [-2000, [0.06, 0.22, 0.45]],
    [-200, [0.10, 0.40, 0.60]],
    [0, [0.15, 0.50, 0.30]],
    [800, [0.40, 0.52, 0.24]],
    [2500, [0.55, 0.40, 0.22]],
    [5000, [0.85, 0.84, 0.82]],
  ];
  const c = new THREE.Color();
  if (e <= stops[0][0]) return c.setRGB(...stops[0][1]);
  if (e >= stops[stops.length - 1][0]) return c.setRGB(...stops[stops.length - 1][1]);
  for (let i = 1; i < stops.length; i++) {
    if (e <= stops[i][0]) {
      const [e0, c0] = stops[i - 1], [e1, c1] = stops[i];
      const t = (e - e0) / (e1 - e0);
      return c.setRGB(c0[0] + (c1[0] - c0[0]) * t,
                      c0[1] + (c1[1] - c0[1]) * t,
                      c0[2] + (c1[2] - c0[2]) * t);
    }
  }
  return c;
}

// Remove a wedge of triangles so the pages read as a cutaway (nested arcs),
// like an orange peel opened up. Keeps every triangle whose centroid lies
// outside the wedge centred on `centerDeg`.
function cutWedge(geo, centerDeg, widthDeg) {
  const pos = geo.attributes.position;
  const idx = geo.index.array;
  const half = widthDeg / 2;
  const lon = (i) => Math.atan2(pos.getZ(i), pos.getX(i)) * 180 / Math.PI;
  const keep = [];
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2];
    const m = (lon(a) + lon(b) + lon(c)) / 3;
    const d = Math.abs((((m - centerDeg) % 360) + 540) % 360 - 180);
    if (d > half) keep.push(a, b, c);
  }
  geo.setIndex(keep);
}

function buildStrata() {
  for (const s of STRATA) {
    const [ws, hs] = s.kind === "tomo" ? [144, 72] : [180, 90];
    const geo = new THREE.SphereGeometry(s.r, ws, hs);
    const pos = geo.attributes.position;
    const comps = s.kind === "tomo" || s.kind === "water" ? 4 : 4;
    const colors = new Float32Array(pos.count * comps);
    const c = new THREE.Color();
    const depthKm = Math.min(depths[depths.length - 1], (1 - s.r) * EARTH_KM);
    for (let k = 0; k < pos.count; k++) {
      const x = pos.getX(k), y = pos.getY(k), z = pos.getZ(k);
      const lat = Math.asin(Math.max(-1, Math.min(1, y / s.r))) * 180 / Math.PI;
      const lon = Math.atan2(z, x) * 180 / Math.PI;
      if (s.kind === "topo") {
        // Acetate page: solid over land, mostly clear over ocean.
        const e = sampleTopo(lat, lon);
        c.copy(topoColor(e));
        colors[k * 4] = c.r; colors[k * 4 + 1] = c.g; colors[k * 4 + 2] = c.b;
        colors[k * 4 + 3] = e >= 0 ? 1.0 : 0.15;
      } else if (s.kind === "water") {
        // RGBA: blue only where the surface is below sea level.
        const ocean = sampleTopo(lat, lon) < 0;
        colors[k * 4] = 0.16; colors[k * 4 + 1] = 0.44; colors[k * 4 + 2] = 0.88;
        colors[k * 4 + 3] = ocean ? 1 : 0;
      } else {
        // Page-identified color: hue by depth (cyan surface -> magenta CMB),
        // brightness and ink by anomaly strength.
        const v = sampleTomo(depthKm, lat, lon);
        const t = Math.min(1, Math.abs(v / MAXABS));
        const frac = Math.max(0, Math.min(1, (1 - s.r) / (1 - CMB_KM / EARTH_KM)));
        const hue = (0.5 - 0.65 * frac + 1) % 1;
        c.setHSL(hue, 0.9, 0.3 + 0.4 * t);
        colors[k * 4] = c.r; colors[k * 4 + 1] = c.g; colors[k * 4 + 2] = c.b;
        colors[k * 4 + 3] = 0.35 + 0.65 * Math.sqrt(t);
      }
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, comps));
    cutWedge(geo, 39, 90);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, opacity: s.opacity,
      depthWrite: false, side: THREE.DoubleSide,
    }));
    mesh.userData.r = s.r;
    mesh.userData.name = s.name;
    shellGroup.add(mesh);
  }
  strataBuilt = true;
}

function applyPeel() {
  for (const m of shellGroup.children) m.visible = m.userData.r <= peelRadius + 1e-6;
}

function updateShellLabel() {
  const vis = shellGroup.children.filter((m) => m.visible);
  $("depthLabel").textContent = vis.length
    ? `page ${vis.length}/${STRATA.length}: ${vis[0].userData.name}`
    : "all pages peeled away";
}

function setBookMode(on) {
  bookMode = on;
  if (on && !strataBuilt) buildStrata();
  if (on) {
    peelRadius = 1.0;
    $("peel").value = 100;
    applyPeel();
    updateShellLabel();
    if (camera.position.length() > 2.0) camera.position.setLength(2.0);
  } else {
    $("depthLabel").textContent = `${depths[Number($("depth").value)].toFixed(0)} km depth`;
  }
  const tomoOn = $("tomoOn").checked;
  tomoGroup.visible = tomoOn && !on;
  shellGroup.visible = tomoOn && on;
}

// ---------- core magnetic field ----------
const igrfData = await (await fetch("data/igrf14.json")).json();
const igrf = new IGRF(igrfData.coeffs);
const coreGroup = new THREE.Group();
scene.add(coreGroup);

// Core layers at true radii (km / 6371): CMB 3480, ICB 1221, inner core solid.
const R_ICB = 1221 / EARTH_KM;
// CMB shell: real tomography at the deepest model layer, showing LLSVP structure.
function buildCmbShell() {
  const rr = CMB_KM / EARTH_KM;
  const depthKm = depths[depths.length - 1];
  const geo = new THREE.SphereGeometry(rr, 160, 80);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let k = 0; k < pos.count; k++) {
    const x = pos.getX(k), y = pos.getY(k), z = pos.getZ(k);
    const lat = Math.asin(Math.max(-1, Math.min(1, y / rr))) * 180 / Math.PI;
    const lon = Math.atan2(z, x) * 180 / Math.PI;
    c.copy(anomalyColor(sampleTomo(depthKm, lat, lon), MAXABS));
    colors[k * 3] = c.r; colors[k * 3 + 1] = c.g; colors[k * 3 + 2] = c.b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, opacity: 0.7,
    depthWrite: false, side: THREE.DoubleSide,
  }));
}
coreGroup.add(buildCmbShell());

// Liquid outer core (Fe-Ni), faint orange.
const outerCore = new THREE.Mesh(
  new THREE.SphereGeometry((CMB_KM / EARTH_KM) * 0.995, 48, 32),
  new THREE.MeshBasicMaterial({ color: 0xff7a30, transparent: true, opacity: 0.07,
    depthWrite: false, side: THREE.DoubleSide })
);
coreGroup.add(outerCore);

// Inner-core boundary ring.
coreGroup.add(new THREE.Mesh(
  new THREE.SphereGeometry(R_ICB, 48, 32),
  new THREE.MeshBasicMaterial({ color: 0xffe1a0, wireframe: true, transparent: true, opacity: 0.25 })
));

// Solid inner core (Fe-Ni), crystallising from the outer core.
const innerCore = new THREE.Mesh(
  new THREE.SphereGeometry(R_ICB * 0.985, 48, 32),
  new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.55,
    depthWrite: false, side: THREE.DoubleSide })
);
coreGroup.add(innerCore);

// Trace field lines from the magnetic equator (dipole axis ~ 10 deg lat).
const lineMat = new THREE.LineBasicMaterial({ color: 0xa8f4ff, transparent: true, opacity: 1.0 });
for (let k = 0; k < 16; k++) {
  const lon = k * 22.5;
  const pts = igrf.traceLine(8, lon, EARTH_KM * 1.02, { steps: 900, ds: 90, rMin: CMB_KM, rMax: 26000 });
  if (pts.length < 2) continue;
  const geo = new THREE.BufferGeometry().setFromPoints(
    pts.map(([x, y, z]) => new THREE.Vector3(x / EARTH_KM, y / EARTH_KM, z / EARTH_KM))
  );
  coreGroup.add(new THREE.Line(geo, lineMat));
}

// ---------- volcanoes ----------
const vmeta = await (await fetch("data/volcanoes_meta.json")).json();
const vbuf = await (await fetch("data/volcanoes.bin")).arrayBuffer();
const vcount = vmeta.count;
const vView = new DataView(vbuf);
const vMesh = new THREE.InstancedMesh(
  new THREE.SphereGeometry(0.02, 10, 8),
  new THREE.MeshBasicMaterial({ color: 0xffc0a0 }),
  vcount
);
// Soft glow shell behind each marker.
const glowMesh = new THREE.InstancedMesh(
  new THREE.SphereGeometry(0.038, 8, 6),
  new THREE.MeshBasicMaterial({ color: 0xff5a2a, transparent: true, opacity: 0.22 }),
  vcount
);
const dummy = new THREE.Object3D();
for (let i = 0; i < vcount; i++) {
  const lat = vView.getInt16(i * 6 + 0, true) / 100;
  const lon = vView.getInt16(i * 6 + 2, true) / 100;
  const p = toVec(lat, lon, R * 1.004);
  dummy.position.copy(p);
  dummy.updateMatrix();
  vMesh.setMatrixAt(i, dummy.matrix);
  glowMesh.setMatrixAt(i, dummy.matrix);
}
vMesh.instanceMatrix.needsUpdate = true;
glowMesh.instanceMatrix.needsUpdate = true;
scene.add(glowMesh);
scene.add(vMesh);

// ---------- UI ----------
$("depth").max = String(NZ - 1);
$("depth").oninput = (e) => rebuildTomography(Number(e.target.value));
$("peel").oninput = (e) => {
  peelRadius = Number(e.target.value) / 100;
  if (bookMode) { applyPeel(); updateShellLabel(); }
  else rebuildTomography(Number($("depth").value));
};
$("bookOn").onchange = (e) => setBookMode(e.target.checked);
$("tomoOn").onchange = (e) => {
  const on = e.target.checked;
  tomoGroup.visible = on && !bookMode;
  shellGroup.visible = on && bookMode;
};
$("coreOn").onchange = (e) => { coreGroup.visible = e.target.checked; };
$("volcOn").onchange = (e) => {
  vMesh.visible = e.target.checked;
  glowMesh.visible = e.target.checked;
};
$("note").textContent =
  `Tomography shows seismic shear-wave speed anomaly (${meta.shape[2]}x${meta.shape[1]} grid, ` +
  `${depths.length} depth layers to ${depths[depths.length - 1].toFixed(0)} km), an indirect proxy for ` +
  `temperature and composition. Volcanoes mark magma sources in the crust. ` +
  `Core layers: liquid outer core, solid inner core, and the CMB shell colored by the deepest tomography. ` +
  `Zoom in past the surface to explore them.`;

// Hover tooltip on volcanoes.
const ray = new THREE.Raycaster();
ray.params.Points = { threshold: 0.02 };
const mouse = new THREE.Vector2();
const tip = $("tooltip");
renderer.domElement.addEventListener("pointermove", (e) => {
  mouse.x = (e.clientX / innerWidth) * 2 - 1;
  mouse.y = -(e.clientY / innerHeight) * 2 + 1;
  ray.setFromCamera(mouse, camera);
  const hit = ray.intersectObject(vMesh, false)[0];
  if (hit && hit.instanceId != null) {
    const it = vmeta.items[hit.instanceId];
    tip.textContent = `${it.name} - ${it.type}`;
    tip.style.left = e.clientX + 12 + "px";
    tip.style.top = e.clientY + 12 + "px";
    tip.style.opacity = 1;
  } else {
    tip.style.opacity = 0;
  }
});

// ---------- loop ----------
const params = new URLSearchParams(location.search);
if (params.get("layers") === "1") {
  $("bookOn").checked = true;
  setBookMode(true);
}
if (params.get("r")) camera.position.setLength(Number(params.get("r")));
addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
function animate() {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}
animate();

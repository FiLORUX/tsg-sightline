// The invented plan the base drawing swap is tested and rendered with: a
// scan and a DXF of the same hall, with positions placed on the scan.
// Nothing here describes a real venue.

// The invented plan, in metres, x east and y north: a 60 by 40 m hall with a
// stage on the north wall, a control room on the east side, two columns and
// a diagonal screen in the north-west corner.
const rect = (x0, y0, x1, y1) => [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]];
export const PLAN = [
  ...rect(0, 0, 60, 40), ...rect(24, 32, 36, 38), ...rect(48, 26, 56, 32),
  ...rect(9.5, 9.5, 10.5, 10.5), ...rect(49.5, 9.5, 50.5, 10.5), [4, 36, 14, 26]
];
// The two points the operator matches: the stage's south-west corner and the
// control room's south-east corner, 33.9 m apart.
export const MATCH = [[24, 32], [56, 26]];

// The raster is a scan of the plan at 16 px/m, turned 4° clockwise on the
// sheet and offset: z = S·e^(iθ)·(X − iY) + O, with y running down.
export const SCAN = { S: 16, theta: 4, ox: 150, oy: 800, width: 1400, height: 1000 };
export function scanPoint([X, Y]) {
  const t = SCAN.theta * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
  return { x: SCAN.ox + SCAN.S * (c * X + s * Y), y: SCAN.oy + SCAN.S * (s * X - c * Y) };
}

// The DXF of the same plan in millimetres, with or without its units
// declared in the header.
export function planDxf(declared = true) {
  const line = ([x1, y1, x2, y2]) => ['0', 'LINE', '8', 'WALLS', '10', x1 * 1000, '20', y1 * 1000, '11', x2 * 1000, '21', y2 * 1000].map(String);
  const header = declared ? ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC'] : [];
  return [...header, '0', 'SECTION', '2', 'ENTITIES', ...PLAN.flatMap(line), '0', 'ENDSEC', '0', 'EOF'].join('\n');
}

// Positions on the scan, given where they truly stand in the hall and the
// way they truly face (degrees clockwise from north).
export const TRUE_POSITIONS = [
  { id: 'p1', number: '1', mount: 'tripodHeavy', at: [30, 20], facing: 0, path: [[30, 20], [35, 22]] },
  { id: 'p2', number: '2', mount: 'tripodDolly', at: [12, 34], facing: 135, path: [] },
  { id: 'p3', number: '3', mount: 'steadicam', at: [50, 15], facing: 270, path: [[50, 15], [45, 18], [40, 15]] }
];
export const TARGET = [30, 25], REGISTRATION = { at: [5, 3], rotation: 10 };
// Plan metres on the scan: x right, y up from the drawing's bottom edge.
export const scanMetres = (p) => { const q = scanPoint(p); return [q.x / SCAN.S, (SCAN.height - q.y) / SCAN.S]; };

export function scanProject(background, extra = {}) {
  const reg = scanMetres(REGISTRATION.at), target = scanMetres(TARGET);
  return {
    format: 'camera-plan/6',
    meta: { production: 'Synthetic hall', venue: 'Synthetic venue', date: '2026-01-31', revision: 'T1', author: 'Test' },
    content: { width: SCAN.width, height: SCAN.height }, pxPerMetre: SCAN.S, calibrated: true,
    scaleEvidence: { status: 'verified', method: 'Synthetic reference', source: 'Synthetic', pxPerMetre: SCAN.S },
    previs: { registration: { x: reg[0], y: reg[1], z: 0, rotation: REGISTRATION.rotation, confirmed: false }, target: [...target, 1.5] },
    plotRatio: null, background: { href: background, width: SCAN.width, height: SCAN.height }, vector: null,
    sheet: { paper: 'A3', ratio: 'fit' },
    cameras: TRUE_POSITIONS.map((p) => ({
      id: p.id, number: p.number, label: 'Position ' + p.number, mount: p.mount, ...scanPoint(p.at), heading: p.facing + SCAN.theta,
      headPan: 0, wide: 4.5, tele: 63, imagerId: 'b4', imagerWidth: 9.59, throwMetres: 20, height: 2, path: p.path.map(scanPoint), grip: {}
    })),
    dimensions: [{ a: scanPoint([10, 10]), b: scanPoint([50, 10]) }],
    nextNumber: 4, ...extra
  };
}


/**
 * The little clinic on the home page. Everything in it follows from one number,
 * the time of night, so dragging the slider back and forth always shows the
 * same thing at the same time. It only draws while something is moving.
 */
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  CatmullRomCurve3,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DirectionalLight,
  ExtrudeGeometry,
  Group,
  HemisphereLight,
  IcosahedronGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NeutralToneMapping,
  PCFSoftShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Points,
  PointsMaterial,
  Scene,
  Shape,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type BufferGeometry as Geometry,
  type Material,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { ENQUIRIES, START, carAway, daylight, filed, flight, isOpen, staffLights, type Enquiry } from './night.ts';

const KIND_COLOR: Record<Enquiry['kind'], string> = { answer: '#5bbfae', visit: '#e3b475', urgent: '#e2725b' };

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const pop = (t: number) => (t <= 0 ? 0 : 1 + 2.3 * (t - 1) ** 3 + 1.3 * (t - 1) ** 2);

function picture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext('2d')!);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** A molar, as the sign on the roof. */
function toothShape(): Shape {
  const s = new Shape();
  s.moveTo(0, 0.34);
  s.bezierCurveTo(0.12, 0.46, 0.42, 0.46, 0.42, 0.14);
  s.bezierCurveTo(0.42, -0.08, 0.3, -0.14, 0.27, -0.34);
  s.bezierCurveTo(0.24, -0.54, 0.12, -0.56, 0.1, -0.36);
  s.bezierCurveTo(0.08, -0.18, -0.08, -0.18, -0.1, -0.36);
  s.bezierCurveTo(-0.12, -0.56, -0.24, -0.54, -0.27, -0.34);
  s.bezierCurveTo(-0.3, -0.14, -0.42, -0.08, -0.42, 0.14);
  s.bezierCurveTo(-0.42, 0.46, -0.12, 0.46, 0, 0.34);
  return s;
}

function bubbleShape(): Shape {
  const s = new Shape();
  const w = 0.34;
  const h = 0.22;
  const r = 0.1;
  s.moveTo(-w + r, h);
  s.lineTo(w - r, h);
  s.quadraticCurveTo(w, h, w, h - r);
  s.lineTo(w, -h + r);
  s.quadraticCurveTo(w, -h, w - r, -h);
  s.lineTo(-0.04, -h);
  s.lineTo(-0.2, -h - 0.15);
  s.lineTo(-0.18, -h);
  s.lineTo(-w + r, -h);
  s.quadraticCurveTo(-w, -h, -w, -h + r);
  s.lineTo(-w, h - r);
  s.quadraticCurveTo(-w, h, -w + r, h);
  return s;
}

export function createScene(canvas: HTMLCanvasElement) {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  // Keeps the lit window warm instead of burning out to yellow.
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 1.12;
  const scene = new Scene();
  const camera = new PerspectiveCamera(27, 1, 0.1, 80);
  const world = new Group();
  scene.add(world);

  const paint = (color: string, roughness = 0.85, extra: Record<string, unknown> = {}) => new MeshStandardMaterial({ color, roughness, ...extra });
  const mats = {
    wall: paint('#efe5d2'),
    trim: paint('#22324a', 0.6),
    roof: paint('#2a3a52', 0.8),
    grass: paint('#58735c', 1),
    path: paint('#cfc3ab', 0.95),
    slab: paint('#8d7c62', 1),
    wood: paint('#9a6a34', 0.7),
    leaf: paint('#3f6652', 1),
    leaf2: paint('#4d7a60', 1),
    dark: paint('#17212f', 0.5),
    car: paint('#b4533c', 0.35, { metalness: 0.15 }),
    glassDark: paint('#26364c', 0.15, { metalness: 0.3 }),
  };
  const add = (geometry: Geometry, material: Material, x: number, y: number, z: number, parent: Group = world, shadow = true) => {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };

  // ------------------------------------------------------------- the plot
  add(new RoundedBoxGeometry(7.6, 0.5, 5.6, 4, 0.2), mats.slab, 0, -0.32, 0);
  add(new RoundedBoxGeometry(7.6, 0.16, 5.6, 3, 0.08), mats.grass, 0, 0, 0);
  add(new BoxGeometry(7.3, 0.03, 1.15), mats.path, 0, 0.085, 2.0, world, false);
  add(new BoxGeometry(0.95, 0.03, 1.2), mats.path, 0.55, 0.086, 1.0, world, false);

  // --------------------------------------------------------- the building
  const house = new Group();
  house.position.set(-0.25, 0.08, -0.75);
  world.add(house);
  add(new BoxGeometry(4.6, 1.75, 2.3), mats.wall, 0, 0.875, 0, house);
  add(new BoxGeometry(4.85, 0.16, 2.55), mats.roof, 0, 1.83, 0, house);
  add(new BoxGeometry(4.55, 0.1, 2.25), mats.trim, 0, 1.94, 0, house);
  add(new BoxGeometry(4.7, 0.18, 2.4), mats.trim, 0, 0.09, 0, house);

  // Door, with the sign that turns over at closing time.
  add(new BoxGeometry(0.78, 1.32, 0.08), mats.trim, 0.8, 0.76, 1.16, house);
  add(new BoxGeometry(0.56, 1.02, 0.04), mats.glassDark, 0.8, 0.82, 1.21, house, false);
  add(new BoxGeometry(1.25, 0.08, 0.55), mats.wood, 0.8, 1.52, 1.36, house);
  const doorSign = (text: string, color: string) =>
    picture(256, 128, (g) => {
      g.fillStyle = '#fbf7ee';
      g.fillRect(0, 0, 256, 128);
      g.fillStyle = color;
      g.font = '600 62px system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(text, 128, 68);
    });
  const openSign = new MeshBasicMaterial({ map: doorSign('OPEN', '#1f6b63') });
  const closedSign = new MeshBasicMaterial({ map: doorSign('CLOSED', '#9b3b2a') });
  const sign = add(new BoxGeometry(0.4, 0.2, 0.02), openSign, 0.8, 0.95, 1.245, house, false);

  // Windows of the rooms people work in: dark once they have gone home.
  const roomLight = new MeshStandardMaterial({ color: '#33445c', emissive: '#ffdca0', emissiveIntensity: 0, roughness: 0.3 });
  const pane = (x: number, y: number, w: number, h: number) => {
    add(new BoxGeometry(w + 0.14, h + 0.14, 0.06), mats.trim, x, y, 1.155, house);
    add(new BoxGeometry(w, h, 0.03), roomLight, x, y, 1.19, house, false);
    add(new BoxGeometry(0.035, h, 0.02), mats.trim, x, y, 1.21, house, false);
  };
  pane(1.75, 1.02, 0.66, 0.7);
  for (const z of [-0.5, 0.45]) {
    const frame = add(new BoxGeometry(0.06, 0.84, 0.74), mats.trim, 2.31, 1.02, z, house);
    frame.castShadow = false;
    add(new BoxGeometry(0.03, 0.7, 0.6), roomLight, 2.345, 1.02, z, house, false);
  }

  // The front desk: a bay window with the light always on.
  const bay = new Group();
  bay.position.set(-1.05, 0, 1.15);
  house.add(bay);
  const glow = new MeshStandardMaterial({ color: '#f7d9a4', emissive: '#ffb04a', emissiveIntensity: 0.4, roughness: 0.9 });
  add(new BoxGeometry(1.9, 0.5, 0.62), mats.wall, 0, 0.33, 0.2, bay);
  add(new BoxGeometry(2.05, 0.09, 0.74), mats.wood, 0, 1.52, 0.2, bay);
  add(new PlaneGeometry(1.72, 0.92), glow, 0, 1.03, 0.015, bay, false);
  for (const x of [-0.9, 0.9]) add(new BoxGeometry(0.08, 0.94, 0.08), mats.trim, x, 1.04, 0.47, bay);
  for (const x of [-0.9, 0.9]) add(new BoxGeometry(0.08, 0.94, 0.08), mats.trim, x, 1.04, 0.03, bay);
  add(new BoxGeometry(1.88, 0.06, 0.08), mats.trim, 0, 0.59, 0.47, bay);
  add(new BoxGeometry(1.5, 0.07, 0.3), mats.wood, 0, 0.72, 0.2, bay, false);
  const screen = new MeshStandardMaterial({ color: '#0f2f2c', emissive: '#5bbfae', emissiveIntensity: 0.9 });
  add(new BoxGeometry(0.42, 0.28, 0.03), screen, -0.12, 0.96, 0.17, bay, false);
  add(new BoxGeometry(0.05, 0.12, 0.05), mats.dark, -0.12, 0.79, 0.15, bay, false);
  const shade = new MeshStandardMaterial({ color: '#ffe2ae', emissive: '#ffc977', emissiveIntensity: 1.2 });
  add(new CylinderGeometry(0.018, 0.018, 0.22, 8), mats.dark, 0.5, 0.86, 0.2, bay, false);
  add(new ConeGeometry(0.15, 0.17, 20, 1, true), shade, 0.5, 1.02, 0.2, bay, false);
  const deskLight = new PointLight('#ffb95e', 0, 6.5, 1.7);
  deskLight.position.set(0, 1.05, 0.95);
  bay.add(deskLight);

  // The tooth on the roof.
  const tooth = add(new ExtrudeGeometry(toothShape(), { depth: 0.12, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.035, bevelSegments: 3, curveSegments: 18 }), new MeshStandardMaterial({ color: '#fffaf0', emissive: '#ffe9c4', emissiveIntensity: 0, roughness: 0.35 }), 1.35, 2.62, 0.35, house);
  add(new BoxGeometry(0.06, 0.4, 0.06), mats.trim, 1.2, 2.15, 0.4, house);
  add(new BoxGeometry(0.06, 0.4, 0.06), mats.trim, 1.5, 2.15, 0.4, house);

  // --------------------------------------------------------------- outside
  const tree = (x: number, z: number, s: number) => {
    add(new CylinderGeometry(0.06 * s, 0.09 * s, 0.6 * s, 8), mats.wood, x, 0.36 * s, z);
    add(new IcosahedronGeometry(0.5 * s, 1), mats.leaf, x, 0.98 * s, z);
    add(new IcosahedronGeometry(0.34 * s, 1), mats.leaf2, x + 0.22 * s, 1.36 * s, z + 0.08);
  };
  tree(-3.2, -1.5, 1.25);
  tree(-3.15, 0.75, 0.9);
  tree(3.25, -1.85, 1.1);
  for (const x of [-2.15, 1.75, 2.15]) add(new IcosahedronGeometry(0.2, 1), mats.leaf2, x, 0.2, 0.68);

  const post = new Group();
  post.position.set(-2.75, 0.08, 2.35);
  world.add(post);
  add(new CylinderGeometry(0.03, 0.045, 1.7, 10), mats.dark, 0, 0.85, 0, post);
  add(new BoxGeometry(0.4, 0.04, 0.05), mats.dark, 0.16, 1.7, 0, post);
  const bulb = new MeshStandardMaterial({ color: '#fff1d0', emissive: '#ffd894', emissiveIntensity: 0 });
  add(new SphereGeometry(0.09, 16, 12), bulb, 0.33, 1.62, 0, post, false);
  const streetLight = new PointLight('#ffcf8a', 0, 4.5, 1.8);
  streetLight.position.set(0.33, 1.5, 0);
  post.add(streetLight);

  const car = new Group();
  world.add(car);
  add(new RoundedBoxGeometry(1.25, 0.3, 0.62, 3, 0.09), mats.car, 0, 0.27, 0, car);
  add(new RoundedBoxGeometry(0.68, 0.28, 0.54, 3, 0.1), mats.glassDark, -0.05, 0.51, 0, car);
  const headlights = new MeshStandardMaterial({ color: '#fff3d6', emissive: '#ffe7b0', emissiveIntensity: 0 });
  for (const z of [-0.2, 0.2]) add(new BoxGeometry(0.03, 0.08, 0.12), headlights, 0.63, 0.29, z, car, false);
  const tyre = new CylinderGeometry(0.13, 0.13, 0.1, 18).rotateX(Math.PI / 2);
  for (const x of [-0.38, 0.38]) for (const z of [-0.29, 0.29]) add(tyre, mats.dark, x, 0.14, z, car);

  // ------------------------------------------------ messages and their cards
  const rack = new Group();
  rack.position.set(2.75, 0.1, 0.95);
  world.add(rack);
  add(new BoxGeometry(1.5, 0.07, 0.42), mats.wood, 0, 0.42, 0, rack);
  for (const x of [-0.65, 0.65]) add(new BoxGeometry(0.07, 0.4, 0.34), mats.wood, x, 0.2, 0, rack);
  const bubbleGeometry = new ExtrudeGeometry(bubbleShape(), { depth: 0.08, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.025, bevelSegments: 2, curveSegments: 8 });
  const deskAt = new Vector3(-1.3, 1.15, 0.85);
  const from = [new Vector3(-6.2, 2.4, 3), new Vector3(-2.6, 5, 2.4), new Vector3(3.4, 4.6, 3.2), new Vector3(-5.6, 3.6, 1.6), new Vector3(1.2, 5.2, 3), new Vector3(5.4, 3.4, 3)];
  const paper = paint('#fffaf0', 0.8);
  const enquiries = ENQUIRIES.map((e, i) => {
    const color = KIND_COLOR[e.kind];
    const bubble = new Group();
    const body = new Mesh(bubbleGeometry, new MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.35, roughness: 0.5 }));
    body.castShadow = true;
    bubble.add(body);
    for (const x of [-0.13, 0, 0.13]) {
      const dot = new Mesh(new SphereGeometry(0.035, 12, 8), new MeshBasicMaterial({ color: '#15202f' }));
      dot.position.set(x, 0, 0.115);
      bubble.add(dot);
    }
    world.add(bubble);
    const start = from[i % from.length];
    const curve = new CatmullRomCurve3([start, start.clone().lerp(deskAt, 0.55).add(new Vector3(0, 0.7, 0.9)), deskAt.clone().add(new Vector3(0, 0.12, 0.75)), deskAt]);
    const card = new Group();
    const sheet = new Mesh(new RoundedBoxGeometry(0.19, 0.27, 0.03, 2, 0.012), paper);
    sheet.castShadow = true;
    sheet.position.y = 0.135;
    const band = new Mesh(new BoxGeometry(0.19, 0.075, 0.034), new MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.25, roughness: 0.6 }));
    band.position.y = 0.232;
    card.add(sheet, band);
    card.position.set(-0.57 + i * 0.228, 0.455, 0.02);
    card.rotation.x = -0.14;
    rack.add(card);
    return { e, bubble, curve, card };
  });

  // ------------------------------------------------------------- sky and light
  // Fixed to the camera, so the sky stays behind the plot whichever way it turns.
  scene.add(camera);
  const starAt = new Float32Array(170 * 3);
  for (let i = 0; i < 170; i++) {
    // A fixed scatter: the sky looks the same on every visit.
    const x = (i * 0.618034) % 1;
    const y = (i * 0.754878) % 1;
    starAt.set([(x - 0.5) * 24, 0.4 + y * y * 7.6, -34 - ((i * 7) % 5)], i * 3);
  }
  const starField = new BufferGeometry();
  starField.setAttribute('position', new BufferAttribute(starAt, 3));
  const starMaterial = new PointsMaterial({ color: '#f4e9d2', size: 0.075, transparent: true, opacity: 0, depthWrite: false });
  camera.add(new Points(starField, starMaterial));
  const moon = new Mesh(new SphereGeometry(0.5, 32, 24), new MeshBasicMaterial({ color: '#f6ead0', toneMapped: false }));
  camera.add(moon);

  const ambient = new HemisphereLight('#ffffff', '#8b7d63', 1);
  const sun = new DirectionalLight('#ffffff', 2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1536, 1536);
  Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -5, near: 1, far: 30 });
  sun.shadow.radius = 4;
  sun.shadow.bias = -0.0008;
  scene.add(ambient, sun);
  const tones = { day: new Color('#ffdcae'), night: new Color('#8fa9dd'), skyDay: new Color('#fff0da'), skyNight: new Color('#5a6f9e'), groundDay: new Color('#b49b72'), groundNight: new Color('#1b2536') };

  let shown = START;
  let target = START;
  const look = { x: 0, y: 0, tx: 0, ty: 0 };

  function place(t: number) {
    const day = daylight(t);
    const staff = staffLights(t);
    sun.color.lerpColors(tones.night, tones.day, day);
    sun.intensity = mix(0.85, 2.7, day);
    // The sun goes down on the left; the moon crosses behind the roof.
    const swing = (t - START) / (15.5 * 60);
    sun.position.set(mix(5.5, -5.5, day), mix(8, 5.2, day), mix(5.5, 6, day));
    ambient.color.lerpColors(tones.skyNight, tones.skyDay, day);
    ambient.groundColor.lerpColors(tones.groundNight, tones.groundDay, day);
    ambient.intensity = mix(0.85, 1.35, day);
    starMaterial.opacity = (1 - day) * 0.8;
    moon.position.set(mix(-8.6, 8.6, swing), 1.2 + Math.sin(Math.PI * swing) * 4.7, -32);
    moon.scale.setScalar(Math.max(0.001, 1 - day * 1.4));
    moon.visible = day < 0.7;

    roomLight.emissiveIntensity = staff * mix(0.85, 0.25, day);
    glow.emissiveIntensity = mix(0.6, 0.3, day);
    shade.emissiveIntensity = mix(1.6, 0.5, day);
    deskLight.intensity = mix(13, 1.2, day);
    bulb.emissiveIntensity = mix(1.7, 0, day);
    streetLight.intensity = mix(7, 0, day);
    (tooth.material as MeshStandardMaterial).emissiveIntensity = mix(0.42, 0, day);
    sign.material = isOpen(t) ? openSign : closedSign;

    const away = carAway(t);
    const homeward = t > 24 * 60;
    car.position.set(homeward ? mix(1.9, -9, away) : mix(1.9, 10, away), 0.09, 2.05);
    car.visible = away < 0.985;
    headlights.emissiveIntensity = away > 0.01 ? 1.6 : 0;

    for (const { e, bubble, curve, card } of enquiries) {
      const p = flight(e, t);
      bubble.visible = p > 0 && p < 1;
      if (bubble.visible) {
        const eased = easeOut(p);
        curve.getPoint(eased, bubble.position);
        bubble.scale.setScalar(Math.max(0.001, Math.min(1, p * 5) * mix(1.45, 0.45, Math.max(0, (eased - 0.8) / 0.2))));
        bubble.rotation.set(0, mix(0.5, 0, eased), Math.sin(p * 9) * 0.06);
      }
      const f = filed(e, t);
      card.visible = f > 0;
      card.scale.setScalar(Math.max(0.001, pop(f)));
    }
  }

  return {
    resize() {
      const { clientWidth: w, clientHeight: h } = canvas;
      if (!w || !h) return;
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      // The whole plot stays in view, however narrow the frame is.
      const distance = Math.max(16.2, 20.6 / Math.max(0.7, camera.aspect));
      camera.position.set(distance * 0.36, distance * 0.37, distance * 0.86);
      camera.lookAt(-0.18, 1.05, 0);
      camera.updateProjectionMatrix();
    },
    /** Move on by `dt` seconds. Returns false once everything has settled. */
    step(dt: number): boolean {
      const gap = target - shown;
      shown = Math.abs(gap) < 0.2 ? target : shown + gap * Math.min(1, dt * 7);
      look.x += (look.tx - look.x) * Math.min(1, dt * 4);
      look.y += (look.ty - look.y) * Math.min(1, dt * 4);
      world.rotation.set(look.y * 0.05, look.x * 0.2, 0);
      place(shown);
      renderer.render(scene, camera);
      return shown !== target || Math.abs(look.tx - look.x) + Math.abs(look.ty - look.y) > 0.003;
    },
    show(t: number, instant = false) {
      target = t;
      if (instant) shown = t;
    },
    look(x: number, y: number) {
      look.tx = x;
      look.ty = y;
    },
  };
}

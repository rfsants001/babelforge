export function drawExampleScene(scene: HTMLCanvasElement): void {
  const pixel = scene.getContext('2d');
  if (!pixel) return;
  const { width: sw, height: sh } = scene;
  let seed = 181;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const polygon = (fill: string, points: Array<[number, number]>): void => {
    pixel.fillStyle = fill;
    pixel.beginPath();
    for (const [index, point] of points.entries()) {
      if (index === 0) pixel.moveTo(...point);
      else pixel.lineTo(...point);
    }
    pixel.closePath();
    pixel.fill();
  };
  const sky = pixel.createLinearGradient(0, 0, 0, sh);
  sky.addColorStop(0, '#353247');
  sky.addColorStop(.68, '#b6795e');
  sky.addColorStop(1, '#d59f68');
  pixel.fillStyle = sky;
  pixel.fillRect(0, 0, sw, sh);
  pixel.fillStyle = '#ffdca1';
  pixel.fillRect(339, 28, 27, 26);
  pixel.fillStyle = '#fac88c86';
  for (let i = 0; i < 170; i++) {
    pixel.fillRect(Math.floor(random() * sw), Math.floor(random() * 86), Math.floor(random() * 9) + 1, 1);
  }
  polygon('#735b62', [[0,94],[36,67],[77,77],[123,34],[166,72],[191,61],[233,85],[274,61],[309,77],[363,56],[407,65],[449,39],[520,81],[520,176],[0,176]]);
  polygon('#544954', [[0,105],[40,83],[72,94],[123,39],[144,77],[169,82],[194,74],[243,106],[289,89],[350,108],[384,77],[408,97],[449,48],[460,80],[520,106],[520,176],[0,176]]);
  polygon('#ae8b80', [[96,67],[123,35],[152,68],[133,59],[124,65],[118,53]]);
  polygon('#ae8b80', [[428,63],[450,39],[476,59],[457,53],[452,60],[448,50]]);
  polygon('#322f33', [[0,111],[85,104],[157,119],[225,96],[323,112],[390,96],[520,104],[520,176],[0,176]]);
  polygon('#3c342e', [[0,134],[109,132],[207,124],[285,117],[391,123],[520,138],[520,176],[0,176]]);
  polygon('#7c5b42', [[235,176],[295,128],[329,115],[337,118],[315,137],[298,176]]);
  for (let i = 0; i < 80; i++) {
    const x = Math.floor(random() * sw);
    const y = 101 + Math.floor(random() * 49);
    const h = 2 + Math.floor(random() * 14);
    if (x > 214 && x < 413) continue;
    polygon(i % 2 ? '#27292a' : '#42413a', [[x-h/2,y],[x,y-h],[x+h/2,y]]);
  }
  for (const [x, y, w, h] of [[225,115,31,23],[253,119,28,20],[285,122,36,32],[327,120,25,23],[351,123,40,30],[394,129,28,23]]) {
    pixel.fillStyle = '#392922';
    pixel.fillRect(x, y - h, w, h);
    polygon('#272322', [[x-4,y-h+1],[x+Math.round(w*.46),y-h-11],[x+w+4,y-h+1]]);
    pixel.fillStyle = '#ffb45b';
    pixel.fillRect(x+6, y-h+5, 3, 5);
    pixel.fillRect(x+w-11, y-h+6, 4, 4);
  }
  pixel.fillStyle = '#302621';
  pixel.fillRect(310, 99, 37, 6);
  pixel.fillRect(310, 99, 6, 25);
  pixel.fillRect(341, 99, 6, 25);
}

export function createCartridgeRenderer(canvas: HTMLCanvasElement): ((time: number) => void) | undefined {
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;
  const cols = 80;
  const lines = 35;
  const cellX = canvas.width / cols;
  const cellY = canvas.height / lines;
  const depth = new Float32Array(cols * lines);
  const inks = new Uint8Array(cols * lines);
  const palette = ['#49291c','#814425','#b96230','#ee873d','#ffae59','#ffcc87','#fff0c3'];
  const chars = '.:;+*#@';
  const model: Array<[number, number, number, number]> = [];
  const logo = ['####.','#...#','####.','#...#','####.'];
  // Sample each face and keep the nearest point when it projects onto the same text cell.
  function box(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, tones: number[], front: (x: number, y: number) => number) {
    const min = [x1, y1, z1], max = [x2, y2, z2];
    for (let axis = 0; axis < 3; axis++) {
      const u = (axis + 1) % 3, v = (axis + 2) % 3;
      for (let side = 0; side < 2; side++) {
        for (let i = min[u]!; i <= max[u]! + .035; i += .043) {
          for (let j = min[v]!; j <= max[v]! + .035; j += .043) {
            const p = [0, 0, 0];
            p[axis] = side ? max[axis]! : min[axis]!;
            p[u] = i;
            p[v] = j;
            const tone = axis === 2 && side && front ? front(p[0]!, p[1]!) : tones[axis * 2 + side]!;
            model.push([p[0]!, p[1]!, p[2]!, tone]);
          }
        }
      }
    }
  }
  box(-1.78,-1.11,-.29,1.78,.84,.29,[2,2,1,4,0,3], (x, y) => {
    if (Math.abs(x) > 1.69 || y > .76 || y < -1.01) return 4;
    if (y > .59 && Math.abs(x) > 1) return 1;
    if (y < -.72) return Math.floor((x + 1.8) * 17) % 2 ? 1 : 2;
    return 2;
  });
  box(-1.55,.84,-.29,1.55,1.17,.29,[2,2,1,5,0,4], (x, y) => y > 1.07 || Math.abs(x) > 1.47 ? 5 : 3);
  box(-1.25,-.62,.286,1.25,.56,.34,[2,3,1,4,0,5], (x, y) => {
    if (Math.abs(x) > 1.19 || y > .51 || y < -.56) return 6;
    const col = Math.floor((x + .42) * 5.9);
    const row = Math.floor((.40 - y) * 5.8);
    if (logo[row]?.[col] === '#') return 1;
    if (y < -.43) return 3;
    return 5;
  });
  return (time: number): void => {
    const yaw = .32 + Math.sin(time / 1140) * .49;
    const pitch = -.21 + Math.sin(time / 1540) * .14;
    const roll = -.16;
    const cx = Math.cos(pitch), sx = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cz = Math.cos(roll), sz = Math.sin(roll);
    depth.fill(-Infinity);
    inks.fill(0);
    for (const [x,y,z,tone] of model) {
      const xx = x * cy + z * sy, zz = z * cy - x * sy;
      const yy = y * cx - zz * sx, dz = y * sx + zz * cx;
      const magnify = 6.5 / (6.5 - dz);
      const col = Math.round(cols / 2 + (xx * cz - yy * sz) * 17 * magnify);
      const row = Math.round(lines / 2 - (xx * sz + yy * cz) * 13 * magnify + Math.sin(time / 1050));
      if (col < 0 || col >= cols || row < 0 || row >= lines) continue;
      const idx = row * cols + col;
      if (dz <= depth[idx]!) continue;
      depth[idx] = dz;
      inks[idx] = tone + 1;
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = '600 10px monospace';
    for (let row = 0; row < lines; row++) {
      for (let col = 0; col < cols; col++) {
        const ink = inks[row * cols + col]!;
        if (!ink && (row % 4 !== 1 || col % 4 !== 1)) continue;
        ctx.fillStyle = ink ? palette[ink - 1]! : '#74513a85';
        ctx.fillText(ink ? chars[ink - 1]! : '·', col * cellX, (row + .83) * cellY);
      }
    }
  };
}

import React, { useCallback, useEffect, useRef } from 'react';
import type { Shape3DType } from '../types';

export interface Shape3DMeta {
  hindiName: string;
  faces: string;
  edges: string;
  vertices: string;
  summary: string;
}

export const SHAPE_3D_META: Record<Shape3DType, Shape3DMeta> = {
  cube: {
    hindiName: 'घन (Cube)',
    faces: '6',
    edges: '12',
    vertices: '8',
    summary: 'फलक (Faces): 6 · किनारे (Edges): 12 · शीर्ष (Vertices): 8',
  },
  cuboid: {
    hindiName: 'घनाभ (Cuboid)',
    faces: '6',
    edges: '12',
    vertices: '8',
    summary: 'फलक (Faces): 6 · किनारे (Edges): 12 · शीर्ष (Vertices): 8',
  },
  cylinder: {
    hindiName: 'बेलन (Cylinder)',
    faces: '3',
    edges: '2',
    vertices: '0',
    summary: 'फलक (Faces): 3 · किनारे (Edges): 2 · शीर्ष (Vertices): 0',
  },
  cone: {
    hindiName: 'शंकु (Cone)',
    faces: '2',
    edges: '1',
    vertices: '1',
    summary: 'फलक (Faces): 2 · किनारे (Edges): 1 · शीर्ष (Vertices): 1',
  },
  sphere: {
    hindiName: 'गोला (Sphere)',
    faces: '1 (वक्र पृष्ठ)',
    edges: '0',
    vertices: '0',
    summary: 'फलक (Faces): 1 (वक्र पृष्ठ) · किनारे (Edges): 0 · शीर्ष (Vertices): 0',
  },
  prism: {
    hindiName: 'त्रिभुजाकार प्रिज़्म (Prism)',
    faces: '5',
    edges: '9',
    vertices: '6',
    summary: 'फलक (Faces): 5 · किनारे (Edges): 9 · शीर्ष (Vertices): 6',
  },
  pyramid: {
    hindiName: 'वर्गाकार पिरामिड (Pyramid)',
    faces: '5',
    edges: '8',
    vertices: '5',
    summary: 'फलक (Faces): 5 · किनारे (Edges): 8 · शीर्ष (Vertices): 5',
  },
};

type Vec3 = [number, number, number];

interface Mesh3D {
  vertices: Vec3[];
  faces: number[][];
  labels: Array<{ pos: Vec3; text: string }>;
  /** Optional wireframe rings or highlight edges for curved solids */
  guideEdges?: Array<[Vec3, Vec3]>;
}

function buildBoxMesh(hx: number, hy: number, hz: number, labels: Array<{ pos: Vec3; text: string }>): Mesh3D {
  const vertices: Vec3[] = [
    [-hx, -hy, -hz],
    [hx, -hy, -hz],
    [hx, hy, -hz],
    [-hx, hy, -hz],
    [-hx, -hy, hz],
    [hx, -hy, hz],
    [hx, hy, hz],
    [-hx, hy, hz],
  ];
  const faces: number[][] = [
    [0, 1, 2, 3],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [2, 3, 7, 6],
    [1, 2, 6, 5],
    [0, 3, 7, 4],
  ];
  return { vertices, faces, labels };
}

function buildShapeMesh(shape: Shape3DType): Mesh3D {
  if (shape === 'cube') {
    return buildBoxMesh(1, 1, 1, [
      { pos: [0, 1.24, 1.05], text: 'a' },
      { pos: [1.22, 0, 1.05], text: 'a' },
      { pos: [1.18, 1.05, 0], text: 'a' },
    ]);
  }

  if (shape === 'cuboid') {
    return buildBoxMesh(1.38, 0.82, 0.92, [
      { pos: [0, 1.08, 0.98], text: 'l' },
      { pos: [1.56, 0, 0.96], text: 'h' },
      { pos: [1.5, 0.92, 0], text: 'b' },
    ]);
  }

  if (shape === 'cylinder') {
    const segs = 24;
    const r = 0.95;
    const h = 1.15;
    const vertices: Vec3[] = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      vertices.push([Math.cos(a) * r, -h, Math.sin(a) * r]);
    }
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      vertices.push([Math.cos(a) * r, h, Math.sin(a) * r]);
    }
    const faces: number[][] = [];
    const topFace: number[] = [];
    const bottomFace: number[] = [];
    for (let i = 0; i < segs; i++) {
      const next = (i + 1) % segs;
      faces.push([i, next, segs + next, segs + i]);
      topFace.push(i);
      bottomFace.push(segs + i);
    }
    faces.push(topFace, bottomFace);
    return {
      vertices,
      faces,
      guideEdges: [
        [
          [0, -h, 0],
          [r, -h, 0],
        ],
        [
          [0, -h, 0],
          [0, h, 0],
        ],
      ],
      labels: [
        { pos: [r * 0.52, -h - 0.16, 0], text: 'r' },
        { pos: [0.18, 0, 0], text: 'h' },
      ],
    };
  }

  if (shape === 'cone') {
    const segs = 24;
    const r = 1.08;
    const h = 1.25;
    const vertices: Vec3[] = [[0, -h, 0]]; // apex index 0
    const baseFace: number[] = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      vertices.push([Math.cos(a) * r, h * 0.72, Math.sin(a) * r]);
      baseFace.push(i + 1);
    }
    const faces: number[][] = [baseFace];
    for (let i = 0; i < segs; i++) {
      const curr = i + 1;
      const next = ((i + 1) % segs) + 1;
      faces.push([0, curr, next]);
    }
    return {
      vertices,
      faces,
      guideEdges: [
        [
          [0, -h, 0],
          [0, h * 0.72, 0],
        ],
        [
          [0, h * 0.72, 0],
          [r, h * 0.72, 0],
        ],
      ],
      labels: [
        { pos: [0.16, -0.15, 0], text: 'h' },
        { pos: [r * 0.55, h * 0.72 + 0.18, 0], text: 'r' },
        { pos: [r * 0.65, -0.2, 0.2], text: 'l' },
      ],
    };
  }

  if (shape === 'sphere') {
    const latSteps = 9;
    const lonSteps = 16;
    const r = 1.2;
    const vertices: Vec3[] = [];
    for (let i = 0; i <= latSteps; i++) {
      const phi = (i / latSteps) * Math.PI - Math.PI / 2;
      for (let j = 0; j < lonSteps; j++) {
        const theta = (j / lonSteps) * Math.PI * 2;
        vertices.push([
          r * Math.cos(phi) * Math.cos(theta),
          r * Math.sin(phi),
          r * Math.cos(phi) * Math.sin(theta),
        ]);
      }
    }
    const faces: number[][] = [];
    for (let i = 0; i < latSteps; i++) {
      for (let j = 0; j < lonSteps; j++) {
        const nextJ = (j + 1) % lonSteps;
        const a = i * lonSteps + j;
        const b = i * lonSteps + nextJ;
        const c = (i + 1) * lonSteps + nextJ;
        const d = (i + 1) * lonSteps + j;
        faces.push([a, b, c, d]);
      }
    }
    return {
      vertices,
      faces,
      guideEdges: [
        [
          [0, 0, 0],
          [r, 0, 0],
        ],
      ],
      labels: [{ pos: [r * 0.52, -0.16, 0], text: 'r' }],
    };
  }

  if (shape === 'prism') {
    const r = 1.05;
    const halfLen = 1.25;
    const tri: Array<[number, number]> = [
      [0, -r],
      [-r * 0.92, r * 0.72],
      [r * 0.92, r * 0.72],
    ];
    const vertices: Vec3[] = [
      [tri[0][0], tri[0][1], -halfLen],
      [tri[1][0], tri[1][1], -halfLen],
      [tri[2][0], tri[2][1], -halfLen],
      [tri[0][0], tri[0][1], halfLen],
      [tri[1][0], tri[1][1], halfLen],
      [tri[2][0], tri[2][1], halfLen],
    ];
    const faces: number[][] = [
      [0, 1, 2],
      [3, 4, 5],
      [0, 1, 4, 3],
      [1, 2, 5, 4],
      [2, 0, 3, 5],
    ];
    return {
      vertices,
      faces,
      labels: [
        { pos: [0, r * 0.96, halfLen], text: 'b' },
        { pos: [-0.2, 0, halfLen + 0.14], text: 'h' },
        { pos: [r * 1.12, r * 0.72, 0], text: 'l' },
      ],
    };
  }

  // pyramid (square base)
  const a = 1.08;
  const h = 1.28;
  const vertices: Vec3[] = [
    [0, -h, 0], // apex
    [-a, h * 0.65, -a],
    [a, h * 0.65, -a],
    [a, h * 0.65, a],
    [-a, h * 0.65, a],
  ];
  const faces: number[][] = [
    [1, 2, 3, 4],
    [0, 1, 2],
    [0, 2, 3],
    [0, 3, 4],
    [0, 4, 1],
  ];
  return {
    vertices,
    faces,
    guideEdges: [
      [
        [0, -h, 0],
        [0, h * 0.65, 0],
      ],
    ],
    labels: [
      { pos: [0.16, -0.15, 0], text: 'h' },
      { pos: [0, h * 0.65 + 0.22, a], text: 'a' },
    ],
  };
}

function rotatePoint(p: Vec3, rx: number, ry: number): Vec3 {
  const [x, y, z] = p;
  // Rotate around Y axis
  const cosY = Math.cos(ry);
  const sinY = Math.sin(ry);
  const x1 = x * cosY + z * sinY;
  const z1 = -x * sinY + z * cosY;

  // Rotate around X axis
  const cosX = Math.cos(rx);
  const sinX = Math.sin(rx);
  const y2 = y * cosX - z1 * sinX;
  const z2 = y * sinX + z1 * cosX;

  return [x1, y2, z2];
}

function projectPoint(p: Vec3, cx: number, cy: number, scale: number): { x: number; y: number; z: number } {
  const cameraDist = 4.6;
  const perspective = cameraDist / (cameraDist - p[2]);
  return {
    x: cx + p[0] * scale * perspective,
    y: cy + p[1] * scale * perspective,
    z: p[2],
  };
}

function drawMeshFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  shape: Shape3DType,
  rx: number,
  ry: number,
  isLightPaper = false
) {
  ctx.clearRect(0, 0, width, height);

  const mesh = buildShapeMesh(shape);
  const cx = width / 2;
  const cy = height / 2;
  const scale = Math.min(width, height) * 0.27;

  const rotated = mesh.vertices.map((v) => rotatePoint(v, rx, ry));
  const projected = rotated.map((v) => projectPoint(v, cx, cy, scale));

  // Painter's Algorithm: sort faces back-to-front by average Z
  const sortedFaces = mesh.faces
    .map((indices) => {
      let avgZ = 0;
      for (const idx of indices) avgZ += rotated[idx][2];
      avgZ /= indices.length;

      // Subtle directional normal shading
      let shade = 0.2;
      if (indices.length >= 3) {
        const p0 = rotated[indices[0]];
        const p1 = rotated[indices[1]];
        const p2 = rotated[indices[2]];
        const ux = p1[0] - p0[0];
        const uy = p1[1] - p0[1];
        const uz = p1[2] - p0[2];
        const vx = p2[0] - p0[0];
        const vy = p2[1] - p0[1];
        const vz = p2[2] - p0[2];
        const nx = uy * vz - uz * vy;
        const ny = uz * vx - ux * vz;
        const nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz) || 1;
        const lightDot = Math.abs((nx * 0.35 - ny * 0.55 + nz * 0.75) / len);
        shade = 0.08 + lightDot * 0.18;
      }

      return { indices, avgZ, shade };
    })
    .sort((a, b) => a.avgZ - b.avgZ);

  const isCurved = shape === 'cylinder' || shape === 'cone' || shape === 'sphere';

  for (const face of sortedFaces) {
    ctx.beginPath();
    face.indices.forEach((idx, i) => {
      const pt = projected[idx];
      if (i === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    });
    ctx.closePath();

    ctx.fillStyle = isLightPaper
      ? `rgba(37, 99, 235, ${face.shade.toFixed(3)})`
      : `rgba(56, 189, 248, ${(face.shade + 0.04).toFixed(3)})`;
    ctx.fill();

    ctx.strokeStyle = isLightPaper
      ? isCurved
        ? 'rgba(29, 78, 216, 0.45)'
        : 'rgba(29, 78, 216, 0.85)'
      : isCurved
        ? 'rgba(56, 189, 248, 0.42)'
        : 'rgba(56, 189, 248, 0.92)';
    ctx.lineWidth = isCurved ? 1.15 : 1.75;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  // Draw dashed internal height / radius guides
  if (mesh.guideEdges) {
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = isLightPaper ? '#D97706' : '#F59E0B';
    ctx.lineWidth = 1.6;
    for (const [a, b] of mesh.guideEdges) {
      const pa = projectPoint(rotatePoint(a, rx, ry), cx, cy, scale);
      const pb = projectPoint(rotatePoint(b, rx, ry), cx, cy, scale);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Draw glowing dimension labels (l, b, h, r, a)
  ctx.font = `700 ${Math.max(12, Math.round(scale * 0.16))}px "Inter", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const lbl of mesh.labels) {
    const pt = projectPoint(rotatePoint(lbl.pos, rx, ry), cx, cy, scale);
    ctx.fillStyle = isLightPaper ? '#0F172A' : '#FDE047';
    ctx.fillText(lbl.text, pt.x, pt.y);
  }
}

/**
 * Generates a static high-DPI PNG data URL of a 3D shape (used for PDF Export snapshots).
 */
export function renderShape3DDataUrl(shape: Shape3DType, width = 460, height = 260): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(0, 0, width, height);
  drawMeshFrame(ctx, width, height, shape, -0.42, 0.62, true);
  return canvas.toDataURL('image/png');
}

interface Shape3DCanvasProps {
  shape: Shape3DType;
  isPlaying?: boolean;
  /** Renders a single static isometric frame (0 rAF loops) for inline scrolling notes */
  staticPreview?: boolean;
  className?: string;
}

export const Shape3DCanvas: React.FC<Shape3DCanvasProps> = ({
  shape,
  isPlaying = true,
  staticPreview = false,
  className = '',
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rotationRef = useRef<{ rx: number; ry: number }>({ rx: -0.42, ry: 0.62 });
  const dragRef = useRef<{ active: boolean; lastX: number; lastY: number }>({
    active: false,
    lastX: 0,
    lastY: 0,
  });

  const renderNow = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);
    drawMeshFrame(
      ctx,
      rect.width,
      rect.height,
      shape,
      rotationRef.current.rx,
      rotationRef.current.ry,
      false
    );
    ctx.restore();
  }, [shape]);

  // Reset nice isometric angle when shape changes
  useEffect(() => {
    rotationRef.current = { rx: -0.42, ry: 0.62 };
    renderNow();
  }, [shape, renderNow]);

  // Battery-safe animation loop: runs ONLY when !staticPreview && isPlaying
  useEffect(() => {
    renderNow();
    if (staticPreview || !isPlaying) return;

    let rafId = 0;
    let lastTime = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      if (!dragRef.current.active) {
        rotationRef.current.ry += dt * 0.72;
        rotationRef.current.rx += Math.sin(now * 0.0008) * dt * 0.08;
      }
      renderNow();
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, staticPreview, renderNow]);

  // Re-render crisply on container resize
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => renderNow());
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [renderNow]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (staticPreview) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { active: true, lastX: e.clientX, lastY: e.clientY };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (staticPreview || !dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.lastX;
    const dy = e.clientY - dragRef.current.lastY;
    dragRef.current.lastX = e.clientX;
    dragRef.current.lastY = e.clientY;

    rotationRef.current.ry += dx * 0.012;
    rotationRef.current.rx += dy * 0.012;
    renderNow();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (staticPreview) return;
    if (dragRef.current.active) {
      dragRef.current.active = false;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  return (
    <canvas
      ref={canvasRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      style={{ touchAction: staticPreview ? 'auto' : 'none' }}
      className={`w-full h-full block ${staticPreview ? 'pointer-events-none' : 'cursor-grab active:cursor-grabbing'} ${className}`.trim()}
    />
  );
};

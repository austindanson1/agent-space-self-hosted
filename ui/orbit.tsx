import { useEffect, useRef } from 'react';

// A stationary ribbon of points, rendered once per size. Two stars mark the
// ends of an exchange. Pointer motion is local, and never drives an idle loop.
type Style = 'hero' | 'rail' | 'request' | 'seal';
type Ctx = CanvasRenderingContext2D;

function randomSource(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
function bloom(ctx: Ctx, x: number, y: number, radius: number, color: string, alpha: number) {
  if (radius < 0.1) return;
  const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
  g.addColorStop(0, color);
  g.addColorStop(1, 'rgba(12,73,161,0)');
  ctx.globalAlpha = alpha;
  ctx.fillStyle = g;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}
function glint(ctx: Ctx, x: number, y: number, r: number, opacity: number) {
  if (r <= 0.2) return;
  ctx.save();
  ctx.translate(x, y);
  bloom(ctx, 0, 0, r * 4, '#429aff', 0.26 * opacity);
  bloom(ctx, 0, 0, r * 1.4, '#ace4ff', 0.75 * opacity);
  ctx.globalAlpha = opacity;
  ctx.fillStyle = '#f7feff';
  for (let i = 0; i < 2; i++) {
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.bezierCurveTo(r * 0.068, -r * 0.11, r * 0.11, -r * 0.068, r * 0.83, 0);
    ctx.bezierCurveTo(r * 0.11, r * 0.068, r * 0.068, r * 0.11, 0, r);
    ctx.bezierCurveTo(-r * 0.068, r * 0.11, -r * 0.11, r * 0.068, -r * 0.83, 0);
    ctx.bezierCurveTo(-r * 0.11, -r * 0.068, -r * 0.068, -r * 0.11, 0, -r);
    ctx.fill();
    ctx.rotate(Math.PI / 4);
    ctx.scale(0.38, 0.42);
    ctx.globalAlpha *= 0.46;
  }
  ctx.restore();
}

function render(ctx: Ctx, w: number, h: number, style: Style) {
  const rand = randomSource(554);
  const normal = () => rand() + rand() + rand() + rand() - 2;
  const hero = style === 'hero',
    rail = style === 'rail',
    seal = style === 'seal';
  const size = Math.min(w, h * 2.05);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const x0 = w * (hero ? 0.5 : rail ? 0.52 : seal ? 0.5 : 0.67);
  const y0 = h * (hero ? 0.48 : rail ? 0.5 : seal ? 0.5 : 0.38);
  const wide = hero ? Math.min(w * 0.32, h * 0.83) : rail ? w * 0.67 : seal ? w * 0.36 : w * 0.52;
  const tall = hero
    ? Math.min(h * 0.206, wide * 0.35)
    : rail
      ? wide * 0.22
      : seal
        ? wide * 0.4
        : wide * 0.17;
  const radius = hero ? size * 0.036 : seal ? size * 0.092 : rail ? size * 0.03 : size * 0.022;
  // A twisted band, tilted slightly toward the viewer.
  function position(t: number, v: number, layer = 0) {
    const a = Math.sin(t),
      b = Math.cos(t);
    const x = wide * (a + 0.092 * v * b);
    const y =
      tall * (Math.sin(2 * t) * (1 + 0.15 * v) + 0.37 * v * b + 0.11 * layer * Math.cos(3 * t)) -
      x * (rail ? 0.27 : seal ? 0.34 : 0.19);
    return [x0 + x, y0 + y];
  }
  if (hero || seal) {
    bloom(ctx, x0 - wide * 0.39, y0, wide * 0.78, '#356dc3', 0.11);
    bloom(ctx, x0 + wide * 0.48, y0 - tall * 0.6, wide * 0.72, '#177ab6', 0.11);
  }
  const nstars = Math.min(1750, Math.ceil((w * h) / (hero ? 340 : 246)));
  for (let i = 0; i < nstars; i++) {
    const x = rand() * w,
      y = rand() * h;
    const r = 0.38 + Math.pow(rand(), 6) * (hero ? 1.32 : 0.9);
    ctx.fillStyle = rand() > 0.55 ? '#bbdcff' : '#719dce';
    ctx.globalAlpha = (0.12 + rand() * 0.76) * Math.min(1, r * 1.15);
    ctx.fillRect(x, y, r, r);
    if (i % 103 === 0 && !seal) glint(ctx, x, y, rand() * (hero ? 4.6 : 2.5) + 1, 0.36 + rand() * 0.55);
  }
  const layers = hero ? 58 : seal ? 15 : 24;
  const detail = hero ? 290 : 120;
  for (let j = 0; j < layers; j++) {
    const s = j / (layers - 1),
      v = 2 * s - 1;
    ctx.strokeStyle = j % 5 ? '#558ffb' : '#9ae5ff';
    ctx.globalAlpha = seal || j === Math.floor(layers * 0.5) ? 0.38 : 0.05;
    ctx.lineWidth = seal ? 1.1 : 0.35 + rand() * 0.5;
    ctx.beginPath();
    for (let i = 0; i <= detail; i++) {
      const t = (i / detail) * Math.PI * 2;
      const [x, y] = position(t, v + 0.45 * Math.sin(4 * t + s * 3), s - 0.25);
      if (!i) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const count = hero ? Math.round(wide * 59) : seal ? 720 : rail ? 3200 : 2300;
  // Bright edges, dark interior. Keep the distribution uneven like ice dust.
  for (let i = 0; i < count; i++) {
    const t = rand() * Math.PI * 2,
      side = rand() < 0.5 ? -1 : 1;
    const v = side * (0.84 + normal() * 0.15) + Math.sin(4 * t + 1.4 + 1.4 * side) * 0.47;
    const [x, y] = position(t, v);
    const drift = Math.pow(rand(), 4);
    const spread = (0.019 + 0.58 * drift) * tall;
    const xx = x + spread * normal(),
      yy = y + spread * normal();
    const f = rand();
    ctx.globalAlpha = (0.06 + 0.69 * Math.pow(f, 2)) * (1 - drift * 0.52);
    ctx.fillStyle = f > 0.86 ? '#bbeaff' : f > 0.38 ? '#489fff' : '#7e9dff';
    const r = 0.32 + rand() ** 6 * (hero ? 1.38 : 0.9);
    ctx.fillRect(xx, yy, r, r);
    if (i % 319 === 8) glint(ctx, xx, yy, hero ? 3.3 + rand() * 4 : 1.7 + rand() * 2, 0.56 + rand() * 0.4);
  }
  for (const [t, s] of [
    [4.0, 1],
    [0.87, 0.76],
  ]) {
    const [x, y] = position(t, 0);
    glint(ctx, x, y, radius * s, 1);
  }
  ctx.restore();
}

export function Orbit({ kind = 'hero' }: { kind?: Style }) {
  const el = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = el.current!;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let frame = 0,
      drawn = '';
    function draw() {
      const w = canvas.clientWidth,
        h = canvas.clientHeight;
      if (!w || !h) return;
      const scale = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(3000000 / (w * h)));
      const size = w + 'x' + h + '@' + scale;
      if (drawn === size) return;
      drawn = size;
      surface.get(canvas)?.();
      canvas.width = Math.ceil(w * scale);
      canvas.height = Math.ceil(h * scale);
      ctx!.setTransform(scale, 0, 0, scale, 0, 0);
      render(ctx!, w, h, kind);
    }
    draw();
    const obs = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(draw);
    });
    obs.observe(canvas);
    // A parent dialog opens after its children mount. Draw once in the
    // same tick even if the window is hidden and frames are suspended.
    if (!drawn)
      queueMicrotask(() => {
        if (canvas.isConnected) draw();
      });
    return () => {
      obs.disconnect();
      cancelAnimationFrame(frame);
      surface.get(canvas)?.();
    };
  }, [kind]);
  return <canvas className={'orbit ' + kind} ref={el} aria-hidden="true" />;
}

// Copy only the part of the generated star field that the wave can reach.
// Concentric samples slide out under pressure, then settle back at rest.
const surface = new WeakMap<HTMLCanvasElement, () => void>();
function refraction(root: Element | null, x: number, y: number, radius: number) {
  const art = root?.querySelector<HTMLCanvasElement>('canvas.orbit');
  const field = art?.getContext('2d');
  if (!art || !field) return;
  const box = art.getBoundingClientRect(),
    u = x - box.x,
    v = y - box.y;
  if (
    !box.width ||
    !box.height ||
    u < -radius ||
    v < -radius ||
    u > box.width + radius ||
    v > box.height + radius
  )
    return;
  surface.get(art)?.();
  const scale = art.width / box.width;
  const size = Math.ceil(radius * scale) + 3;
  const ox = Math.round(u * scale) - size,
    oy = Math.round(v * scale) - size;
  const sample = document.createElement('canvas');
  sample.width = sample.height = 2 * size;
  const pixels = sample.getContext('2d');
  if (!pixels) return;
  pixels.drawImage(art, -ox, -oy);
  let active = true;
  function reset() {
    if (!active) return;
    field!.save();
    field!.setTransform(1, 0, 0, 1, ox, oy);
    field!.clearRect(0, 0, 2 * size, 2 * size);
    field!.drawImage(sample, 0, 0);
    field!.restore();
  }
  function stop() {
    if (!active) return;
    reset();
    active = false;
    surface.delete(art!);
    sample.width = sample.height = 0;
  }
  surface.set(art, stop);
  const draw = (t: number, r: number) => {
    if (!active) return;
    reset();
    const amplitude = Math.min(6, radius * 0.052) * scale * Math.pow(1 - t, 1.7);
    const spread = 13 * scale,
      front = r * scale;
    if (amplitude < 0.06) return;
    field.save();
    field.setTransform(1, 0, 0, 1, ox + size, oy + size);
    for (let i = -8; i < 8; i++) {
      const distance = front + i * spread * 0.3;
      if (distance < 1 || distance > size - 2) continue;
      const delta = i * 0.3;
      const offset = amplitude * delta * Math.exp(-delta * delta * 0.67);
      const z = 1 + offset / Math.max(distance, spread);
      field.save();
      field.beginPath();
      field.arc(0, 0, Math.min(distance + spread * 0.3, size), 0, Math.PI * 2);
      field.arc(0, 0, distance, 0, Math.PI * 2, true);
      field.clip('evenodd');
      field.clearRect(-size, -size, 2 * size, 2 * size);
      field.drawImage(sample, -size * z, -size * z, 2 * size * z, 2 * size * z);
      field.restore();
    }
    field.restore();
  };
  return { draw, stop };
}

// The crest travels out from the contact point. It catches a handful of
// highlights, followed by a fainter trough. Nothing runs at rest.
export function useRipples() {
  useEffect(() => {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const live = new Set<() => void>();
    function clear() {
      for (const stop of live) stop();
    }
    function ripple(event: PointerEvent | KeyboardEvent) {
      const target = event.target;
      if (!(target instanceof Element) || reduced.matches || document.hidden) return;
      const hit = target.closest<HTMLElement>('button:not(:disabled),summary,label.check');
      const art = target.closest('.entry,.welcome,.placeholder,.request-sky,.trust-art');
      if (!hit && !art) return;
      if (target.closest('input:not([type="checkbox"]),textarea,select,.scrim')) return;
      const key = event instanceof KeyboardEvent;
      if (key && (!hit || event.repeat || !(event.key === 'Enter' || event.key === ' '))) return;
      if (!key && (!event.isPrimary || event.button !== 0)) return;
      const rect = (hit ?? target).getBoundingClientRect();
      const x = key ? rect.x + rect.width / 2 : event.clientX;
      const y = key ? rect.y + rect.height / 2 : event.clientY;
      const size = hit ? Math.min(120, Math.max(54, rect.width * 0.7)) : 170;
      if (live.size >= 3) live.values().next().value?.();
      const layer = document.createElement('canvas');
      layer.setAttribute('aria-hidden', 'true');
      layer.className = 'water';
      const px = Math.min(2, window.devicePixelRatio || 1);
      layer.width = layer.height = Math.ceil(size * 2 * px);
      layer.style.width = layer.style.height = size * 2 + 'px';
      const dialog = target.closest('dialog');
      const parent = dialog ?? document.body;
      layer.style.left = x - size + 'px';
      layer.style.top = y - size + 'px';
      const ctx = layer.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(px, 0, 0, px, px * size, px * size);
      parent.appendChild(layer);
      const water = refraction(
        target.closest('.entry,.placeholder,.request-card,aside,.sheet'),
        x,
        y,
        size,
      );
      // Move only the pressed surface, preserving the pointer target and its layout.
      const animation = hit?.animate(
        [
          { scale: '1' },
          { scale: rect.width > 175 ? '.989' : '.963', offset: 0.19 },
          { scale: '1.009', offset: 0.65 },
          { scale: '1' },
        ],
        { duration: 310, easing: 'ease-out' },
      );
      const start = performance.now();
      let frame = 0;
      function finish() {
        cancelAnimationFrame(frame);
        animation?.cancel();
        water?.stop();
        layer.remove();
        live.delete(finish);
      }
      live.add(finish);
      function next(now: number) {
        const t = Math.max(0, (now - start) / (hit ? 540 : 810));
        if (t >= 1 || !layer.isConnected || reduced.matches) {
          finish();
          return;
        }
        const distance = size * (1 - Math.pow(1 - t, 2.2)) * 0.89;
        const q = ctx!;
        q.clearRect(-size, -size, size * 2, size * 2);
        const radius = Math.max(1, distance + 9);
        water?.draw(t, distance * 0.91);
        const g = q.createRadialGradient(0, 0, 0, 0, 0, radius);
        g.addColorStop(0, 'rgba(84,166,255,.09)');
        g.addColorStop(0.55, 'rgba(1,14,33,.14)');
        g.addColorStop(0.72, 'rgba(0,5,20,.29)');
        g.addColorStop(0.84, 'rgba(104,188,255,.12)');
        g.addColorStop(0.895, 'rgba(188,231,255,.5)');
        g.addColorStop(0.92, 'rgba(100,185,255,.21)');
        g.addColorStop(1, 'rgba(0,63,151,0)');
        q.fillStyle = g;
        q.globalAlpha =
          Math.pow(1 - t, 1.72) * (hit?.classList.contains('primary') ? 0.82 : hit ? 0.6 : 0.88);
        q.fillRect(-radius, -radius, 2 * radius, 2 * radius);
        for (let i = 0; i < 10; i++) {
          const a = i * 2.4;
          const r = distance * (0.72 + 0.18 * Math.sin(i * 4.3));
          const energy = Math.max(0, Math.sin((t * 1.23 - 0.026 * i) * Math.PI)) * (1 - t);
          glint(q, r * Math.cos(a), r * Math.sin(a), energy * (i % 3 ? 2.6 : 6.4), energy);
        }
        frame = requestAnimationFrame(next);
      }
      frame = requestAnimationFrame(next);
    }
    document.addEventListener('pointerdown', ripple, true);
    document.addEventListener('keydown', ripple, true);
    document.addEventListener('visibilitychange', clear);
    return () => {
      clear();
      document.removeEventListener('pointerdown', ripple, true);
      document.removeEventListener('keydown', ripple, true);
      document.removeEventListener('visibilitychange', clear);
    };
  }, []);
}

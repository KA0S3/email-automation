const density = 1680;
const goldenAngle = Math.PI * (3 - Math.sqrt(5));
const points = Array.from({ length: density }, (_, index) => {
  const y = 1 - 2 * (index + .5) / density;
  const spread = Math.sqrt(1 - y * y);
  const azimuth = index * goldenAngle;
  return [Math.cos(azimuth) * spread, y, Math.sin(azimuth) * spread];
});
const colors = ['#3d6b9b', '#64a8da', '#75d4fa', '#a3efff', '#d1fff8'];
const speed = { disconnected: .17, paused: .18, ready: .24, running: .48, sending: 1.52, holding: .16 };

export function animateInstrument(canvas) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let width = 0;
  let height = 0;
  let angle = .74;
  let previous = 0;
  const measure = () => {
    const rect = canvas.getBoundingClientRect();
    const scale = Math.min(devicePixelRatio || 1, 2);
    width = rect.width;
    height = rect.height;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    draw(performance.now());
  };

  function draw(time) {
    if (!width || !height) return;
    const state = document.body.dataset.queue;
    const hot = state === 'sending';
    const x = width * .5;
    const y = height * .47;
    const radius = Math.min(width * .42, height * .42);
    const tiltSin = -.36;
    const tiltCos = Math.sqrt(1 - tiltSin * tiltSin);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const ripple = reduced.matches ? 0 : Math.sin(time / (hot ? 230 : 970));
    context.clearRect(0, 0, width, height);

    const halo = context.createRadialGradient(x, y, radius * .15, x, y, radius * 1.4);
    halo.addColorStop(0, hot ? '#147d8960' : '#27538555');
    halo.addColorStop(.68, '#183b6b31');
    halo.addColorStop(1, '#11264100');
    context.fillStyle = halo;
    context.fillRect(0, 0, width, height);

    const ring = context.createLinearGradient(x - radius, y, x + radius, y);
    ring.addColorStop(0, '#8dcaff00');
    ring.addColorStop(.37, '#75bce85c');
    ring.addColorStop(.61, '#a7e8ff7a');
    ring.addColorStop(1, '#92caff00');
    context.lineWidth = .8;
    context.strokeStyle = ring;
    for (const spread of [1.07, 1.19, 1.29]) {
      context.beginPath();
      context.ellipse(x, y + radius * .13, radius * spread, radius * .22 * spread, -.24, 0, Math.PI * 2);
      context.stroke();
    }

    for (let index = 0; index < points.length; index++) {
      const [px, py, pz] = points[index];
      const dx = px * c - pz * s;
      const dz = px * s + pz * c;
      const dy = py * tiltCos - dz * tiltSin;
      const depth = py * tiltSin + dz * tiltCos;
      const near = (depth + 1) / 2;
      const projection = radius * (1 + depth * .1);
      const band = .92 + .08 * Math.sin(py * 24 + px * 4 + angle * 4 + ripple);
      const light = Math.min(4, Math.floor(near * 4.9));
      const size = .45 + near * .93;
      context.globalAlpha = (.23 + near * .71) * band;
      context.fillStyle = colors[light];
      context.beginPath();
      context.arc(x + dx * projection, y + dy * projection, size, 0, Math.PI * 2);
      context.fill();
    }
    context.globalAlpha = 1;
  }

  function frame(time) {
    if (!canvas.isConnected) return;
    if (!document.hidden && time - previous >= 32) {
      const elapsed = previous ? Math.min(time - previous, 80) / 1000 : 0;
      angle += elapsed * (speed[document.body.dataset.queue] ?? speed.disconnected);
      previous = time;
      draw(time);
    }
    if (!reduced.matches) requestAnimationFrame(frame);
  }

  new ResizeObserver(measure).observe(canvas);
  reduced.addEventListener('change', () => {
    if (reduced.matches) draw(0);
    else requestAnimationFrame(frame);
  });
  measure();
  if (!reduced.matches) requestAnimationFrame(frame);
}

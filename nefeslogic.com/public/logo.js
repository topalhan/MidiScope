(function () {
  const MODELS = {
    nefeslogic: {
      isFlared: false,
      numBars: 128,
      tokens: [
        { ch: 'N', w: 1.00, role: 'cyan', scale: 0.84 },
        { ch: 'E', w: 0.96, role: 'cyan', scale: 0.84 },
        { ch: 'F', w: 0.94, role: 'cyan', scale: 0.84 },
        { ch: 'E', w: 0.96, role: 'cyan', scale: 0.84 },
        { ch: 'S', w: 0.98, role: 'cyan', scale: 0.84 },
        { ch: ' ', w: 0.60, role: 'gap',  scale: 0.84 },
        { ch: 'L', w: 0.94, role: 'amber', scale: 0.84 },
        { ch: 'O', w: 1.04, role: 'amber', scale: 0.84 },
        { ch: 'G', w: 1.04, role: 'amber', scale: 0.84 },
        { ch: 'I', w: 0.62, role: 'amber', scale: 0.84 },
        { ch: 'C', w: 1.00, role: 'amber', scale: 0.84 }
      ]
    },
    nefesynth: {
      isFlared: true,
      numBars: 136,
      tokens: [
        { ch: 'n', w: 0.94, role: 'cyan', scale: 0.64 },
        { ch: 'e', w: 0.94, role: 'cyan', scale: 0.64 },
        { ch: 'f', w: 0.82, role: 'cyan', scale: 0.76 },
        { ch: 'e', w: 0.94, role: 'cyan', scale: 0.64 },
        { ch: 'S', w: 1.05, role: 'pivot', bellIdx: 0, bellCount: 5, baseScale: 0.78 },
        { ch: 'Y', w: 1.06, role: 'amber', bellIdx: 1, bellCount: 5, baseScale: 0.78 },
        { ch: 'N', w: 1.07, role: 'amber', bellIdx: 2, bellCount: 5, baseScale: 0.78 },
        { ch: 'T', w: 1.08, role: 'amber', bellIdx: 3, bellCount: 5, baseScale: 0.78 },
        { ch: 'H', w: 1.10, role: 'amber', bellIdx: 4, bellCount: 5, baseScale: 0.78 }
      ]
    }
  };

  function evalCubicBezier(p0, p1, p2, p3, t) {
    const u = 1 - t, tt = t * t, uu = u * u, uuu = uu * u, ttt = tt * t;
    return {
      x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
      y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y
    };
  }

  function distToSegmentSq(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-6) return (px - x1) ** 2 + (py - y1) ** 2;
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return (px - (x1 + t * dx)) ** 2 + (py - (y1 + t * dy)) ** 2;
  }

  function appendBezierArc(addSeg, p0, p1, p2, p3, steps) {
    let prev = evalCubicBezier(p0, p1, p2, p3, 0);
    for (let i = 1; i <= steps; i++) {
      const cur = evalCubicBezier(p0, p1, p2, p3, i / steps);
      addSeg(prev.x, prev.y, cur.x, cur.y);
      prev = cur;
    }
  }

  function tokenScale(tok, nx, isFlared) {
    if (!isFlared || tok.bellCount === undefined) return tok.scale || 0.72;
    const base = tok.baseScale || 0.72;
    const t = (tok.bellIdx + nx) / tok.bellCount;
    return base + (1.28 - base) * Math.pow(Math.max(0, t), 1.55);
  }

  function appendTokenSegments(tok, lx, lw, cy, halfH, drive, ph, isFlared, out) {
    if (tok.ch === ' ') return;
    const wob = 0.045 * drive * Math.sin(ph);
    const addSeg = (nx1, ny1, nx2, ny2) => {
      const s1 = halfH * tokenScale(tok, nx1, isFlared);
      const s2 = halfH * tokenScale(tok, nx2, isFlared);
      const x1 = lx + nx1 * lw, y1 = cy + ny1 * s1;
      const x2 = lx + nx2 * lw, y2 = cy + ny2 * s2;
      out.push({
        x1, y1, x2, y2,
        minX: Math.min(x1, x2),
        maxX: Math.max(x1, x2),
        role: tok.role
      });
    };

    switch (tok.ch) {
      case 'n':
        addSeg(0.14, -0.78, 0.14, 0.96);
        appendBezierArc(addSeg, {x:0.14,y:-0.42},{x:0.22,y:-0.92},{x:0.86,y:-0.92},{x:0.86,y:-0.25}, 7);
        addSeg(0.86, -0.25, 0.86, 0.96);
        break;
      case 'e':
        addSeg(0.10, -0.04, 0.90, -0.04);
        appendBezierArc(addSeg, {x:0.90,y:-0.04},{x:0.92,y:-0.98},{x:0.10,y:-0.98},{x:0.10,y:0.00}, 8);
        appendBezierArc(addSeg, {x:0.10,y:0.00},{x:0.10,y:0.98},{x:0.88,y:0.98},{x:0.88,y:0.52}, 8);
        break;
      case 'f':
        appendBezierArc(addSeg, {x:0.88,y:-0.82},{x:0.86,y:-1.04},{x:0.34,y:-1.04},{x:0.34,y:-0.42}, 6);
        addSeg(0.34, -0.42, 0.34, 0.96);
        addSeg(0.10, -0.18, 0.82, -0.18);
        break;
      case 's':
      case 'S': {
        const sWob = 0.02 * drive * Math.sin(ph);
        const top = [{x:0.88+sWob,y:-0.58},{x:0.88+sWob,y:-1.08},{x:0.06+sWob,y:-1.08},{x:0.08,y:-0.46}];
        const mid = [{x:0.08,y:-0.46},{x:0.10,y:-0.04},{x:0.92,y:0.02},{x:0.92,y:0.48}];
        const bot = [{x:0.92,y:0.48},{x:0.92-sWob,y:1.08},{x:0.08-sWob,y:1.08},{x:0.08-sWob,y:0.56}];
        appendBezierArc(addSeg, top[0], top[1], top[2], top[3], 9);
        appendBezierArc(addSeg, mid[0], mid[1], mid[2], mid[3], 9);
        appendBezierArc(addSeg, bot[0], bot[1], bot[2], bot[3], 9);
        break;
      }
      case 'N':
        addSeg(0.10, 0.96, 0.10, -0.96);
        addSeg(0.10, -0.96, 0.90, 0.96);
        addSeg(0.90, 0.96, 0.90, -0.96);
        break;
      case 'E':
        addSeg(0.14, -0.94, 0.14, 0.94);
        addSeg(0.14, -0.94, 0.90, -0.94);
        addSeg(0.14, 0.00, 0.78, 0.00);
        addSeg(0.14, 0.94, 0.92, 0.94);
        break;
      case 'F':
        addSeg(0.16, -0.94, 0.16, 0.96);
        addSeg(0.16, -0.94, 0.92, -0.94);
        addSeg(0.16, 0.02, 0.80, 0.02);
        break;
      case 'L':
        addSeg(0.16, -0.96, 0.16, 0.94);
        addSeg(0.16,  0.94, 0.92, 0.94);
        break;
      case 'O':
        appendBezierArc(addSeg, {x:0.50,y:-1.02},{x:0.96,y:-1.02},{x:0.96,y:0.00},{x:0.96,y:0.00}, 8);
        appendBezierArc(addSeg, {x:0.96,y:0.00},{x:0.96,y:1.02},{x:0.50,y:1.02},{x:0.50,y:1.02}, 8);
        appendBezierArc(addSeg, {x:0.50,y:1.02},{x:0.04,y:1.02},{x:0.04,y:0.00},{x:0.04,y:0.00}, 8);
        appendBezierArc(addSeg, {x:0.04,y:0.00},{x:0.04,y:-1.02},{x:0.50,y:-1.02},{x:0.50,y:-1.02}, 8);
        break;
      case 'G':
        appendBezierArc(addSeg, {x:0.90,y:-0.52},{x:0.88,y:-1.06},{x:0.08,y:-1.06},{x:0.08,y:0.00}, 10);
        appendBezierArc(addSeg, {x:0.08,y:0.00},{x:0.08,y:1.06},{x:0.90,y:1.06},{x:0.90,y:0.14}, 10);
        addSeg(0.90, 0.14, 0.90, 0.94);
        addSeg(0.52, 0.10 + wob, 0.90, 0.10 - wob);
        break;
      case 'I':
        addSeg(0.50, -0.96, 0.50, 0.96);
        addSeg(0.18, -0.94, 0.82, -0.94);
        addSeg(0.18,  0.94, 0.82,  0.94);
        break;
      case 'C':
        appendBezierArc(addSeg, {x:0.92,y:-0.54},{x:0.90,y:-1.06},{x:0.08,y:-1.06},{x:0.08,y:0.00}, 10);
        appendBezierArc(addSeg, {x:0.08,y:0.00},{x:0.08,y:1.06},{x:0.90,y:1.06},{x:0.92,y:0.54}, 10);
        break;
      case 'Y':
        addSeg(0.08, -0.96, 0.50, 0.04);
        addSeg(0.92, -0.96, 0.50, 0.04);
        addSeg(0.50, 0.04, 0.50, 0.96);
        break;
      case 'T':
        addSeg(0.06, -0.94, 0.94, -0.94);
        addSeg(0.50, -0.94, 0.50, 0.96);
        break;
      case 'H':
        addSeg(0.12, -0.96, 0.12, 0.96);
        addSeg(0.88, -0.96, 0.88, 0.96);
        addSeg(0.12, wob, 0.88, -wob);
        break;
    }
  }

  function drawStandingWaveLogo(canvas, model, ph, drive) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = canvas.clientWidth || parseInt(canvas.getAttribute('width'), 10) || 208;
    const cssH = canvas.clientHeight || parseInt(canvas.getAttribute('height'), 10) || 42;
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const padX = cssW * 0.025;
    const availW = cssW - padX * 2;
    const cy = cssH * 0.52;
    const halfH = cssH * 0.36;

    const totalWeight = model.tokens.reduce((acc, t) => acc + t.w, 0);
    const unitW = availW / totalWeight;

    const segments = [];
    let cursorX = padX;
    let pivotStartNorm = 0.44, pivotEndNorm = 0.55;

    model.tokens.forEach((tok, idx) => {
      const slotW = unitW * tok.w;
      const lw = slotW * 0.78;
      const lx = cursorX + (slotW - lw) * 0.5;
      if (tok.role === 'pivot') {
        pivotStartNorm = (cursorX - padX) / availW;
        pivotEndNorm = (cursorX + slotW - padX) / availW;
      }
      appendTokenSegments(tok, lx, lw, cy, halfH, drive * 0.4, ph + idx * 0.3, model.isFlared, segments);
      cursorX += slotW;
    });

    const numBars = model.numBars;
    const barStep = availW / numBars;
    const strokeRad = Math.max(1.2, halfH * 0.165);
    const strokeRadSq = strokeRad * strokeRad;

    const yTopBound = cy - halfH * (model.isFlared ? 1.44 : 1.25);
    const yBotBound = cy + halfH * (model.isFlared ? 1.44 : 1.25);
    const ySamples = 50;
    const dyStep = (yBotBound - yTopBound) / ySamples;

    for (let b = 0; b <= numBars; b++) {
      const bx = padX + b * barStep;
      const normX = b / numBars;
      const activeSegs = segments.filter(s => bx >= s.minX - strokeRad && bx <= s.maxX + strokeRad);

      const carrierOsc = Math.sin(b * 0.52 - ph * 1.6) * halfH * (0.06 + 0.09 * drive);
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.14)';
      ctx.lineWidth = Math.max(0.75, barStep * 0.34);
      ctx.beginPath();
      ctx.moveTo(bx, cy - Math.abs(carrierOsc) - 0.6);
      ctx.lineTo(bx, cy + Math.abs(carrierOsc) + 0.6);
      ctx.stroke();

      if (!activeSegs.length) continue;

      let inInterval = false, intStart = 0, intervalRole = 'cyan';
      const intervals = [];
      for (let ys = 0; ys <= ySamples; ys++) {
        const py = yTopBound + ys * dyStep;
        let hitSeg = null;
        for (const seg of activeSegs) {
          if (distToSegmentSq(bx, py, seg.x1, seg.y1, seg.x2, seg.y2) <= strokeRadSq) {
            hitSeg = seg;
            break;
          }
        }
        if (hitSeg && !inInterval) {
          inInterval = true;
          intStart = py;
          intervalRole = hitSeg.role;
        } else if (!hitSeg && inInterval) {
          inInterval = false;
          if (intervals.length < 6) intervals.push([intStart, py - dyStep * 0.5, intervalRole]);
        }
      }
      if (inInterval && intervals.length < 6) intervals.push([intStart, yBotBound, intervalRole]);

      const barW = Math.max(1.05, barStep * 0.64);
      for (let iv = 0; iv < intervals.length; iv++) {
        const role = intervals[iv][2];
        let barCol = '#22d3ee';
        if (role === 'amber') {
          barCol = '#f59e0b';
        } else if (role === 'pivot') {
          const tPivot = Math.max(0, Math.min(1, (normX - pivotStartNorm) / Math.max(0.02, pivotEndNorm - pivotStartNorm)));
          const r = Math.round(34 + (245 - 34) * tPivot);
          const g = Math.round(211 + (158 - 211) * tPivot);
          const bl = Math.round(238 + (11 - 238) * tPivot);
          barCol = `rgb(${r}, ${g}, ${bl})`;
        }

        const tipRipple = Math.sin(b * 0.85 + iv * 1.7 - ph * 1.8) * strokeRad * 0.38 * drive;
        ctx.strokeStyle = barCol;
        ctx.lineWidth = barW;
        ctx.beginPath();
        ctx.moveTo(bx, intervals[iv][0] - tipRipple);
        ctx.lineTo(bx, intervals[iv][1] + tipRipple);
        ctx.stroke();
      }
    }
  }

  const targets = [];
  document.querySelectorAll('.brand-wave-logo').forEach(cv => targets.push({ cv, model: MODELS.nefeslogic }));
  document.querySelectorAll('.product-wave-logo').forEach(cv => targets.push({ cv, model: MODELS.nefesynth }));
  if (!targets.length) return;

  const prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let phase = 0.85;

  function render() {
    targets.forEach(t => drawStandingWaveLogo(t.cv, t.model, phase, 0.58));
  }

  render();
  if (!prefersReducedMotion) {
    function loop() {
      phase += 0.045;
      render();
      requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
  }
})();

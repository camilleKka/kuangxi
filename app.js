(() => {
  const RATIOS = {
    "16:9": { w: 1280, h: 720, chars: 18 },
    "9:16": { w: 720, h: 1280, chars: 12 },
    "1:1": { w: 1080, h: 1080, chars: 14 },
  };

  const STYLES = {
    cinema: { zoom: 0.16, fade: 0.72, grain: 0.09, vignette: 0.62, grade: [150, 96, 48, 0.22], letterbox: 0.075 },
    clear: { zoom: 0.08, fade: 0.4, grain: 0.03, vignette: 0.28, grade: [170, 190, 210, 0.12], letterbox: 0 },
    story: { zoom: 0.22, fade: 0.32, grain: 0.05, vignette: 0.42, grade: [170, 110, 72, 0.16], letterbox: 0 },
  };

  const SANS = '"Outfit", "WenQuanYi Micro Hei", "Droid Sans Fallback", sans-serif';
  const SERIF = '"Instrument Serif", "WenQuanYi Micro Hei", "Droid Sans Fallback", serif';
  const MAX_IMAGES = 20;
  const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
  const MAX_AUDIO_BYTES = 30 * 1024 * 1024;
  const MAX_DURATION = 180;

  const state = {
    images: [],
    audio: null,
    ratio: "16:9",
    style: "cinema",
    seed: 1,
    recording: null,
    busy: false,
    resultUrl: "",
    stale: false,
    captionFromSpeech: false,
  };

  const $ = (id) => document.getElementById(id);
  const stage = $("stage");
  const ctx = stage.getContext("2d", { alpha: false });
  const wave = $("wave");
  const waveCtx = wave.getContext("2d");
  let grainCanvas = null;
  let genToken = 0;

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = (p) => {
    const t = clamp(p, 0, 1);
    return t * t * (3 - 2 * t);
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function formatTime(sec) {
    const s = Math.max(0, Math.round(sec));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }

  function rand(i, salt = 0) {
    const x = Math.sin(i * 127.1 + state.seed * 311.7 + salt * 19.19) * 43758.5453;
    return x - Math.floor(x);
  }

  function pickMime(list) {
    if (typeof MediaRecorder === "undefined") return "";
    return list.find((item) => MediaRecorder.isTypeSupported(item)) || "";
  }

  function setStatus(text) {
    $("status").textContent = text || "";
  }

  function updateGenerateButton() {
    const btn = $("generate");
    if (state.busy) return;
    if (!state.images.length) {
      btn.disabled = true;
      btn.textContent = "先放入照片";
      return;
    }
    btn.disabled = false;
    btn.textContent = state.audio ? "生成动态视频" : "按画面生成（无旁白）";
  }

  function detectSubject(bitmap) {
    const w = 40;
    const h = 24;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(bitmap, 0, 0, w, h);
    const data = g.getImageData(0, 0, w, h).data;
    const lum = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      lum[i] = data[i * 4] * 0.2126 + data[i * 4 + 1] * 0.7152 + data[i * 4 + 2] * 0.0722;
    }
    let sum = 0;
    let sx = 0;
    let sy = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const mag = Math.hypot(lum[i + 1] - lum[i - 1], lum[i + w] - lum[i - w]);
        const weight = mag * (1 - Math.abs(x / w - 0.5) * 0.35) * (1 - Math.abs(y / h - 0.45) * 0.35);
        sum += weight;
        sx += weight * (x / (w - 1));
        sy += weight * (y / (h - 1));
      }
    }
    if (sum < 1) return { x: 0.5, y: 0.42 };
    return { x: clamp(sx / sum, 0.08, 0.92), y: clamp(sy / sum, 0.08, 0.92) };
  }

  function mono(buffer) {
    const n = buffer.length;
    const channels = buffer.numberOfChannels;
    if (channels === 1) return buffer.getChannelData(0);
    const out = new Float32Array(n);
    for (let c = 0; c < channels; c++) {
      const data = buffer.getChannelData(c);
      for (let i = 0; i < n; i++) out[i] += data[i];
    }
    const inv = 1 / channels;
    for (let i = 0; i < n; i++) out[i] *= inv;
    return out;
  }

  function analyzeBuffer(buffer) {
    const data = mono(buffer);
    const hopSec = 0.04;
    const hop = Math.max(1, Math.floor(buffer.sampleRate * hopSec));
    const envelope = [];
    for (let i = 0; i < data.length; i += hop) {
      let sum = 0;
      const end = Math.min(i + hop, data.length);
      for (let j = i; j < end; j++) sum += data[j] * data[j];
      envelope.push(Math.sqrt(sum / (end - i)));
    }
    const sorted = envelope.slice().sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length * 0.3)] || 0;
    const peak = sorted[Math.floor(sorted.length * 0.9)] || 0.001;
    const norm = Math.max(peak, 0.001);
    const thresh = Math.max(floor * 2.8, peak * 0.16, 0.01);
    const raw = [];
    let start = null;
    envelope.forEach((value, index) => {
      const talking = value >= thresh;
      const t = index * hopSec;
      if (talking && start === null) start = t;
      if (!talking && start !== null) {
        if (t - start >= 0.22) raw.push({ start, end: t });
        start = null;
      }
    });
    if (start !== null && buffer.duration - start >= 0.22) {
      raw.push({ start, end: buffer.duration });
    }
    const segments = [];
    raw.forEach((seg) => {
      const prev = segments[segments.length - 1];
      if (prev && seg.start - prev.end < 0.28) prev.end = seg.end;
      else segments.push({ start: seg.start, end: seg.end });
    });
    return { envelope, segments, norm, hop: hopSec };
  }

  function pausePoints(segments) {
    const points = [];
    if (!segments) return points;
    for (let i = 0; i < segments.length - 1; i++) {
      const gap = segments[i + 1].start - segments[i].end;
      if (gap >= 0.18) points.push(segments[i].end + gap / 2);
    }
    return points;
  }

  function cameraFor(image, index, style) {
    const subject = image.subject || { x: 0.5, y: 0.42 };
    const zoom = style.zoom;
    const pattern = index % 4;
    const jx = (rand(index, 1) - 0.5) * 0.06;
    const jy = (rand(index, 2) - 0.5) * 0.05;
    const z0 = 1.04;
    const z1 = 1.04 + zoom;
    let from = { x: subject.x + jx, y: subject.y + jy, z: z0 };
    let to = { x: subject.x, y: subject.y, z: z1 };
    if (pattern === 1) {
      from = { x: subject.x, y: subject.y, z: z1 };
      to = { x: subject.x - jx, y: subject.y + 0.03, z: z0 };
    } else if (pattern === 2) {
      from = { x: subject.x, y: clamp(subject.y - 0.08, 0.12, 0.88), z: z0 };
      to = { x: subject.x + jx * 0.4, y: subject.y, z: z1 };
    } else if (pattern === 3) {
      from = { x: clamp(subject.x - 0.08, 0.12, 0.88), y: subject.y, z: (z0 + z1) / 2 };
      to = { x: clamp(subject.x + 0.08, 0.12, 0.88), y: subject.y + jy * 0.3, z: (z0 + z1) / 2 + zoom * 0.35 };
    }
    return {
      x0: clamp(from.x, 0.12, 0.88),
      y0: clamp(from.y, 0.12, 0.88),
      z0: from.z,
      x1: clamp(to.x, 0.12, 0.88),
      y1: clamp(to.y, 0.12, 0.88),
      z1: to.z,
    };
  }

  function planShots(images, duration, segments, style) {
    const n = images.length;
    const cuts = [0];
    if (n > 1) {
      const slice = duration / n;
      const minLen = slice * 0.72;
      const snap = slice * 0.45;
      const pauses = pausePoints(segments);
      let prev = 0;
      for (let i = 1; i < n; i++) {
        const ideal = slice * i;
        let cut = ideal;
        let best = snap + 1;
        pauses.forEach((point) => {
          const dist = Math.abs(point - ideal);
          const roomAfter = duration - point;
          if (dist <= snap && dist < best && point - prev >= minLen && roomAfter >= minLen * (n - i)) {
            best = dist;
            cut = point;
          }
        });
        if (cut - prev < minLen) cut = prev + minLen;
        const minRemain = minLen * (n - i);
        if (duration - cut < minRemain) cut = duration - minRemain;
        cuts.push(cut);
        prev = cut;
      }
    }
    cuts.push(duration);
    return images.map((image, i) => ({
      image,
      start: cuts[i],
      end: cuts[i + 1],
      camera: cameraFor(image, i, style),
    }));
  }

  function burstLines(text, limit) {
    const pieces = text
      .split(/\n+/)
      .flatMap((part) => part.split(/(?<=[。！？!?；;])/))
      .map((part) => part.trim())
      .filter(Boolean);
    const lines = [];
    pieces.forEach((piece) => {
      const chars = Array.from(piece);
      if (chars.length <= limit) lines.push(piece);
      else {
        for (let i = 0; i < chars.length; i += limit) lines.push(chars.slice(i, i + limit).join(""));
      }
    });
    return lines.slice(0, 40);
  }

  function layoutCaptions(text, duration, segments, limit) {
    const lines = burstLines(text, limit);
    if (!lines.length || duration <= 0) return [];
    const speech = (segments || []).reduce((sum, seg) => sum + (seg.end - seg.start), 0);
    const windows = segments && segments.length && speech > duration * 0.18
      ? segments.map((seg) => ({ start: seg.start, end: seg.end }))
      : [{ start: Math.min(0.25, duration * 0.08), end: duration }];
    const total = windows.reduce((sum, item) => sum + Math.max(0, item.end - item.start), 0) || duration;
    const weights = lines.map((line) => Math.max(1, Array.from(line).length));
    const weightSum = weights.reduce((sum, value) => sum + value, 0);
    const result = [];
    let wi = 0;
    let cursor = windows[0].start;
    lines.forEach((line, index) => {
      let need = (total * weights[index]) / weightSum;
      const start = cursor;
      while (need > 0.01 && wi < windows.length) {
        const room = windows[wi].end - cursor;
        if (room >= need) {
          cursor += need;
          need = 0;
        } else {
          need -= Math.max(0, room);
          wi += 1;
          cursor = windows[wi] ? windows[wi].start : windows[windows.length - 1].end;
        }
      }
      result.push({ text: line, start, end: Math.max(start + 0.4, cursor) });
    });
    return result;
  }

  function ensureGrain() {
    if (grainCanvas) return grainCanvas;
    grainCanvas = document.createElement("canvas");
    grainCanvas.width = 140;
    grainCanvas.height = 140;
    const g = grainCanvas.getContext("2d");
    const image = g.createImageData(140, 140);
    for (let i = 0; i < image.data.length; i += 4) {
      const v = 90 + Math.random() * 120;
      image.data[i] = v;
      image.data[i + 1] = v;
      image.data[i + 2] = v;
      image.data[i + 3] = 255;
    }
    g.putImageData(image, 0, 0);
    return grainCanvas;
  }

  function blurSource(image) {
    if (image.blur) return image.blur;
    const c = document.createElement("canvas");
    c.width = 48;
    c.height = 28;
    c.getContext("2d").drawImage(image.bitmap, 0, 0, 48, 28);
    image.blur = c;
    return c;
  }

  function drawCover(image, winX, winY, winW, winH, fx, fy, zoom) {
    const bitmap = image.bitmap;
    const ir = bitmap.width / bitmap.height;
    const cr = winW / winH;
    const z = Math.max(1, zoom);
    let dw;
    let dh;
    if (ir > cr) {
      dh = winH * z;
      dw = dh * ir;
    } else {
      dw = winW * z;
      dh = dw / ir;
    }
    let x = winX + winW / 2 - fx * dw;
    let y = winY + winH / 2 - fy * dh;
    const minX = winX + winW - dw;
    const minY = winY + winH - dh;
    x = Math.min(winX, Math.max(minX, x));
    y = Math.min(winY, Math.max(minY, y));
    ctx.drawImage(bitmap, x, y, dw, dh);
  }

  function paintShot(shot, time, amp, w, h, style) {
    const span = Math.max(0.001, shot.end - shot.start);
    const p = ease(clamp((time - shot.start) / span, 0, 1));
    const cam = shot.camera;
    const zoom = lerp(cam.z0, cam.z1, p) * (1 + amp * 0.04);
    const fx = lerp(cam.x0, cam.x1, p);
    const fy = lerp(cam.y0, cam.y1, p);
    const top = h * style.letterbox;
    const usableH = h - top * 2;
    if (style.letterbox > 0) {
      ctx.save();
      ctx.globalAlpha *= 0.8;
      ctx.drawImage(blurSource(shot.image), 0, 0, w, h);
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, top, w, usableH);
      ctx.clip();
      drawCover(shot.image, 0, top, w, usableH, fx, fy, zoom);
      ctx.restore();
    } else {
      drawCover(shot.image, 0, 0, w, h, fx, fy, zoom);
    }
  }

  function shotIndexAt(shots, t) {
    for (let i = 0; i < shots.length; i++) {
      if (t < shots[i].end || i === shots.length - 1) return i;
    }
    return 0;
  }

  function amplitude(audio, t) {
    if (!audio) return 0;
    const index = t / audio.hop;
    const i0 = Math.floor(index);
    let sum = 0;
    let count = 0;
    for (let k = -3; k <= 3; k++) {
      const value = audio.envelope[i0 + k];
      if (value !== undefined) {
        sum += value;
        count += 1;
      }
    }
    if (!count) return 0;
    return clamp(sum / count / audio.norm, 0, 1);
  }

  function wrapText(text, maxWidth) {
    const chars = Array.from(text);
    const lines = [];
    let current = "";
    chars.forEach((ch) => {
      const next = current + ch;
      if (ctx.measureText(next).width > maxWidth && current) {
        lines.push(current);
        current = ch;
      } else current = next;
    });
    if (current) lines.push(current);
    return lines.slice(0, 3);
  }

  function drawTitle(title, t, w, h, duration) {
    const fadeIn = 0.35;
    const hold = Math.min(2.4, duration * 0.33);
    const fadeOut = 0.45;
    let alpha = 0;
    if (t < fadeIn) alpha = t / fadeIn;
    else if (t < hold) alpha = 1;
    else if (t < hold + fadeOut) alpha = 1 - (t - hold) / fadeOut;
    if (alpha <= 0) return;
    ctx.save();
    ctx.globalAlpha *= alpha;
    let size = Math.round(Math.min(w, h) * 0.072);
    ctx.font = `400 ${size}px ${SERIF}`;
    while (size > 22 && ctx.measureText(title).width > w * 0.84) {
      size -= 2;
      ctx.font = `400 ${size}px ${SERIF}`;
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const textW = ctx.measureText(title).width;
    const padX = size * 0.55;
    const boxW = Math.min(w * 0.9, textW + padX * 2);
    const boxH = size * 1.35;
    const x = (w - boxW) / 2;
    const y = h * 0.12;
    ctx.fillStyle = "rgba(12, 10, 8, 0.62)";
    roundRect(x, y, boxW, boxH, 12);
    ctx.fill();
    ctx.fillStyle = "#f7f1e7";
    ctx.fillText(title, w / 2, y + boxH / 2);
    ctx.restore();
  }

  function drawCaption(text, w, h, style) {
    const size = Math.round(Math.min(w, h) * (h > w ? 0.04 : 0.038));
    ctx.font = `500 ${size}px ${SANS}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const maxWidth = w * 0.82;
    const lines = wrapText(text, maxWidth);
    const lineH = size * 1.4;
    const padX = size * 0.7;
    const padY = size * 0.45;
    const widest = Math.max(...lines.map((line) => ctx.measureText(line).width));
    const boxW = Math.min(w * 0.9, widest + padX * 2);
    const boxH = lines.length * lineH + padY * 2;
    const x = (w - boxW) / 2;
    const y = h - h * style.letterbox - boxH - size * 0.85;
    ctx.fillStyle = "rgba(10, 8, 6, 0.62)";
    roundRect(x, y, boxW, boxH, 10);
    ctx.fill();
    ctx.fillStyle = "#f6f1e8";
    lines.forEach((line, i) => {
      ctx.fillText(line, w / 2, y + padY + lineH * i + lineH / 2);
    });
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawFrame(model, t) {
    const { w, h, shots, style, audio, captions, title, duration } = model;
    ctx.fillStyle = "#0c0b09";
    ctx.fillRect(0, 0, w, h);
    const index = shotIndexAt(shots, t);
    const shot = shots[index];
    const next = shots[index + 1];
    const fade = Math.min(style.fade, Math.max(0.12, (shot.end - shot.start) * 0.42));
    const amp = amplitude(audio, t);
    paintShot(shot, t, amp, w, h, style);
    if (next && t >= shot.end - fade) {
      const u = ease((t - (shot.end - fade)) / fade);
      ctx.save();
      ctx.globalAlpha = u;
      paintShot(next, t + fade * 0.35, amp, w, h, style);
      ctx.restore();
    }
    const [r, g, b, a] = style.grade;
    ctx.save();
    ctx.globalCompositeOperation = "soft-light";
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${a})`;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
    const vignette = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.28, w / 2, h / 2, Math.max(w, h) * 0.72);
    vignette.addColorStop(0, "rgba(0,0,0,0)");
    vignette.addColorStop(1, `rgba(0,0,0,${style.vignette})`);
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, w, h);
    if (style.letterbox > 0) {
      ctx.fillStyle = "rgba(6,5,4,0.38)";
      ctx.fillRect(0, 0, w, h * style.letterbox);
      ctx.fillRect(0, h - h * style.letterbox, w, h * style.letterbox);
    }
    if (style.grain > 0) {
      const noise = ensureGrain();
      const ox = Math.floor((t * 23) % 50);
      const oy = Math.floor((t * 15) % 40);
      ctx.save();
      ctx.globalAlpha = style.grain;
      ctx.globalCompositeOperation = "overlay";
      const pattern = ctx.createPattern(noise, "repeat");
      ctx.translate(ox, oy);
      ctx.fillStyle = pattern;
      ctx.fillRect(-ox, -oy, w + 60, h + 60);
      ctx.restore();
    }
    if (title) drawTitle(title, t, w, h, duration);
    const caption = captions.find((item) => t >= item.start && t < item.end);
    if (caption) drawCaption(caption.text, w, h, style);
    return index;
  }

  function currentModel(duration) {
    const ratio = RATIOS[state.ratio];
    const style = STYLES[state.style];
    const audio = state.audio;
    const shots = planShots(state.images, duration, audio ? audio.segments : [], style);
    const captions = layoutCaptions($("captionInput").value, duration, audio ? audio.segments : [], ratio.chars);
    return {
      w: ratio.w,
      h: ratio.h,
      shots,
      style,
      audio,
      captions,
      title: $("titleInput").value.trim(),
      duration,
    };
  }

  function resizeStage() {
    const ratio = RATIOS[state.ratio];
    if (stage.width !== ratio.w || stage.height !== ratio.h) {
      stage.width = ratio.w;
      stage.height = ratio.h;
    }
    $("stageFrame").dataset.ratio = state.ratio;
  }

  function paintPoster() {
    if (!state.images.length || state.busy) return;
    if (!$("result").hidden) return;
    resizeStage();
    const duration = state.audio ? state.audio.duration : Math.max(4, state.images.length * 3.2);
    drawFrame(currentModel(duration), Math.min(0.6, duration * 0.15));
  }

  function showEmpty(show) {
    $("stageEmpty").hidden = !show;
  }

  async function loadBitmap(file) {
    const probe = await createImageBitmap(file);
    const edge = Math.max(probe.width, probe.height);
    if (edge <= 1920) return probe;
    const scale = 1920 / edge;
    const resized = await createImageBitmap(file, {
      resizeWidth: Math.round(probe.width * scale),
      resizeHeight: Math.round(probe.height * scale),
      resizeQuality: "high",
    });
    probe.close?.();
    return resized;
  }

  async function addFiles(fileList) {
    const files = Array.from(fileList || []);
    let skipped = 0;
    for (const file of files) {
      if (state.images.length >= MAX_IMAGES) {
        setStatus(`最多放 ${MAX_IMAGES} 张照片。`);
        break;
      }
      const name = file.name || "照片";
      const heic = /heic|heif/i.test(file.type) || /\.(heic|heif)$/i.test(name);
      if (heic || !file.type.startsWith("image/")) {
        skipped += 1;
        continue;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        setStatus(`「${name}」超过 15MB，请先压缩。`);
        continue;
      }
      try {
        const bitmap = await loadBitmap(file);
        state.images.push({
          id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
          name,
          url: URL.createObjectURL(file),
          bitmap,
          subject: detectSubject(bitmap),
          blur: null,
        });
      } catch (error) {
        skipped += 1;
      }
    }
    if (skipped) setStatus("有的文件读不了，请换成 JPG、PNG 或 WebP。");
    else if (files.length) setStatus("");
    invalidateResult();
    renderThumbs();
    showEmpty(state.images.length === 0);
    paintPoster();
    updateGenerateButton();
  }

  function removeImage(id) {
    const index = state.images.findIndex((image) => image.id === id);
    if (index < 0) return;
    const [image] = state.images.splice(index, 1);
    URL.revokeObjectURL(image.url);
    image.bitmap.close?.();
    invalidateResult();
    renderThumbs();
    showEmpty(state.images.length === 0);
    if (state.images.length) paintPoster();
    else {
      ctx.fillStyle = "#070605";
      ctx.fillRect(0, 0, stage.width, stage.height);
    }
    updateGenerateButton();
  }

  function moveImage(id, dir) {
    const index = state.images.findIndex((image) => image.id === id);
    const next = index + dir;
    if (index < 0 || next < 0 || next >= state.images.length) return;
    const [image] = state.images.splice(index, 1);
    state.images.splice(next, 0, image);
    invalidateResult();
    renderThumbs();
    paintPoster();
  }

  let dragId = null;

  function renderThumbs() {
    const list = $("thumbs");
    list.replaceChildren();
    state.images.forEach((image, index) => {
      const item = document.createElement("li");
      item.className = "thumb";
      item.draggable = true;
      item.dataset.id = image.id;
      const img = document.createElement("img");
      img.src = image.url;
      img.alt = image.name;
      const badge = document.createElement("span");
      badge.className = "order";
      badge.textContent = String(index + 1);
      const dot = document.createElement("span");
      dot.className = "subject";
      dot.style.left = `${image.subject.x * 100}%`;
      dot.style.top = `${image.subject.y * 100}%`;
      const tools = document.createElement("div");
      tools.className = "thumb-tools";
      tools.append(
        miniButton("‹", "前移", () => moveImage(image.id, -1)),
        miniButton("›", "后移", () => moveImage(image.id, 1)),
        miniButton("×", "移除", () => removeImage(image.id))
      );
      item.append(img, badge, dot, tools);
      item.addEventListener("dragstart", () => {
        dragId = image.id;
        item.classList.add("drag");
      });
      item.addEventListener("dragend", () => {
        item.classList.remove("drag");
        setTimeout(() => {
          if (dragId === image.id) dragId = null;
        }, 0);
      });
      item.addEventListener("dragover", (event) => event.preventDefault());
      item.addEventListener("drop", (event) => {
        event.preventDefault();
        const from = dragId;
        if (!from || from === image.id) return;
        reorder(from, image.id);
      });
      list.append(item);
    });
    $("photoCount").textContent = state.images.length ? `${state.images.length} 张` : "0";
    $("sampleBtn").hidden = state.images.length > 0;
  }

  function miniButton(label, aria, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.setAttribute("aria-label", aria);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  function reorder(fromId, toId) {
    const from = state.images.findIndex((image) => image.id === fromId);
    const to = state.images.findIndex((image) => image.id === toId);
    if (from < 0 || to < 0) return;
    const [image] = state.images.splice(from, 1);
    state.images.splice(to, 0, image);
    invalidateResult();
    renderThumbs();
    paintPoster();
  }

  function drawWave(envelope, segments, liveData) {
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, wave.clientWidth);
    const height = 42;
    wave.width = Math.round(width * dpr);
    wave.height = Math.round(height * dpr);
    waveCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    waveCtx.clearRect(0, 0, width, height);
    waveCtx.fillStyle = "#2a241b";
    if (liveData) {
      const step = Math.max(1, Math.floor(liveData.length / 64));
      const barW = width / 64;
      for (let i = 0; i < 64; i++) {
        const v = Math.abs(liveData[i * step] - 128) / 128;
        const h = Math.max(2, v * height);
        waveCtx.fillRect(i * barW + 1, (height - h) / 2, Math.max(1, barW - 2), h);
      }
      return;
    }
    if (!envelope || !envelope.length) return;
    const bars = Math.min(envelope.length, 96);
    const step = envelope.length / bars;
    const barW = width / bars;
    for (let i = 0; i < bars; i++) {
      const value = envelope[Math.floor(i * step)] || 0;
      const h = Math.max(2, Math.min(1, value / (state.audio?.norm || 1)) * (height - 4));
      const t = ((i + 0.5) * step * (state.audio?.hop || 0.04));
      const talking = (segments || []).some((seg) => t >= seg.start && t <= seg.end);
      waveCtx.fillStyle = talking ? "#e2a04a" : "#4a4338";
      waveCtx.fillRect(i * barW + 1, (height - h) / 2, Math.max(1, barW - 2), h);
    }
  }

  async function setAudioFromBlob(blob, name) {
    if (blob.size > MAX_AUDIO_BYTES) {
      setStatus("旁白文件超过 30MB，请缩短后再试。");
      return;
    }
    const copy = await blob.arrayBuffer();
    const audioCtx = new AudioContext();
    let buffer;
    try {
      buffer = await audioCtx.decodeAudioData(copy.slice(0));
    } catch (error) {
      await audioCtx.close();
      setStatus("这段音频读不了，请换 WAV、MP3 或 M4A。");
      return;
    }
    await audioCtx.close();
    if (buffer.duration > MAX_DURATION) {
      setStatus("旁白超过 3 分钟。剪短一点，成片会更稳。");
      return;
    }
    if (state.audio?.url) URL.revokeObjectURL(state.audio.url);
    const analysis = analyzeBuffer(buffer);
    const previewBlob = /webm/i.test(blob.type)
      ? new Blob([stampDuration(copy, buffer.duration)], { type: blob.type || "audio/webm" })
      : blob;
    const url = URL.createObjectURL(previewBlob);
    state.audio = {
      name: name || "旁白",
      buffer,
      url,
      duration: buffer.duration,
      ...analysis,
    };
    const preview = $("audioPreview");
    preview.src = url;
    preview.hidden = false;
    $("clearAudio").hidden = false;
    $("voiceMeta").textContent = formatTime(buffer.duration);
    $("timer").textContent = formatTime(buffer.duration);
    const n = analysis.segments.length;
    $("pauseNote").textContent = n
      ? `听出 ${n} 段说话，换画面会尽量落在停顿上。`
      : "没有听出明显停顿，会按照片数量均匀分配时长。";
    drawWave(analysis.envelope, analysis.segments);
    invalidateResult();
    paintPoster();
    updateGenerateButton();
    if (!state.captionFromSpeech) setStatus("");
  }

  function clearAudio() {
    if (state.audio?.url) URL.revokeObjectURL(state.audio.url);
    state.audio = null;
    const preview = $("audioPreview");
    preview.pause();
    preview.removeAttribute("src");
    preview.hidden = true;
    $("clearAudio").hidden = true;
    $("voiceMeta").textContent = "未录";
    $("pauseNote").textContent = "";
    $("timer").textContent = "0:00";
    drawWave(null, null);
    invalidateResult();
    paintPoster();
    updateGenerateButton();
  }

  function stampDuration(arrayBuffer, durationSec) {
    const bytes = new Uint8Array(arrayBuffer);
    const limit = Math.min(bytes.length - 12, 400);
    let infoAt = -1;
    for (let i = 0; i < limit; i++) {
      if (bytes[i] === 0x15 && bytes[i + 1] === 0x49 && bytes[i + 2] === 0xA9 && bytes[i + 3] === 0x66) {
        infoAt = i;
        break;
      }
    }
    if (infoAt < 0) return bytes;
    const sizePos = infoAt + 4;
    const marker = bytes[sizePos];
    if ((marker & 0x80) === 0 || (marker & 0x7f) === 0x7f) return bytes;
    const size = marker & 0x7f;
    const payload = sizePos + 1;
    if (payload + size > bytes.length) return bytes;
    const ms = durationSec * 1000;
    for (let i = payload; i < payload + size - 10; i++) {
      if (bytes[i] === 0x44 && bytes[i + 1] === 0x89 && bytes[i + 2] === 0x88) {
        new DataView(bytes.buffer, bytes.byteOffset + i + 3, 8).setFloat64(0, ms);
        return bytes;
      }
    }
    const extra = new Uint8Array(11);
    extra[0] = 0x44;
    extra[1] = 0x89;
    extra[2] = 0x88;
    new DataView(extra.buffer).setFloat64(3, ms);
    const next = size + extra.length;
    if (next >= 0x7f) return bytes;
    const out = new Uint8Array(bytes.length + extra.length);
    const insertAt = payload + size;
    out.set(bytes.subarray(0, insertAt), 0);
    out.set(extra, insertAt);
    out.set(bytes.subarray(insertAt), insertAt + extra.length);
    out[sizePos] = 0x80 | next;
    return out;
  }

  function nextTick() {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      requestAnimationFrame(finish);
      setTimeout(finish, 34);
    });
  }

  async function generate() {
    if (state.busy || !state.images.length) return;
    const duration = state.audio ? state.audio.duration : Math.max(4, state.images.length * 3.2);
    if (duration > MAX_DURATION) {
      setStatus("旁白超过 3 分钟。剪短一点再生成。");
      return;
    }
    const mime = pickMime(state.audio
      ? ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]
      : ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]);
    if (!mime || typeof MediaRecorder === "undefined") {
      setStatus("这个浏览器不能导出视频，请换最新的 Chrome 或 Edge。");
      return;
    }

    const token = ++genToken;
    state.busy = true;
    $("generate").disabled = true;
    $("cancelBtn").hidden = false;
    $("stageActions").hidden = true;
    $("result").pause();
    $("result").hidden = true;
    stage.hidden = false;
    showEmpty(false);
    resizeStage();
    const model = currentModel(duration);
    drawFrame(model, 0);
    $("progress").hidden = false;

    const audioCtx = new AudioContext();
    let source = null;
    let recorder = null;
    try {
      await audioCtx.resume();
      const stream = stage.captureStream(30);
      if (state.audio) {
        const dest = audioCtx.createMediaStreamDestination();
        const srcBuffer = state.audio.buffer;
        const copy = audioCtx.createBuffer(srcBuffer.numberOfChannels, srcBuffer.length, srcBuffer.sampleRate);
        for (let i = 0; i < srcBuffer.numberOfChannels; i++) {
          copy.getChannelData(i).set(srcBuffer.getChannelData(i));
        }
        source = audioCtx.createBufferSource();
        source.buffer = copy;
        source.connect(dest);
        dest.stream.getAudioTracks().forEach((track) => stream.addTrack(track));
      }
      const chunks = [];
      recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5_500_000 });
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size) chunks.push(event.data);
      };
      const stopped = new Promise((resolve) => {
        recorder.addEventListener("stop", resolve, { once: true });
      });
      recorder.start(200);
      const t0 = audioCtx.currentTime + 0.08;
      if (source) source.start(t0);
      const wallStart = performance.now();
      while (audioCtx.currentTime - t0 < duration) {
        if (token !== genToken) break;
        if (performance.now() - wallStart > duration * 1000 + 12000) break;
        const t = clamp(audioCtx.currentTime - t0, 0, duration);
        const index = drawFrame(model, t);
        const pct = Math.min(99, Math.round((t / duration) * 100));
        $("progressLabel").textContent = `镜头 ${index + 1} / ${model.shots.length} · ${pct}%`;
        $("progressBar").style.width = `${pct}%`;
        await nextTick();
      }
      if (token === genToken) {
        drawFrame(model, Math.max(0, duration - 0.04));
        await sleep(160);
      }
      if (recorder.state === "recording") recorder.stop();
      await stopped;
      stream.getTracks().forEach((track) => track.stop());
      if (token !== genToken) {
        setStatus("已取消。");
        return;
      }
      if (!chunks.length) {
        setStatus("没有写出画面，请再试一次。");
        return;
      }
      const raw = await new Blob(chunks, { type: mime }).arrayBuffer();
      const blob = new Blob([stampDuration(raw, duration)], { type: mime });
      if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
      state.resultUrl = URL.createObjectURL(blob);
      const video = $("result");
      video.src = state.resultUrl;
      video.hidden = false;
      stage.hidden = true;
      const stamp = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const filename = `述影-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}.webm`;
      const link = $("download");
      link.href = state.resultUrl;
      link.download = filename;
      $("stageActions").hidden = false;
      state.stale = false;
      const size = blob.size > 1024 * 1024
        ? `${(blob.size / (1024 * 1024)).toFixed(1)} MB`
        : `${Math.max(1, Math.round(blob.size / 1024))} KB`;
      $("stageNote").textContent = `影片已就绪 · ${formatTime(duration)} · ${size}`;
      $("progressLabel").textContent = "完成";
      $("progressBar").style.width = "100%";
      setStatus(state.audio ? "可以播放，确认节奏后再下载。" : "这支没有旁白。录一段声音后重新生成，剪辑会跟着停顿走。");
    } catch (error) {
      if (token === genToken) setStatus("生成中断了，请再试一次。");
    } finally {
      try { source?.stop(); } catch (error) { /* already stopped */ }
      try { if (recorder && recorder.state === "recording") recorder.stop(); } catch (error) { /* already stopped */ }
      audioCtx.close().catch(() => {});
      state.busy = false;
      $("cancelBtn").hidden = true;
      $("progress").hidden = true;
      updateGenerateButton();
      if (token !== genToken || $("result").hidden) paintPoster();
    }
  }

  function invalidateResult() {
    const video = $("result");
    if (!video.hidden) {
      video.pause();
      video.removeAttribute("src");
      video.hidden = true;
      stage.hidden = false;
      $("stageActions").hidden = true;
      state.stale = true;
      $("stageNote").textContent = "素材改过了。重新生成后，新的照片和旁白才会进影片。";
      setStatus("");
    }
  }

  function cancelGenerate() {
    if (!state.busy) return;
    genToken += 1;
  }

  let recognition = null;

  function speechSupported() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  function stopRecognition() {
    if (!recognition) return;
    try { recognition.onresult = null; recognition.stop(); } catch (error) { /* not started */ }
    recognition = null;
  }

  function startRecognition() {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor || !$("liveCaption").checked) return;
    stopRecognition();
    const session = new Ctor();
    session.lang = "zh-CN";
    session.continuous = true;
    session.interimResults = true;
    let finals = "";
    session.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const piece = event.results[i][0].transcript;
        if (event.results[i].isFinal) finals += piece;
        else interim += piece;
      }
      $("captionInput").value = `${finals}${interim}`.trim();
      state.captionFromSpeech = true;
    };
    session.onerror = () => {
      setStatus("实时转写没有连上。旁白仍会留下，字幕可以自己写。");
    };
    try {
      session.start();
      recognition = session;
    } catch (error) {
      setStatus("实时转写这次开不了。旁白仍可以录。");
    }
  }

  async function startRecording() {
    if (state.recording || state.busy) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus("这个浏览器不能录音，请改成上传旁白。");
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      setStatus(error.name === "NotAllowedError"
        ? "没有麦克风权限。你可以改为上传已经录好的旁白。"
        : "麦克风打不开。你可以改为上传已经录好的旁白。");
      return;
    }
    const mime = pickMime(["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]);
    let recorder;
    try {
      recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop());
      setStatus("这台设备不能录制音频，请改为上传旁白。");
      return;
    }
    const chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data?.size) chunks.push(event.data);
    };
    const audioCtx = new AudioContext();
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    const live = new Uint8Array(analyser.fftSize);
    const started = performance.now();
    state.recording = { stream, recorder, chunks, audioCtx, analyser, live, started, timer: 0 };
    recorder.start(250);
    $("recBtn").setAttribute("aria-pressed", "true");
    $("recLabel").textContent = "停止";
    setStatus($("liveCaption").checked ? "正在听写。说完后点停止。" : "正在录音。说完后点停止。");
    startRecognition();
    const tick = () => {
      if (!state.recording) return;
      const elapsed = (performance.now() - started) / 1000;
      $("timer").textContent = formatTime(elapsed);
      analyser.getByteTimeDomainData(live);
      drawWave(null, null, live);
      if (elapsed >= MAX_DURATION) {
        stopRecording();
        setStatus("已到 3 分钟，录音停止了。");
        return;
      }
      state.recording.timer = requestAnimationFrame(tick);
    };
    state.recording.timer = requestAnimationFrame(tick);
  }

  function stopRecording() {
    const rec = state.recording;
    if (!rec) return;
    state.recording = null;
    cancelAnimationFrame(rec.timer);
    $("recBtn").setAttribute("aria-pressed", "false");
    $("recLabel").textContent = "重新口述";
    stopRecognition();
    const done = new Promise((resolve) => {
      rec.recorder.addEventListener("stop", resolve, { once: true });
    });
    if (rec.recorder.state === "recording") rec.recorder.stop();
    rec.stream.getTracks().forEach((track) => track.stop());
    rec.audioCtx.close().catch(() => {});
    done.then(async () => {
      const type = rec.recorder.mimeType || "audio/webm";
      const blob = new Blob(rec.chunks, { type });
      if (!blob.size) {
        setStatus("没有录到声音。");
        return;
      }
      await setAudioFromBlob(blob, "口述旁白");
    });
  }

  function drawSample(paint, name) {
    const c = document.createElement("canvas");
    c.width = 1280;
    c.height = 800;
    const g = c.getContext("2d");
    paint(g, c.width, c.height);
    return new Promise((resolve) => {
      c.toBlob((blob) => resolve(new File([blob], name, { type: "image/png" })), "image/png");
    });
  }

  async function loadSamples() {
    const files = await Promise.all([
      drawSample((g, w, h) => {
        const sky = g.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, "#f0c48a");
        sky.addColorStop(0.45, "#e28a62");
        sky.addColorStop(1, "#3e4c59");
        g.fillStyle = sky;
        g.fillRect(0, 0, w, h);
        g.fillStyle = "#f7e2b8";
        g.beginPath();
        g.arc(860, 210, 70, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = "#243038";
        g.fillRect(0, 560, w, 240);
        g.fillStyle = "#1a242b";
        g.fillRect(180, 500, 28, 160);
        g.fillRect(180, 500, 220, 10);
      }, "示例-河边.png"),
      drawSample((g, w, h) => {
        g.fillStyle = "#141820";
        g.fillRect(0, 0, w, h);
        g.fillStyle = "#d7e4ef";
        g.beginPath();
        g.arc(980, 140, 28, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = "#e7b56a";
        g.fillRect(360, 180, 420, 460);
        g.fillStyle = "#1c140e";
        g.fillRect(390, 220, 160, 180);
        g.fillRect(580, 220, 160, 180);
        g.fillRect(390, 430, 350, 160);
      }, "示例-橱窗.png"),
      drawSample((g, w, h) => {
        g.fillStyle = "#d9e2d2";
        g.fillRect(0, 0, w, h);
        g.fillStyle = "#8ea3b5";
        g.fillRect(0, 0, w, 360);
        g.fillStyle = "#6d5a45";
        g.beginPath();
        g.moveTo(640, 430);
        g.lineTo(1040, 800);
        g.lineTo(240, 800);
        g.fill();
        g.fillStyle = "#2f4a38";
        g.beginPath();
        g.arc(260, 470, 90, 0, Math.PI * 2);
        g.arc(980, 500, 120, 0, Math.PI * 2);
        g.fill();
      }, "示例-路.png"),
    ]);
    state.images.splice(0).forEach((image) => {
      URL.revokeObjectURL(image.url);
      image.bitmap.close?.();
    });
    if (!$("titleInput").value) $("titleInput").value = "三张示例";
    await addFiles(files);
    setStatus("示例画面已放入。可以直接生成，或先录一段旁白。");
  }

  function bindSeg(selector, attr, apply) {
    document.querySelectorAll(selector).forEach((button) => {
      button.addEventListener("click", () => {
        document.querySelectorAll(selector).forEach((item) => item.setAttribute("aria-checked", "false"));
        button.setAttribute("aria-checked", "true");
        apply(button.getAttribute(attr));
      });
    });
  }

  function bind() {
    const drop = $("drop");
    $("imageInput").addEventListener("change", (event) => {
      addFiles(event.target.files);
      event.target.value = "";
    });
    drop.addEventListener("dragover", (event) => {
      event.preventDefault();
      drop.classList.add("hot");
    });
    drop.addEventListener("dragleave", () => drop.classList.remove("hot"));
    drop.addEventListener("drop", (event) => {
      event.preventDefault();
      drop.classList.remove("hot");
      addFiles(event.dataTransfer.files);
    });
    window.addEventListener("dragover", (event) => event.preventDefault());
    window.addEventListener("drop", (event) => event.preventDefault());
    $("sampleBtn").addEventListener("click", loadSamples);
    $("audioInput").addEventListener("change", (event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file) setAudioFromBlob(file, file.name);
    });
    $("clearAudio").addEventListener("click", clearAudio);
    $("recBtn").addEventListener("click", () => {
      if (state.recording) stopRecording();
      else startRecording();
    });
    $("liveCaption").addEventListener("change", () => {
      const on = $("liveCaption").checked;
      $("liveNote").hidden = !on;
      if (on && !speechSupported()) {
        $("liveCaption").checked = false;
        $("liveNote").hidden = true;
        setStatus("这个浏览器没有语音转写，字幕可以自己写。");
      }
    });
    $("captionInput").addEventListener("input", () => {
      state.captionFromSpeech = false;
      paintPoster();
    });
    $("titleInput").addEventListener("input", paintPoster);
    bindSeg("[data-ratio]", "data-ratio", (ratio) => {
      state.ratio = ratio;
      invalidateResult();
      resizeStage();
      paintPoster();
    });
    bindSeg("[data-style]", "data-style", (style) => {
      state.style = style;
      invalidateResult();
      paintPoster();
    });
    $("generate").addEventListener("click", generate);
    $("regen").addEventListener("click", () => {
      state.seed += 1;
      generate();
    });
    $("cancelBtn").addEventListener("click", cancelGenerate);
  }

  bind();
  resizeStage();
  drawWave(null, null);
  updateGenerateButton();
  document.fonts?.ready.then(() => paintPoster());
})();

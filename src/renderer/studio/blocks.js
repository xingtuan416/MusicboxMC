import { clamp, pitchName } from './ui.js';
import { INST_META, textures } from './palette.js';
import { studio } from './session.js';
import { isRepeaterEdited } from './repeaters.js';
function drawRepeater(g, rect, b, lit, s) {
  const delay = clamp(Number(b.p.delay) || 1, 1, 4);
  const rotMap = { south: 0, west: 1, north: 2, east: 3 };
  const rot = rotMap[b.p.facing] ?? 1;

  g.save();
  g.translate(8, 8);
  g.rotate((rot * Math.PI) / 2);
  g.translate(-8, -8);

  const baseTex = lit ? textures.repeater_on : textures.repeater;
  if (baseTex) {
    g.imageSmoothingEnabled = false;
    g.drawImage(baseTex, 0, 0, 16, 16);
  } else {
    rect('#8b8a84', 0, 0, 16, 16);
    rect('#d6d5ce', 0.6, 0.6, 14.8, 14.8);
    rect(lit ? '#df341b' : '#6c2420', 7, 2, 2, 12);
  }

  rect('#56544f', 7.1, 5.4, 1.8, 9.0);
  rect(lit ? '#df351c' : '#6c2420', 7.5, 3.2, 1.0, 2.2 + delay * 2);
  for (let d = 1; d <= 4; d++) {
    const ny = 4.5 + d * 2;
    rect(d === delay ? '#2a2420' : '#a8a69e', 5.8, ny + 0.5, 1.0, 1.0);
    rect(d === delay ? '#2a2420' : '#a8a69e', 9.2, ny + 0.5, 1.0, 1.0);
  }

  const torchPositions = [2, 4 + delay * 2];
  const torchTex = lit ? textures.redstone_torch : textures.redstone_torch_off;
  for (const ty of torchPositions) {
    rect('#3a2015', 6.3, ty - 0.5, 3.4, 3.4);
    if (lit) rect('#ff5a2a55', 5.5, ty - 1.3, 5, 5);
    if (torchTex) {
      g.imageSmoothingEnabled = false;
      g.drawImage(torchTex, 7, 6, 2, 2, 6.7, ty - 0.1, 2.6, 2.6);
    } else {
      rect(lit ? '#ff3a1a' : '#73211a', 6.7, ty - 0.1, 2.6, 2.6);
      rect(lit ? '#fff7a8' : '#a84538', 7.3, ty + 0.5, 1.4, 1.4);
    }
  }
  g.restore();

  if (s >= 26) {
    g.fillStyle = lit ? '#8e1c10dd' : '#2f322ecc';
    g.fillRect(10.6, 10.6, 4.9, 4.9);
    g.fillStyle = '#fffdf5';
    g.font = 'bold 4.4px Consolas, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(String(delay), 13.05, 13.25);
  }
}

function drawBlockTexture(g, type, rect, fallbackColor) {
  const tex = textures[type] || (type === 'oak_wall_sign' ? textures.oak_planks : null);
  if (tex) {
    g.imageSmoothingEnabled = false;
    g.drawImage(tex, 0, 0, 16, 16);
    return true;
  }
  rect(fallbackColor, 0.4, 0.4, 15.2, 15.2);
  for (let i = 0; i < 12; i++) {
    rect(i % 2 ? '#ffffff18' : '#00000018', 1 + ((i * 7) % 12), 2 + ((i * 5) % 11), 2, 1);
  }
  return false;
}

function tile(g, b, x, y, s, lit = 0) {
  const type = b.type;
  const n = b.col.note;
  const wire = type === 'redstone_wire';
  const rep = type === 'repeater';
  const note = type === 'note_block';
  const baseFallback =
    type === 'gold_block'
      ? '#efbc40'
      : type === 'dirt'
        ? '#9d704d'
        : type === 'oak_planks'
          ? '#bea072'
          : type === 'white_wool'
            ? '#deddd4'
            : type === 'clay'
              ? '#8c9ea3'
              : '#9c9c95';
  const color = note
    ? INST_META[n.key]?.color || '#c47d43'
    : rep
      ? '#c7c6bd'
      : wire
        ? '#dbdad4'
        : baseFallback;

  if (s < 10) {
    g.fillStyle = lit ? '#ff381a' : wire ? '#593a34' : color;
    g.fillRect(x, y, s, s);
    return;
  }

  g.save();
  g.translate(x, y);
  g.scale(s / 16, s / 16);
  const rect = (c, a, d, w, h) => {
    g.fillStyle = c;
    g.fillRect(a, d, w, h);
  };

  if (note) {
    if (!drawBlockTexture(g, 'note_block', rect, color)) {
      rect('#411e13', 1, 1, 14, 14);
      rect(color, 2, 2, 12, 12);
    }
    g.strokeStyle = color;
    g.lineWidth = 2;
    g.strokeRect(1, 1, 14, 14);
    rect('#1a1410c8', 1.7, 4.4, 12.6, 7.2);
    if (s > 22) {
      g.fillStyle = '#fff7dc';
      g.font = 'bold 5.1px Consolas, monospace';
      g.textAlign = 'center';
      g.textBaseline = 'alphabetic';
      g.fillText(pitchName(n), 8, 9.9);
    }
    const baseKey = INST_META[n.key]?.base;
    if (s >= 30 && baseKey && textures[baseKey]) {
      rect('#1a1410', 0.8, 0.8, 4.4, 4.4);
      g.imageSmoothingEnabled = false;
      g.drawImage(textures[baseKey], 1.2, 1.2, 3.6, 3.6);
    }
    if (studio.edit.has(n.uid)) rect('#ffe873', 12.2, 1.2, 2.8, 2.8);
  } else if (rep) {
    drawRepeater(g, rect, b, Boolean(lit), s);
    if (isRepeaterEdited(b)) rect('#ffe873', 12.2, 1.2, 2.8, 2.8);
  } else if (wire) {
    const under = b.col.stack.find((u) => u.y < b.y);
    if (under && textures[under.type]) {
      g.save();
      g.globalAlpha = 0.32;
      g.imageSmoothingEnabled = false;
      g.drawImage(textures[under.type], 0, 0, 16, 16);
      g.restore();
    } else {
      rect('#e6e5de', 0.3, 0.3, 15.4, 15.4);
    }
    const p = b.p || {};
    const dustColor = lit ? 'rgb(' + Math.round(165 + lit * 6) + ',34,16)' : '#5d2422';
    const coreColor = lit ? '#ff6438' : '#742e2a';
    for (const [dir, a, d, w, h] of [
      ['east', 8, 6.4, 8, 3.2],
      ['west', 0, 6.4, 8, 3.2],
      ['south', 6.4, 8, 3.2, 8],
      ['north', 6.4, 0, 3.2, 8],
    ]) {
      if (p[dir] && p[dir] !== 'none') rect(dustColor, a, d, w, h);
    }
    rect(coreColor, 5.4, 5.4, 5.2, 5.2);
    rect(lit ? '#fff49c' : '#8d4038', 6.8, 6.8, 2.4, 2.4);
  } else if (type === 'stone_button') {
    const under = b.col.stack.find((u) => u.y < b.y);
    if (under) drawBlockTexture(g, under.type, rect, '#efbc40');
    else rect('#efbc40', 0, 0, 16, 16);
    g.save();
    if (lit) {
      g.translate(0.8, 0.8);
      g.scale(0.9, 0.9);
    }
    rect('#3a3a36', 2.8, 4.4, 10.4, 7.8);
    if (textures.stone) {
      g.imageSmoothingEnabled = false;
      g.drawImage(textures.stone, 3.5, 4.8, 9, 6.4);
    } else {
      rect('#c6c5be', 3.5, 4.8, 9, 6.4);
    }
    rect('#ffffff66', 3.5, 4.8, 9, 1);
    rect('#00000044', 3.5, 10.2, 9, 1);
    g.restore();
  } else {
    drawBlockTexture(g, type, rect, baseFallback);
    g.strokeStyle = '#00000022';
    g.lineWidth = 0.6;
    g.strokeRect(0.3, 0.3, 15.4, 15.4);
  }

  if (lit) {
    rect(wire ? '#ff5c121a' : '#ffae3242', 0, 0, 16, 16);
    g.strokeStyle = wire ? '#f65028' : '#f49014';
    g.lineWidth = 0.85;
    g.strokeRect(0.5, 0.5, 15, 15);
  }
  g.restore();
}

export { tile };

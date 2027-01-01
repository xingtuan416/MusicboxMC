// Original, deterministic, pixel-scale swatches. Both the canvas and instrument
// chooser draw from this atlas, including when running from a single file offline.
const colors = {
  dirt: '#91603c',
  oak_planks: '#c39964',
  stone: '#8d8f8e',
  smooth_stone: '#c3c4c1',
  sand: '#ecd08f',
  glass: '#bcdedf',
  white_wool: '#f3f2ed',
  clay: '#a2adbf',
  gold_block: '#efba3c',
  packed_ice: '#8fbfe7',
  bone_block: '#e1d7ba',
  iron_block: '#c8cdd2',
  soul_sand: '#6d5149',
  pumpkin: '#da7530',
  emerald_block: '#47c891',
  hay_block: '#dfae31',
  glowstone: '#a46333',
  copper_block: '#bc724e',
  note_block: '#965531',
};

export function textureSeed(type) {
  let hash = 2166136261;
  for (let i = 0; i < type.length; i++) {
    hash ^= type.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 2147483646) + 1;
}

function paint(type, base) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 16;
  const g = canvas.getContext('2d');
  function rect(c, x, y, w = 1, h = 1) {
    g.fillStyle = c;
    g.fillRect(x, y, w, h);
  }
  let seed = textureSeed(type);
  const random = (n) => {
    seed = (seed * 48271) % 2147483647;
    return Math.floor((seed * n) / 2147483647);
  };
  function frame(inset, light, dark) {
    const size = 16 - 2 * inset;
    rect(light, inset, inset, size, 1);
    rect(light, inset, inset, 1, size);
    rect(dark, inset, 15 - inset, size, 1);
    rect(dark, 15 - inset, inset, 1, size);
  }
  rect(base, 0, 0, 16, 16);
  const shiny = ['glass', 'packed_ice', 'iron_block', 'emerald_block', 'gold_block', 'copper_block'].includes(
    type,
  );
  const mottled = ['stone', 'dirt', 'sand', 'clay', 'soul_sand', 'white_wool'].includes(type);
  for (let i = 0; i < (mottled ? 109 : 56); i++) {
    rect(random(2) ? '#fffff51e' : '#42201222', random(16), random(16), 1 + random(3), 1 + random(2));
  }
  if (shiny) {
    frame(1, '#fffde27d', '#150d242c');
    for (let i = 2; i < 14; i++) {
      rect('#ffffff46', i, 15 - i, Math.min(2, 14 - i), 1);
      if (i < 8) rect('#fff9eeb0', i, 9 - i);
    }
    if (type === 'emerald_block') frame(4, '#085d4f80', '#c0ffdaaa');
    if (type === 'iron_block') for (let i = 4; i < 16; i += 4) rect('#1418272e', 1, i, 14, 1);
  }
  if (type === 'stone' || type === 'dirt' || type === 'soul_sand') {
    for (let i = 0; i < 11; i++) {
      const x = random(15),
        y = random(15);
      rect('#250f1d51', x, y, 2 + random(2), 1);
      rect('#e3e4d941', x, y + 1, 2, 1);
    }
  }
  if (type === 'oak_planks')
    for (let i = 0; i < 16; i += 4) {
      rect('#57342099', 0, i, 16, 1);
      rect('#ffffde47', 0, i + 1, 16, 1);
      rect('#57342099', (i % 8) + 4, i, 1, 4);
    }
  if (type === 'hay_block' || type === 'pumpkin' || type === 'bone_block') {
    for (let x = 2; x < 16; x += 4) {
      rect('#3a140d40', x, 0, 1, 16);
      rect('#fff0c34d', x + 1, 0, 1, 16);
    }
    if (type === 'hay_block') for (const y of [3, 11]) rect('#b04e2d', 0, y, 16, 2);
  }
  if (type === 'glowstone') {
    for (let y = 1; y < 14; y += 4)
      for (let x = 1; x < 14; x += 4) {
        rect('#eab756', x, y, 3, 3);
        rect('#fff2c0', x, y, 1 + random(3), 2);
      }
  }
  if (type === 'note_block') {
    frame(1, '#fec577', '#572919');
    rect('#40221d', 3, 3, 10, 10);
    for (let y = 4; y <= 11; y++) for (let x = 4; x <= 11; x++) if ((x + y) % 2 === 1) rect('#b36a42', x, y);
    for (const x of [1, 14]) for (const y of [1, 14]) rect('#f6d399', x, y);
  }
  frame(0, '#fff8eb55', '#20171a50');
  return canvas;
}

export function createTextures() {
  const textures = {};
  const textureDataUrls = {};
  for (const [name, color] of Object.entries(colors)) {
    const tile = paint(name, color);
    textures[name] = tile;
    textureDataUrls[name] = tile.toDataURL();
  }
  return { textures, textureDataUrls };
}

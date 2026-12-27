import { createTextures } from './textures.js';

const BLOCK_NAMES = {
  note_block: '音符盒',
  repeater: '红石中继器',
  redstone_wire: '红石粉',
  stone_button: '石质按钮',
  gold_block: '金块',
  stone: '石头',
  smooth_stone: '平滑石',
  dirt: '泥土',
  oak_planks: '橡木木板',
  sand: '沙子',
  glass: '玻璃',
  white_wool: '白色羊毛',
  clay: '黏土块',
  packed_ice: '浮冰',
  bone_block: '骨块',
  iron_block: '铁块',
  soul_sand: '灵魂沙',
  pumpkin: '南瓜',
  emerald_block: '绿宝石块',
  hay_block: '干草捆',
  glowstone: '荧石',
  copper_block: '铜块',
  oak_wall_sign: '橡木告示牌',
};

const INSTRUMENT_KEYS = [
  'harp',
  'bass',
  'basedrum',
  'snare',
  'hat',
  'guitar',
  'flute',
  'bell',
  'chime',
  'xylophone',
  'iron_xylophone',
  'cow_bell',
  'didgeridoo',
  'bit',
  'banjo',
  'pling',
];

const INSTRUMENT_NAMES =
  '竖琴 贝斯 底鼓 小军鼓 踩镲 吉他 长笛 铃铛 风铃 木琴 铁木琴 牛铃 迪吉里杜管 方波 班卓琴 电子琴'.split(' ');

const BASE_BLOCK_KEYS =
  'dirt oak_planks stone sand glass white_wool clay gold_block packed_ice bone_block iron_block soul_sand pumpkin emerald_block hay_block glowstone'.split(
    ' ',
  );

const BASE_BLOCK_CN =
  '泥土 橡木板 石头 沙子 玻璃 白色羊毛 黏土块 金块 浮冰 骨块 铁块 灵魂沙 南瓜 绿宝石块 干草捆 荧石'.split(
    ' ',
  );

const PALETTE_COLORS = [
  '#c47d43',
  '#60917a',
  '#916354',
  '#b88267',
  '#8fa085',
  '#b45f4f',
  '#529c97',
  '#c5972f',
  '#5b8f84',
  '#ae8651',
  '#8e9291',
  '#885f4c',
  '#a15841',
  '#4d8b5d',
  '#a48f42',
  '#d78449',
];

const INST_META = {};

INSTRUMENT_KEYS.forEach((k, i) => {
  INST_META[k] = {
    name: INSTRUMENT_NAMES[i],
    color: PALETTE_COLORS[i],
    base: BASE_BLOCK_KEYS[i],
    baseName: BASE_BLOCK_CN[i],
  };
});

const { textures, textureDataUrls } = createTextures();

export {
  BASE_BLOCK_CN,
  BASE_BLOCK_KEYS,
  BLOCK_NAMES,
  INSTRUMENT_KEYS,
  INSTRUMENT_NAMES,
  INST_META,
  textureDataUrls,
  textures,
};

import { createTextures } from './textures.js';
import { INSTRUMENT_KEYS } from './samples.js';
import { INSTRUMENT_NAMES as INSTRUMENT_NAME_MAP, instrumentName } from '../instruments.js';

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

const BASE_BLOCK_KEYS =
  'dirt oak_planks stone sand glass white_wool clay gold_block packed_ice bone_block iron_block soul_sand pumpkin emerald_block hay_block glowstone'.split(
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
  const base = BASE_BLOCK_KEYS[i];
  INST_META[k] = {
    name: INSTRUMENT_NAME_MAP[k],
    color: PALETTE_COLORS[i],
    base,
    baseName: BLOCK_NAMES[base],
  };
});

const { textures, textureDataUrls } = createTextures();

export { BLOCK_NAMES, INSTRUMENT_KEYS, INST_META, instrumentName, textureDataUrls, textures };

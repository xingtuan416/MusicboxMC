import { describe, expect, it } from 'vitest';
import { walkStroke } from '../src/renderer/studio/eraser.js';

const view = { left: 34, top: 26, width: 100, height: 80, ox: 50, oy: 40, scale: 10 };

function cells(x: number, y: number, u: number, v: number, scale = view.scale) {
  const result: number[][] = [];
  walkStroke({ ...view, scale }, { x, y }, { x: u, y: v }, (i: number, j: number) => result.push([i, j]));
  return result;
}

describe('eraser strokes', () => {
  it('includes every crossed cell between sparse pointer events in both directions', () => {
    const line = [
      [-1, 0],
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
    ];
    expect(cells(48, 41, 83, 48)).toEqual(line);
    expect(cells(83, 48, 48, 41)).toEqual(line.reverse());
    expect(cells(59, 40, 59, 40)).toEqual([[0, 0]]);
  });

  it('skips tangent cells on diagonal corners and works below one pixel per block', () => {
    expect(cells(45, 35, 65, 55)).toEqual([
      [-1, -1],
      [0, 0],
      [1, 1],
    ]);
    expect(cells(50, 40, 50, 42, 0.5)).toEqual([
      [0, 0],
      [0, 1],
      [0, 2],
      [0, 3],
      [0, 4],
    ]);
  });

  it('excludes the ruler, axis and offscreen cells even with pointer capture', () => {
    expect(cells(-100, 25, 300, 25)).toEqual([]);
    expect(cells(20, 0, 30, 300)).toEqual([]);
    expect(cells(-100, 44, 300, 44).map(([x]) => x)).toEqual([-2, -1, 0, 1, 2, 3, 4]);
    expect(cells(59, 300, 59, -99).map(([, z]) => z)).toEqual([3, 2, 1, 0, -1, -2]);
  });
});

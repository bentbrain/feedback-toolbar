import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinPosition } from '../src/browser/host-pins.js';

const viewport = { left: 8, top: 8, right: 1272, bottom: 712, clipped: false };

function separated(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.abs(a.x - b.x) >= 36 || Math.abs(a.y - b.y) >= 36;
}

function inside(position: { x: number; y: number }, bounds: typeof viewport) {
  return (
    position.x >= bounds.left &&
    position.y >= bounds.top &&
    position.x + 32 <= bounds.right &&
    position.y + 32 <= bounds.bottom
  );
}

void test('a pin keeps its preferred position when it fits and nothing overlaps it', () => {
  assert.deepEqual(pinPosition({ x: 100, y: 100 }, viewport, []), { x: 100, y: 100 });
  // A pin exactly one slot away does not collide.
  assert.deepEqual(pinPosition({ x: 100, y: 100 }, viewport, [{ x: 136, y: 100 }]), {
    x: 100,
    y: 100,
  });
});

void test('colliding pins move to the nearest free slot, preferring the right side', () => {
  assert.deepEqual(pinPosition({ x: 100, y: 100 }, viewport, [{ x: 100, y: 100 }]), {
    x: 136,
    y: 100,
  });
  // Pins are 32px wide: touching pins also move, keeping a gap between controls.
  const touching = pinPosition({ x: 100, y: 100 }, viewport, [{ x: 132, y: 100 }]);
  assert.ok(touching);
  assert.notDeepEqual(touching, { x: 100, y: 100 });
  assert.ok(separated(touching, { x: 132, y: 100 }));
  // Partial overlap counts as a collision on both axes.
  const moved = pinPosition({ x: 100, y: 100 }, viewport, [{ x: 120, y: 90 }]);
  assert.ok(moved);
  assert.ok(separated(moved, { x: 120, y: 90 }));
});

void test('pins at the viewport edge search inward instead of leaving the visible area', () => {
  const edge = { x: viewport.right - 32, y: 100 };
  const position = pinPosition(edge, viewport, [edge]);
  assert.ok(position);
  assert.ok(inside(position, viewport));
  assert.ok(separated(position, edge));
  assert.ok(Math.abs(position.x - edge.x) <= 36 && Math.abs(position.y - edge.y) <= 36);
});

void test('separate anchors sharing a location all receive distinct visible pins', () => {
  // Overlapping elements (for example an SVG icon inside a button) share a preferred corner.
  const occupied: { x: number; y: number }[] = [];
  for (let index = 0; index < 12; index++) {
    const position = pinPosition({ x: 40, y: 40 }, viewport, occupied);
    assert.ok(position, `pin ${index} was hidden`);
    assert.ok(inside(position, viewport));
    for (const other of occupied) assert.ok(separated(position, other));
    occupied.push(position);
  }
});

void test('pins on clipped anchors stay within the visible clip and hide when it is full', () => {
  // A 70x34 scroll container fits exactly one pin per 36px column.
  const clip = { left: 200, top: 200, right: 270, bottom: 234, clipped: true };
  const first = pinPosition({ x: 200, y: 200 }, clip, []);
  assert.deepEqual(first, { x: 200, y: 200 });
  const second = pinPosition({ x: 200, y: 200 }, clip, [{ x: 200, y: 200 }]);
  assert.deepEqual(second, { x: 236, y: 200 });
  assert.equal(
    pinPosition({ x: 200, y: 200 }, clip, [
      { x: 200, y: 200 },
      { x: 236, y: 200 },
    ]),
    null,
  );
  // A preferred position outside the clip is never returned as-is.
  const outside = pinPosition({ x: 180, y: 200 }, clip, []);
  assert.ok(outside === null || inside(outside, clip));
});

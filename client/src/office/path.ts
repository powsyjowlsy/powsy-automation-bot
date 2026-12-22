// Shortest path on the tile grid: breadth-first, 4 directions, always tried in the same order.
import { isWalkable, type OfficeMap, type Tile } from "./map";

const STEPS: readonly Tile[] = [
  { x: 0, y: -1 }, // north
  { x: 1, y: 0 }, // east
  { x: 0, y: 1 }, // south
  { x: -1, y: 0 }, // west
];

/** The tiles after `from` up to and including `to`; empty when already there or unreachable. */
export function findPath(map: OfficeMap, from: Tile, to: Tile): readonly Tile[] {
  const key = (t: Tile): number => t.y * map.cols + t.x;
  const goal = key(to);
  if (key(from) === goal || !isWalkable(to, map)) return [];
  const cameFrom = new Map<number, Tile>([[key(from), from]]);
  const queue: Tile[] = [from];
  // The queue grows while it is walked, which for..of follows.
  for (const tile of queue) {
    for (const step of STEPS) {
      const near = { x: tile.x + step.x, y: tile.y + step.y };
      if (!isWalkable(near, map) || cameFrom.has(key(near))) continue;
      cameFrom.set(key(near), tile);
      if (key(near) !== goal) {
        queue.push(near);
        continue;
      }
      const path: Tile[] = [];
      for (let at: Tile | undefined = near; at !== undefined && key(at) !== key(from); at = cameFrom.get(key(at))) path.push(at);
      return path.reverse();
    }
  }
  return [];
}

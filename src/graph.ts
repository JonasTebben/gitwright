// Lane layout for the commit graph. Commits must arrive children-before-parents (git log --date-order).
// Each row gets: node column `c`, colour `k`, width `w` (lanes) and line segments `l` as flat
// [x1, y1, x2, y2, colour]* tuples where y is 0 (top), 1 (middle) or 2 (bottom) of the row.

export interface GraphRow { c: number; k: number; w: number; l: number[] }
export interface GraphState { lanes: ({ h: string; k: number } | null)[]; next: number }

export const newGraph = (): GraphState => ({ lanes: [], next: 0 });

export function layout(commits: { h: string; p: string[] }[], st: GraphState): GraphRow[] {
  return commits.map(({ h, p }) => {
    const lanes = st.lanes;
    const before = lanes.slice();
    const l: number[] = [];
    let c = lanes.findIndex(x => x?.h === h);
    const k = c >= 0 ? lanes[c]!.k : st.next++;
    if (c < 0) c = free(lanes, before, -1);

    before.forEach((x, i) => {
      if (!x) return;
      if (x.h === h) { l.push(i, 0, c, 1, x.k); lanes[i] = null; } // children converge into this node
      else l.push(i, 0, i, 2, x.k); // lane passes straight through
    });

    p.forEach((ph, j) => {
      let t = lanes.findIndex(x => x?.h === ph);
      if (j === 0 && t > c) {
        // The parent already has a lane further right: bend that lane in here so the first-parent line stays straight.
        for (let s = 0; s < l.length; s += 5) if (l[s] === t && l[s + 1] === 0 && l[s + 3] === 2) l[s + 2] = c;
        lanes[t] = null;
        lanes[c] = { h: ph, k };
        t = c;
      }
      if (t < 0) {
        t = j === 0 ? c : free(lanes, before, c);
        lanes[t] = { h: ph, k: j === 0 ? k : st.next++ };
      }
      l.push(c, 1, t, 2, j === 0 ? k : lanes[t]!.k);
    });

    const w = Math.max(before.length, lanes.length, c + 1);
    while (lanes.length && !lanes[lanes.length - 1]) lanes.pop();
    return { c, k, w, l };
  });
}

// A slot that is empty above and below this row, so new lines never cross a lane that just ended.
function free(lanes: GraphState['lanes'], before: GraphState['lanes'], not: number): number {
  for (let i = 0; i < lanes.length; i++) if (!lanes[i] && !before[i] && i !== not) return i;
  return Math.max(lanes.length, not + 1);
}

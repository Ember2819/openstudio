// Pure menu data for "route to mixer" pickers — no DOM here, covered by test/routemenu.test.mjs.

/** Inserts per submenu: small enough to scan in one glance, few enough to click through quickly. */
export const ROUTE_GROUP = 16;

const trackLabel = (i, name) => (i === 0 || /^Insert \d+$/.test(name) ? name : `${i} · ${name}`);

/**
 * Menu items letting a channel be routed directly to any mixer track.
 * names[i] is the display name of track i (0 = Master, 1..N inserts), current is
 * the track the channel is routed to, and onPick(i) receives the chosen track.
 * The inserts are tiled into submenus of ROUTE_GROUP items so the whole list
 * stays navigable no matter how many inserts the project offers.
 */
export function mixerRouteItems(names, current, onPick) {
  const items = [{ label: trackLabel(0, names[0]), checked: current === 0, action: () => onPick(0) }];
  const last = names.length - 1;
  for (let start = 1; start <= last; start += ROUTE_GROUP) {
    const s = start;
    const e = Math.min(start + ROUTE_GROUP - 1, last);
    items.push({
      label: `Inserts ${s}–${e}`,
      checked: current >= s && current <= e,
      submenu: () => Array.from({ length: e - s + 1 }, (_, k) => {
        const i = s + k;
        return { label: trackLabel(i, names[i]), checked: current === i, action: () => onPick(i) };
      }),
    });
  }
  return items;
}

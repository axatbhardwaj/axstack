export function average(points) {
  return points.reduce((sum, point) => sum + point.fraction, 0) / points.length;
}

export function percent(fraction) {
  return fraction === 1 ? 100 : Math.min(99, Math.round(100 * fraction));
}

export function measure(point) {
  if (typeof point.done !== 'boolean') throw new Error('Invalid checkpoint');
  const children = point.children.map(measure);
  const fraction = children.length ? average(children) : Number(point.done);
  return { point, fraction, children };
}

export function groups(points) {
  const areas = new Map();
  for (const item of points) {
    const area = item.point.area;
    if (!area) continue;
    if (typeof area !== 'string') throw new Error('Invalid area');
    if (!areas.has(area)) areas.set(area, []);
    areas.get(area).push(item);
  }
  const mine = points.filter(({ point }) => point.mine === true);
  const groups = areas.size || mine.length ? [['Mine', mine], ...areas] : [];
  return [...groups, ['End to end', points]];
}

export function uniqueTickets(tickets) {
  const distinct = new Map();
  for (const ticket of tickets) {
    const key = typeof ticket.id === 'string' && ticket.id.trim() ? ticket.id : Symbol();
    distinct.set(key, ticket);
  }
  return [...distinct.values()];
}

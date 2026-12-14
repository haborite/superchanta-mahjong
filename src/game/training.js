'use strict';

// Translate the engine's grouped options into complete wire messages. Each
// candidate is concrete, including the physical IDs of the claimed tiles.
function legalActions(a) {
  if (!a || a.auto) return [];
  if (a.kind === 'result') return [{ type: 'result_ready' }];
  if (a.kind === 'claim') {
    const choices = [{ type: 'pass' }];
    if (a.ron) choices.push({ type: 'ron' });
    for (const type of ['chi', 'pon', 'minkan']) {
      for (const tileIds of a[type] || []) choices.push({ type, tileIds });
    }
    return choices;
  }
  const choices = [];
  if (a.tsumo) choices.push({ type: 'tsumo' });
  if (a.kyuushu) choices.push({ type: 'kyuushu' });
  for (const kind of a.ankan) choices.push({ type: 'ankan', kind });
  for (const tileId of a.kakan) choices.push({ type: 'kakan', tileId });
  for (const tileId of a.discardable) {
    for (const shield of a.shield ? [false, true] : [false]) {
      choices.push({ type: 'discard', tileId, shield });
      if (a.riichiDiscards.includes(tileId)) {
        for (const open of [false, true]) choices.push({ type: 'discard', tileId, shield, riichi: true, open });
      }
    }
  }
  return choices;
}

module.exports = { legalActions };

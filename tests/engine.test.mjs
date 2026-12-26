// BotArena engine tests — run with: node tests/engine.test.mjs
// Uses only the Node standard library (node:test + node:assert).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const E = require('../game/engine.js');

test('order generation: 30 orders, size 1-5, ceiling 8-28', () => {
  for (const seed of ['arena-001', 'x', 'league-7', 'another seed']) {
    const orders = E.generateOrders(seed);
    assert.equal(orders.length, 30);
    for (const o of orders) {
      assert.ok(Number.isInteger(o.size) && o.size >= 1 && o.size <= 5, `size ${o.size}`);
      assert.ok(Number.isInteger(o.ceiling) && o.ceiling >= 8 && o.ceiling <= 28, `ceiling ${o.ceiling}`);
    }
  }
});

test('determinism: same seed + same bots => identical log and hash', () => {
  const a = E.runDuel('taktik-v2', 'zufall-fix', 'arena-001');
  const b = E.runDuel('taktik-v2', 'zufall-fix', 'arena-001');
  assert.deepEqual(a, b);
  assert.equal(a.hash, b.hash);
  assert.equal(E.shortHash(a).length, 10);
  const c = E.runDuel('taktik-v2', 'zufall-fix', 'arena-002');
  assert.notEqual(a.hash, c.hash);
});

test('duel structure: two legs, seats swapped, same orders', () => {
  const log = E.runDuel('sprint', 'marge', 'structure-1');
  assert.equal(log.legs.length, 2);
  assert.equal(log.legs[0].seatA, 'sprint');
  assert.equal(log.legs[0].seatB, 'marge');
  assert.equal(log.legs[1].seatA, 'marge'); // swapped
  assert.equal(log.legs[1].seatB, 'sprint');
  for (const leg of log.legs) {
    assert.equal(leg.entries.length, 30);
    leg.entries.forEach((entry, i) => {
      assert.equal(entry.size, log.orders[i].size);
      assert.equal(entry.ceiling, log.orders[i].ceiling);
      assert.equal(entry.cost, 3 * entry.size);
    });
  }
  // Totals are per bot across both legs.
  assert.equal(log.totals.A, log.legs[0].score.A + log.legs[1].score.B);
  assert.equal(log.totals.B, log.legs[0].score.B + log.legs[1].score.A);
  if (log.totals.A === log.totals.B) {
    assert.equal(log.draw, true);
    assert.equal(log.winner, null);
  } else {
    assert.equal(log.winner, log.totals.A > log.totals.B ? 'sprint' : 'marge');
  }
});

test('bid validation rules', () => {
  const order = { size: 2, ceiling: 20 }; // cost 6
  assert.deepEqual(E.validateBid(null, order, 24), { bid: null, valid: false, reason: 'pass' });
  assert.equal(E.validateBid(6, order, 24).reason, 'at-or-below-cost'); // must be above cost
  assert.equal(E.validateBid(5, order, 24).reason, 'at-or-below-cost');
  assert.equal(E.validateBid(21, order, 24).reason, 'above-ceiling');
  assert.equal(E.validateBid(7.5, order, 24).reason, 'not-an-integer');
  assert.equal(E.validateBid('9', order, 24).reason, 'not-an-integer');
  assert.equal(E.validateBid(10, order, 1).reason, 'insufficient-capacity');
  assert.deepEqual(E.validateBid(7, order, 24), { bid: 7, valid: true, reason: 'valid' });
  assert.deepEqual(E.validateBid(20, order, 24), { bid: 20, valid: true, reason: 'valid' });
});

test('resolution: lowest valid bid wins, seat A breaks ties', () => {
  const v = (bid) => ({ bid, valid: true, reason: 'valid' });
  const pass = { bid: null, valid: false, reason: 'pass' };
  assert.deepEqual(E.resolveOrder(v(9), v(12)), { winnerSeat: 'A', tieBreak: false });
  assert.deepEqual(E.resolveOrder(v(12), v(9)), { winnerSeat: 'B', tieBreak: false });
  assert.deepEqual(E.resolveOrder(v(10), v(10)), { winnerSeat: 'A', tieBreak: true });
  assert.deepEqual(E.resolveOrder(pass, v(10)), { winnerSeat: 'B', tieBreak: false });
  assert.deepEqual(E.resolveOrder(v(10), pass), { winnerSeat: 'A', tieBreak: false });
  assert.deepEqual(E.resolveOrder(pass, pass), { winnerSeat: null, tieBreak: false });
});

test('capacity never negative, scores and profit consistent (all bot pairs)', () => {
  const ids = E.BOTS.map((b) => b.id);
  assert.ok(ids.length >= 5, 'at least five built-in bots');
  for (const a of ids) {
    for (const b of ids) {
      if (a === b) continue;
      const log = E.runDuel(a, b, 'consistency-1');
      for (const leg of log.legs) {
        let cap = { A: 24, B: 24 };
        let score = { A: 0, B: 0 };
        for (const entry of leg.entries) {
          if (entry.winnerSeat) {
            const w = entry.winnerSeat;
            assert.ok(entry.bids[w].valid, 'winner bid must be valid');
            assert.equal(entry.profit, entry.bids[w].bid - entry.cost);
            assert.ok(entry.profit > 0, 'profit is positive for a valid bid');
            cap[w] -= entry.size;
            score[w] += entry.profit;
          } else {
            assert.equal(entry.profit, 0);
            assert.ok(!entry.bids.A.valid && !entry.bids.B.valid);
          }
          assert.deepEqual(entry.capacityAfter, cap);
          assert.deepEqual(entry.scoreAfter, score);
          assert.ok(cap.A >= 0 && cap.B >= 0, 'capacity never negative');
        }
        assert.deepEqual(leg.score, score);
        assert.deepEqual(leg.capacityLeft, cap);
      }
    }
  }
});

test('bots only see visible state (sealed bids)', () => {
  // Every built-in bot must decide from the documented state fields alone;
  // feeding a frozen minimal state must not throw.
  const state = Object.freeze({
    orderIndex: 0, ordersLeft: 30, size: 3, ceiling: 20, cost: 9,
    capacity: 24, score: 0, leg: 1, seat: 'A',
  });
  for (const bot of E.BOTS) {
    const bid = bot.bid(state, E.rngFromString('test'));
    assert.ok(bid === null || Number.isInteger(bid), `${bot.id} returned ${bid}`);
    if (bid !== null) assert.ok(bid > 9 && bid <= 20, `${bot.id} bid ${bid} in range`);
  }
});

test('leaderboard totals are consistent', () => {
  const seeds = Array.from({ length: 20 }, (_, i) => 'league-' + (i + 1));
  const rr = E.roundRobin(seeds);
  const n = E.BOTS.length;
  const duelsPerBot = (n - 1) * 2 * seeds.length; // each pair, both seat orders
  let totalWins = 0, totalDraws = 0, totalLosses = 0, totalPoints = 0;
  for (const row of rr.rows) {
    assert.equal(row.played, duelsPerBot);
    assert.equal(row.wins + row.draws + row.losses, row.played);
    assert.equal(row.points, 3 * row.wins + row.draws);
    assert.ok(Math.abs(row.avgScore - row.scoreFor / row.played) < 1e-9);
    totalWins += row.wins; totalDraws += row.draws;
    totalLosses += row.losses; totalPoints += row.points;
  }
  assert.equal(totalWins, totalLosses, 'every win is someone else\'s loss');
  assert.equal(totalDraws % 2, 0, 'draws come in pairs');
  const totalDuels = (n * (n - 1) / 2) * 2 * seeds.length;
  assert.equal(totalWins + totalDraws / 2, totalDuels);
  assert.equal(totalPoints, 3 * totalWins + totalDraws);
  // Sorted by points desc.
  for (let i = 1; i < rr.rows.length; i++) {
    assert.ok(rr.rows[i - 1].points >= rr.rows[i].points);
  }
});

test('version comparison: identical versions change nothing', () => {
  const seeds = ['compare-1', 'compare-2', 'compare-3'];
  const same = E.compareVersions('taktik-v1', 'taktik-v1', ['sprint', 'marge', 'sparer'], seeds);
  assert.equal(same.changedOrders.length, 0);
  assert.equal(same.summaryX.wins, same.summaryY.wins);
  assert.equal(same.totalOrdersCompared, 3 * 3 * 60);

  const diff = E.compareVersions('taktik-v1', 'taktik-v2', ['sprint', 'marge', 'zufall-fix'],
    Array.from({ length: 10 }, (_, i) => 'compare-' + (i + 1)));
  assert.ok(diff.changedOrders.length > 0, 'v1 vs v2 must differ somewhere');
  for (const c of diff.changedOrders) {
    assert.ok(c.x.result !== c.y.result || c.x.profit !== c.y.profit);
  }
});

test('export/import validation: hash check and replay check', () => {
  const log = E.runDuel('taktik-v1', 'sparer', 'export-1');
  const roundTripped = JSON.parse(JSON.stringify(log));
  assert.deepEqual(E.validateDuelLog(roundTripped),
    { ok: true, errors: [], hashOk: true, replayOk: true });

  const tampered = JSON.parse(JSON.stringify(log));
  tampered.totals.A += 1;
  const bad = E.validateDuelLog(tampered);
  assert.equal(bad.ok, false);
  assert.equal(bad.hashOk, false);

  assert.equal(E.validateDuelLog(null).ok, false);
  assert.equal(E.validateDuelLog({ app: 'BotArena' }).ok, false);
  const unknownBot = JSON.parse(JSON.stringify(log));
  unknownBot.botA = 'no-such-bot';
  assert.equal(E.validateDuelLog(unknownBot).ok, false);
});

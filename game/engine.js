/*
 * BotArena engine — sealed-bid delivery-order duels.
 *
 * Bot interface: a bot is { id, name, bid(visibleState, rng) }. bid()
 * receives ONLY the visible state (order size/ceiling/cost, own remaining
 * capacity and score, leg, seat — never the opponent's bid) and returns
 * an integer bid, or null to pass.
 * Duel-log JSON export/import: exportDuelLogJson(log) -> JSON string;
 * importDuelLogJson(text) -> { ok, log, errors } (parses, validates the
 * structure, recomputes the log hash, replays seed + bots to verify).
 *
 * Pure, deterministic, dependency-free. The same file runs in the browser
 * (classic <script>, exposes window.BotArena) and in Node (CommonJS export
 * guard at the bottom), so the UI, the leaderboard and the tests all share
 * one implementation.
 *
 * Rules (first discipline):
 *   - A duel is exactly 30 delivery orders, played twice (two legs) with the
 *     seats swapped. Each leg starts fresh: 24 capacity units per bot.
 *   - Each order needs 1–5 capacity units and has a price ceiling of 8–28.
 *   - Both bots see the order size, the ceiling and their own remaining
 *     capacity, then submit one hidden integer bid, or pass.
 *   - A bid is valid only if it is strictly above the bot's cost
 *     (3 points per capacity unit), not above the ceiling, and the bot has
 *     enough capacity left.
 *   - The lowest valid bid wins. On equal bids the fixed seat priority
 *     decides: seat A wins ties. In leg 1 bot A sits in seat A; in leg 2 the
 *     seats are swapped, so bot B holds seat A (and tie priority) there.
 *   - The winner spends the capacity and earns (bid − cost) points.
 *   - Higher combined score over both legs wins the duel; equal is a draw.
 *
 * Determinism: the order sequence is generated from the seed with a seeded
 * PRNG (mulberry32 over a string hash). Bots are deterministic; the one
 * pseudo-random bot receives a PRNG seeded from the duel seed, its own id
 * and the leg, so the same seed + same two bots always produce exactly the
 * same duel log (and therefore the same log hash).
 */
(function (global) {
  'use strict';

  var ORDERS_PER_DUEL = 30;
  var START_CAPACITY = 24;
  var COST_PER_UNIT = 3;
  var MIN_CEILING = 8;
  var MAX_CEILING = 28;

  /* ------------------------------------------------------------------ */
  /* Seeded PRNG                                                         */
  /* ------------------------------------------------------------------ */

  // xmur3-style string hash -> 32-bit seed for mulberry32.
  function hashString(str) {
    var h = 1779033703 ^ str.length;
    for (var i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  }

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function rngFromString(str) {
    return mulberry32(hashString(String(str)));
  }

  // cyrb53 — small, stable string hash used for the duel-log fingerprint.
  function cyrb53(str, seed) {
    var h1 = 0xdeadbeef ^ (seed || 0);
    var h2 = 0x41c6ce57 ^ (seed || 0);
    for (var i = 0, ch; i < str.length; i++) {
      ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
  }

  function logHash(logWithoutHash) {
    var canonical = JSON.stringify(logWithoutHash);
    var hex = cyrb53(canonical, 0).toString(16);
    while (hex.length < 14) hex = '0' + hex;
    return hex;
  }

  function shortHash(log) {
    return String(log.hash || '').slice(0, 10);
  }

  /* ------------------------------------------------------------------ */
  /* Order generation                                                    */
  /* ------------------------------------------------------------------ */

  /*
   * 30 orders from the seed. Size is uniform 1–5. The ceiling is uniform in
   * [max(8, cost+1), 28] for most orders so they are biddable; roughly one
   * order in eight is deliberately tight (ceiling at or below cost, still
   * within 8–28) so passing is sometimes the only correct move.
   */
  function generateOrders(seed) {
    var rng = rngFromString('orders:' + seed);
    var orders = [];
    for (var i = 0; i < ORDERS_PER_DUEL; i++) {
      var size = 1 + Math.floor(rng() * 5);
      var cost = COST_PER_UNIT * size;
      var ceiling;
      if (rng() < 0.12 && cost >= MIN_CEILING) {
        // Tight order: ceiling between 8 and cost inclusive — no valid bid
        // exists (a bid must be strictly above cost).
        ceiling = MIN_CEILING + Math.floor(rng() * (cost - MIN_CEILING + 1));
      } else if (rng() < 0.3) {
        // Generous order: ceiling anywhere up to 28.
        var lo = Math.max(MIN_CEILING, cost + 1);
        ceiling = lo + Math.floor(rng() * (MAX_CEILING - lo + 1));
      } else {
        // Typical order: ceiling a few points above cost, scaled by size.
        var headroom = 1 + Math.floor(rng() * (4 + 2 * size));
        ceiling = Math.min(MAX_CEILING, Math.max(MIN_CEILING, cost + headroom));
      }
      orders.push({ size: size, ceiling: ceiling });
    }
    return orders;
  }

  /* ------------------------------------------------------------------ */
  /* Built-in bots                                                       */
  /* ------------------------------------------------------------------ */
  /*
   * Bot interface: bid(state, rng) -> integer bid | null (pass).
   *
   * `state` contains ONLY what the bot may see under sealed bids:
   *   { orderIndex, ordersLeft (including this order), size, ceiling, cost,
   *     capacity (own remaining), score (own score this leg), leg, seat }
   * It never contains the opponent's bid, capacity or score.
   * `rng` is a seeded PRNG (deterministic per duel/bot/leg) for bots that
   * want pseudo-random play; deterministic bots may ignore it.
   */

  function clampBid(bid, state) {
    if (bid > state.ceiling) bid = state.ceiling;
    if (bid <= state.cost) return null;
    return bid;
  }

  var BOTS = [
    {
      id: 'sprint',
      name: 'Sprint',
      family: 'Sprint',
      version: '1.0',
      tagline: 'Bids the minimum legal price to win volume.',
      description:
        'Always bids cost + 1 whenever it has capacity. Wins almost every ' +
        'contested order but earns a single point each time and burns its ' +
        '24 capacity units early.',
      bid: function (state) {
        if (state.size > state.capacity) return null;
        return clampBid(state.cost + 1, state);
      },
    },
    {
      id: 'marge',
      name: 'Marge',
      family: 'Marge',
      version: '1.0',
      tagline: 'Bids for margin, passes on thin orders.',
      description:
        'Targets 3 points of profit per capacity unit and passes when the ' +
        'ceiling cannot pay at least 2 per unit. Earns well per win but ' +
        'loses volume to aggressive bidders.',
      bid: function (state) {
        if (state.size > state.capacity) return null;
        var headroom = state.ceiling - state.cost;
        if (headroom < 2 * state.size) return null;
        return clampBid(state.cost + 3 * state.size, state);
      },
    },
    {
      id: 'taktik-v1',
      name: 'Taktik v1',
      family: 'Taktik',
      version: '1',
      tagline: 'Adapts its margin to remaining capacity and orders left.',
      description:
        'Compares remaining capacity with the orders still to come. When ' +
        'capacity is plentiful it bids close to cost; when capacity is ' +
        'scarce it demands more profit per unit and passes on thin orders.',
      bid: function (state) {
        if (state.size > state.capacity) return null;
        var headroom = state.ceiling - state.cost;
        if (headroom < 1) return null;
        // Capacity per remaining order: ~0.8 is the break-even pace
        // (24 units over 30 orders).
        var pace = state.capacity / state.ordersLeft;
        var marginPerUnit;
        if (pace >= 1.2) marginPerUnit = 1.1;       // plenty: chase volume
        else if (pace >= 0.8) marginPerUnit = 1.5;  // on pace
        else if (pace >= 0.5) marginPerUnit = 2.1;  // scarce: be picky
        else marginPerUnit = 2.9;                   // very scarce
        var wanted = Math.ceil(marginPerUnit * state.size);
        if (headroom < wanted) {
          // Only take a thinner order if capacity would otherwise idle.
          if (pace >= 1.2) return clampBid(state.cost + 1, state);
          return null;
        }
        return clampBid(state.cost + wanted, state);
      },
    },
    {
      id: 'taktik-v2',
      name: 'Taktik v2',
      family: 'Taktik',
      version: '2',
      tagline: 'Taktik v1 plus endgame spend-down and size preference.',
      description:
        'Everything v1 does, plus: it discounts small orders (better profit ' +
        'density, keeps options open), charges more for large orders, and ' +
        'in the endgame spends leftover capacity near cost instead of ' +
        'letting it expire worthless.',
      bid: function (state) {
        if (state.size > state.capacity) return null;
        var headroom = state.ceiling - state.cost;
        if (headroom < 1) return null;
        var pace = state.capacity / state.ordersLeft;
        // Endgame: capacity that cannot plausibly be spent later is free.
        var maxSpendableLater = 5 * (state.ordersLeft - 1);
        if (state.capacity - state.size > maxSpendableLater || state.ordersLeft <= 2) {
          return clampBid(state.cost + 2, state);
        }
        var marginPerUnit;
        if (pace >= 1.2) marginPerUnit = 1.1;
        else if (pace >= 0.8) marginPerUnit = 1.5;
        else if (pace >= 0.5) marginPerUnit = 2.1;
        else marginPerUnit = 2.9;
        // Size preference: small orders are flexible, large ones lock up
        // capacity, so price that in.
        if (state.size <= 2) marginPerUnit *= 0.8;
        else if (state.size >= 4) marginPerUnit *= 1.15;
        var wanted = Math.max(1, Math.ceil(marginPerUnit * state.size));
        if (headroom < wanted) {
          if (pace >= 1.2) return clampBid(state.cost + 1, state);
          return null;
        }
        return clampBid(state.cost + wanted, state);
      },
    },
    {
      id: 'sparer',
      name: 'Sparer',
      family: 'Sparer',
      version: '1.0',
      tagline: 'Only plays orders that pay at least 2 per unit.',
      description:
        'The saver: bids cost + 2 per unit and passes on everything else. ' +
        'Often finishes with capacity unspent, but every win is profitable.',
      bid: function (state) {
        if (state.size > state.capacity) return null;
        var bid = state.cost + 2 * state.size;
        if (bid > state.ceiling) return null;
        return bid;
      },
    },
    {
      id: 'zufall-fix',
      name: 'Zufall-fix',
      family: 'Zufall-fix',
      version: '1.0',
      tagline: 'Seeded pseudo-random bids — same seed, same play.',
      description:
        'Passes about 15% of the time, otherwise bids uniformly between ' +
        'cost + 1 and the ceiling. Its randomness comes from the duel seed, ' +
        'so replays reproduce it exactly.',
      bid: function (state, rng) {
        if (state.size > state.capacity) return null;
        if (state.ceiling <= state.cost) return null;
        if (rng() < 0.15) return null;
        var span = state.ceiling - state.cost; // bids cost+1 .. ceiling
        return state.cost + 1 + Math.floor(rng() * span);
      },
    },
  ];

  function botById(id) {
    for (var i = 0; i < BOTS.length; i++) if (BOTS[i].id === id) return BOTS[i];
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* Bid validation and resolution                                       */
  /* ------------------------------------------------------------------ */

  // Returns { bid, valid, reason } — bid is null for a pass.
  function validateBid(rawBid, order, capacity) {
    var cost = COST_PER_UNIT * order.size;
    if (rawBid === null || rawBid === undefined) {
      return { bid: null, valid: false, reason: 'pass' };
    }
    if (typeof rawBid !== 'number' || !isFinite(rawBid) || Math.floor(rawBid) !== rawBid) {
      return { bid: rawBid, valid: false, reason: 'not-an-integer' };
    }
    if (order.size > capacity) {
      return { bid: rawBid, valid: false, reason: 'insufficient-capacity' };
    }
    if (rawBid <= cost) {
      return { bid: rawBid, valid: false, reason: 'at-or-below-cost' };
    }
    if (rawBid > order.ceiling) {
      return { bid: rawBid, valid: false, reason: 'above-ceiling' };
    }
    return { bid: rawBid, valid: true, reason: 'valid' };
  }

  function reasonText(reason, order) {
    var cost = COST_PER_UNIT * order.size;
    switch (reason) {
      case 'pass': return 'passed';
      case 'not-an-integer': return 'invalid: not an integer bid';
      case 'insufficient-capacity': return 'invalid: not enough capacity left for size ' + order.size;
      case 'at-or-below-cost': return 'invalid: bid must be above cost ' + cost;
      case 'above-ceiling': return 'invalid: bid above ceiling ' + order.ceiling;
      default: return reason;
    }
  }

  /*
   * Resolve one order. seatA/seatB are the validated bids of the bots in
   * seat A and seat B. Returns { winnerSeat: 'A'|'B'|null, tieBreak: bool }.
   * Seat A holds the fixed tie priority.
   */
  function resolveOrder(seatA, seatB) {
    if (seatA.valid && seatB.valid) {
      if (seatA.bid < seatB.bid) return { winnerSeat: 'A', tieBreak: false };
      if (seatB.bid < seatA.bid) return { winnerSeat: 'B', tieBreak: false };
      return { winnerSeat: 'A', tieBreak: true };
    }
    if (seatA.valid) return { winnerSeat: 'A', tieBreak: false };
    if (seatB.valid) return { winnerSeat: 'B', tieBreak: false };
    return { winnerSeat: null, tieBreak: false };
  }

  function explainEntry(entry, nameOf) {
    var a = entry.bids.A, b = entry.bids.B;
    var order = { size: entry.size, ceiling: entry.ceiling };
    function describe(seat, v) {
      if (v.bid === null) return nameOf(seat) + ' (seat ' + seat + ') passed';
      return nameOf(seat) + ' (seat ' + seat + ') bid ' + v.bid +
        (v.valid ? '' : ' — ' + reasonText(v.reason, order));
    }
    var parts = [describe('A', a), describe('B', b)];
    if (!entry.winnerSeat) {
      parts.push('No valid bid, so the order is unfilled and nobody spends capacity.');
    } else {
      var winner = entry.winnerSeat;
      var loser = winner === 'A' ? 'B' : 'A';
      var wv = entry.bids[winner], lv = entry.bids[loser];
      var why;
      if (entry.tieBreak) {
        why = 'equal bids, and seat A holds the fixed tie priority';
      } else if (!lv.valid) {
        why = nameOf(loser) + ' had no valid bid';
      } else {
        why = wv.bid + ' is the lower valid bid';
      }
      parts.push(
        nameOf(winner) + ' wins because ' + why + ', spends ' + entry.size +
        ' capacity and earns ' + wv.bid + ' − ' + entry.cost + ' = ' +
        entry.profit + ' points.'
      );
    }
    return parts.join('. ');
  }

  /* ------------------------------------------------------------------ */
  /* Running a duel                                                      */
  /* ------------------------------------------------------------------ */

  function runLeg(legNumber, seatABot, seatBBot, orders, seed) {
    var capacity = { A: START_CAPACITY, B: START_CAPACITY };
    var score = { A: 0, B: 0 };
    var rngs = {
      A: rngFromString('bot:' + seed + ':' + seatABot.id + ':leg' + legNumber),
      B: rngFromString('bot:' + seed + ':' + seatBBot.id + ':leg' + legNumber),
    };
    var bots = { A: seatABot, B: seatBBot };
    var entries = [];

    for (var i = 0; i < orders.length; i++) {
      var order = orders[i];
      var cost = COST_PER_UNIT * order.size;
      var raw = {};
      ['A', 'B'].forEach(function (seat) {
        var state = {
          orderIndex: i,
          ordersLeft: orders.length - i,
          size: order.size,
          ceiling: order.ceiling,
          cost: cost,
          capacity: capacity[seat],
          score: score[seat],
          leg: legNumber,
          seat: seat,
        };
        raw[seat] = bots[seat].bid(state, rngs[seat]);
      });
      var validated = {
        A: validateBid(raw.A, order, capacity.A),
        B: validateBid(raw.B, order, capacity.B),
      };
      var resolved = resolveOrder(validated.A, validated.B);
      var profit = 0;
      if (resolved.winnerSeat) {
        profit = validated[resolved.winnerSeat].bid - cost;
        capacity[resolved.winnerSeat] -= order.size;
        score[resolved.winnerSeat] += profit;
      }
      entries.push({
        index: i,
        size: order.size,
        ceiling: order.ceiling,
        cost: cost,
        bids: validated,
        winnerSeat: resolved.winnerSeat,
        winnerBot: resolved.winnerSeat ? bots[resolved.winnerSeat].id : null,
        tieBreak: resolved.tieBreak,
        profit: profit,
        capacityAfter: { A: capacity.A, B: capacity.B },
        scoreAfter: { A: score.A, B: score.B },
      });
    }

    return {
      leg: legNumber,
      seatA: seatABot.id,
      seatB: seatBBot.id,
      entries: entries,
      score: { A: score.A, B: score.B },
      capacityLeft: { A: capacity.A, B: capacity.B },
    };
  }

  /*
   * Run a full duel: leg 1 with botA in seat A, leg 2 with seats swapped,
   * same 30 orders. Returns the complete, self-describing duel log.
   */
  function runDuel(botAId, botBId, seed) {
    var botA = botById(botAId);
    var botB = botById(botBId);
    if (!botA) throw new Error('Unknown bot: ' + botAId);
    if (!botB) throw new Error('Unknown bot: ' + botBId);
    seed = String(seed);
    var orders = generateOrders(seed);
    var leg1 = runLeg(1, botA, botB, orders, seed);
    var leg2 = runLeg(2, botB, botA, orders, seed); // seats swapped
    // Totals are reported per bot (not per seat).
    var totals = {
      A: leg1.score.A + leg2.score.B,
      B: leg1.score.B + leg2.score.A,
    };
    var winner = totals.A > totals.B ? botA.id : totals.B > totals.A ? botB.id : null;
    var log = {
      app: 'BotArena',
      version: 1,
      discipline: 'sealed-bid-delivery-orders',
      seed: seed,
      botA: botA.id,
      botB: botB.id,
      orders: orders,
      legs: [leg1, leg2],
      totals: totals,
      winner: winner,
      draw: winner === null,
    };
    log.hash = logHash(log);
    return log;
  }

  /* ------------------------------------------------------------------ */
  /* Log validation (import)                                             */
  /* ------------------------------------------------------------------ */

  function validateDuelLog(obj) {
    var errors = [];
    if (!obj || typeof obj !== 'object') return { ok: false, errors: ['Not a JSON object.'] };
    if (obj.app !== 'BotArena') errors.push('Missing "app": "BotArena".');
    if (typeof obj.seed !== 'string') errors.push('Missing string "seed".');
    if (!botById(obj.botA)) errors.push('Unknown botA: ' + obj.botA);
    if (!botById(obj.botB)) errors.push('Unknown botB: ' + obj.botB);
    if (!Array.isArray(obj.orders) || obj.orders.length !== ORDERS_PER_DUEL) {
      errors.push('Expected exactly ' + ORDERS_PER_DUEL + ' orders.');
    }
    if (!Array.isArray(obj.legs) || obj.legs.length !== 2) {
      errors.push('Expected exactly 2 legs.');
    } else {
      obj.legs.forEach(function (leg, li) {
        if (!leg || !Array.isArray(leg.entries) || leg.entries.length !== ORDERS_PER_DUEL) {
          errors.push('Leg ' + (li + 1) + ' must have ' + ORDERS_PER_DUEL + ' entries.');
        }
      });
    }
    if (errors.length) return { ok: false, errors: errors };

    // Hash check: recompute over the log without its hash field.
    var copy = {};
    Object.keys(obj).forEach(function (k) { if (k !== 'hash') copy[k] = obj[k]; });
    var recomputed = logHash(copy);
    var hashOk = obj.hash === recomputed;
    if (!hashOk) {
      errors.push('Hash mismatch: log claims ' + obj.hash + ', recomputed ' + recomputed + '.');
    }
    // Strongest check: replaying seed + bots must reproduce the log exactly.
    var replayed = runDuel(obj.botA, obj.botB, obj.seed);
    var replayOk = replayed.hash === obj.hash;
    if (!replayOk) {
      errors.push('Replay check failed: seed + bots reproduce hash ' + replayed.hash + ', not ' + obj.hash + '.');
    }
    return { ok: errors.length === 0, errors: errors, hashOk: hashOk, replayOk: replayOk };
  }

  /* Duel-log JSON export: the complete log as a pretty-printed string. */
  function exportDuelLogJson(log) {
    return JSON.stringify(log, null, 2);
  }

  /*
   * Duel-log JSON import: parse `text`, then validateDuelLog() it
   * (structure + hash recompute + seed/bots replay). Returns
   * { ok: true, log } or { ok: false, errors, parseError }.
   */
  function importDuelLogJson(text) {
    var obj;
    try { obj = JSON.parse(text); }
    catch (err) {
      return { ok: false, parseError: true, errors: ['Not valid JSON (' + err.message + ').'] };
    }
    var result = validateDuelLog(obj);
    if (!result.ok) return { ok: false, parseError: false, errors: result.errors };
    return { ok: true, log: obj, errors: [] };
  }

  /* ------------------------------------------------------------------ */
  /* Leaderboard (round-robin)                                           */
  /* ------------------------------------------------------------------ */

  /*
   * Every pair meets in both seat orders (duel X-vs-Y and duel Y-vs-X) on
   * each seed in `seeds`. League points: 3 per win, 1 per draw.
   */
  function roundRobin(seeds, botIds) {
    var ids = botIds || BOTS.map(function (b) { return b.id; });
    var table = {};
    ids.forEach(function (id) {
      table[id] = {
        bot: id, played: 0, wins: 0, draws: 0, losses: 0,
        points: 0, scoreFor: 0, scoreAgainst: 0,
      };
    });
    var pairResults = {}; // "x|y" -> {xWins, draws, yWins, xScore, yScore, duels}
    for (var i = 0; i < ids.length; i++) {
      for (var j = i + 1; j < ids.length; j++) {
        var x = ids[i], y = ids[j];
        var pair = { x: x, y: y, xWins: 0, draws: 0, yWins: 0, xScore: 0, yScore: 0, duels: 0 };
        seeds.forEach(function (seed) {
          [[x, y], [y, x]].forEach(function (pairing) {
            var log = runDuel(pairing[0], pairing[1], seed);
            var scoreOf = {};
            scoreOf[log.botA] = log.totals.A;
            scoreOf[log.botB] = log.totals.B;
            pair.duels++;
            pair.xScore += scoreOf[x];
            pair.yScore += scoreOf[y];
            [x, y].forEach(function (id) {
              var row = table[id];
              var opp = id === x ? y : x;
              row.played++;
              row.scoreFor += scoreOf[id];
              row.scoreAgainst += scoreOf[opp];
              if (log.draw) { row.draws++; row.points += 1; }
              else if (log.winner === id) { row.wins++; row.points += 3; }
              else { row.losses++; }
            });
            if (log.draw) pair.draws++;
            else if (log.winner === x) pair.xWins++;
            else pair.yWins++;
          });
        });
        pairResults[x + '|' + y] = pair;
      }
    }
    var rows = ids.map(function (id) {
      var r = table[id];
      r.avgScore = r.played ? r.scoreFor / r.played : 0;
      r.avgAgainst = r.played ? r.scoreAgainst / r.played : 0;
      return r;
    });
    rows.sort(function (a, b) {
      return b.points - a.points || b.avgScore - a.avgScore || (a.bot < b.bot ? -1 : 1);
    });
    return { rows: rows, pairs: pairResults, seeds: seeds.slice(), botIds: ids.slice() };
  }

  /* ------------------------------------------------------------------ */
  /* Version comparison                                                  */
  /* ------------------------------------------------------------------ */

  /*
   * Run version X and version Y against the same opponents on the same
   * seeds (focal bot always in the botA slot, so seat order is identical),
   * then diff the outcomes order by order.
   */
  function compareVersions(versionX, versionY, opponents, seeds) {
    function runSet(focal) {
      var duels = [];
      opponents.forEach(function (opp) {
        seeds.forEach(function (seed) {
          duels.push({ opponent: opp, seed: String(seed), log: runDuel(focal, opp, seed) });
        });
      });
      return duels;
    }
    function summarise(focal, duels) {
      var s = { bot: focal, played: duels.length, wins: 0, draws: 0, losses: 0, scoreFor: 0, scoreAgainst: 0 };
      duels.forEach(function (d) {
        s.scoreFor += d.log.totals.A;
        s.scoreAgainst += d.log.totals.B;
        if (d.log.draw) s.draws++;
        else if (d.log.winner === focal) s.wins++;
        else s.losses++;
      });
      s.avgScore = s.played ? s.scoreFor / s.played : 0;
      s.avgAgainst = s.played ? s.scoreAgainst / s.played : 0;
      return s;
    }
    // Focal bot's outcome on one entry: 'won' | 'lost' | 'unfilled', + profit.
    function focalOutcome(log, entry) {
      if (!entry.winnerBot) return { result: 'unfilled', profit: 0 };
      if (entry.winnerBot === log.botA) return { result: 'won', profit: entry.profit };
      return { result: 'lost', profit: 0 };
    }

    var duelsX = runSet(versionX);
    var duelsY = runSet(versionY);
    var changedOrders = [];
    duelsX.forEach(function (dx, idx) {
      var dy = duelsY[idx];
      dx.log.legs.forEach(function (legX, li) {
        var legY = dy.log.legs[li];
        legX.entries.forEach(function (entryX, ei) {
          var entryY = legY.entries[ei];
          var ox = focalOutcome(dx.log, entryX);
          var oy = focalOutcome(dy.log, entryY);
          if (ox.result !== oy.result || ox.profit !== oy.profit) {
            changedOrders.push({
              opponent: dx.opponent,
              seed: dx.seed,
              leg: li + 1,
              orderIndex: ei,
              size: entryX.size,
              ceiling: entryX.ceiling,
              x: { result: ox.result, profit: ox.profit, winnerBot: entryX.winnerBot },
              y: { result: oy.result, profit: oy.profit, winnerBot: entryY.winnerBot },
            });
          }
        });
      });
    });

    return {
      versionX: versionX,
      versionY: versionY,
      opponents: opponents.slice(),
      seeds: seeds.map(String),
      summaryX: summarise(versionX, duelsX),
      summaryY: summarise(versionY, duelsY),
      changedOrders: changedOrders,
      totalOrdersCompared: duelsX.length * 2 * ORDERS_PER_DUEL,
    };
  }

  /* ------------------------------------------------------------------ */

  var api = {
    ORDERS_PER_DUEL: ORDERS_PER_DUEL,
    START_CAPACITY: START_CAPACITY,
    COST_PER_UNIT: COST_PER_UNIT,
    BOTS: BOTS,
    botById: botById,
    generateOrders: generateOrders,
    validateBid: validateBid,
    resolveOrder: resolveOrder,
    reasonText: reasonText,
    explainEntry: explainEntry,
    runDuel: runDuel,
    validateDuelLog: validateDuelLog,
    exportDuelLogJson: exportDuelLogJson,
    importDuelLogJson: importDuelLogJson,
    roundRobin: roundRobin,
    compareVersions: compareVersions,
    logHash: logHash,
    shortHash: shortHash,
    rngFromString: rngFromString,
  };

  global.BotArena = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);

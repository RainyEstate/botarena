/*
 * BotArena UI — vanilla JS, no network requests, works from file://.
 * All duel logic lives in engine.js (window.BotArena); this file only
 * renders state and wires controls.
 * Bot interface (engine.js): bot.bid(visibleState, rng) receives only
 * the visible state and returns an integer bid, or null to pass.
 * Duel-log JSON export/import (Developer screen): exportDuelLogJson()
 * and importDuelLogJson(text), backed by the engine functions of the
 * same names; import verifies the log hash before opening Replay.
 *
 * Deep links (used for screenshots and sharing a duel):
 *   ?screen=arena&seed=arena-001&a=taktik-v2&b=marge&step=17
 *   ?screen=replay&seed=arena-001&a=taktik-v2&b=marge&step=42
 *   ?screen=leaderboard
 *   ?screen=compare&x=taktik-v1&y=taktik-v2
 *   ?screen=developer
 * step = number of orders revealed, 0..60 (30 per leg, two legs).
 */
(function () {
  'use strict';
  var E = window.BotArena;
  var TOTAL_STEPS = E.ORDERS_PER_DUEL * 2;
  var LEAGUE_SEEDS = [];
  for (var i = 1; i <= 20; i++) LEAGUE_SEEDS.push('league-' + i);
  var COMPARE_SEEDS = [];
  for (var j = 1; j <= 10; j++) COMPARE_SEEDS.push('compare-' + j);

  /* ---------------- helpers ---------------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function botName(id) { var b = E.botById(id); return b ? b.name : id; }
  function params() { return new URLSearchParams(window.location.search); }
  function clampStep(n) { n = parseInt(n, 10); if (isNaN(n)) return 0; return Math.max(0, Math.min(TOTAL_STEPS, n)); }

  var ICONS = {
    play: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4 2.5v11l9-5.5z"/></svg>',
    pause: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="3.5" y="2.5" width="3.2" height="11" rx="1"/><rect x="9.3" y="2.5" width="3.2" height="11" rx="1"/></svg>',
    prev: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M10.5 2.5 5 8l5.5 5.5z"/><rect x="11.5" y="2.5" width="2.2" height="11" rx="1"/></svg>',
    next: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M5.5 2.5 11 8l-5.5 5.5z"/><rect x="2.3" y="2.5" width="2.2" height="11" rx="1"/></svg>',
    reset: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.7 1.8v3h-3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    dice: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="2.5"/><circle cx="5.4" cy="5.4" r="1.15" fill="currentColor" stroke="none"/><circle cx="10.6" cy="10.6" r="1.15" fill="currentColor" stroke="none"/><circle cx="10.6" cy="5.4" r="1.15" fill="currentColor" stroke="none"/><circle cx="5.4" cy="10.6" r="1.15" fill="currentColor" stroke="none"/></svg>',
  };

  function botOptions(selected) {
    return E.BOTS.map(function (b) {
      return '<option value="' + b.id + '"' + (b.id === selected ? ' selected' : '') + '>' +
        esc(b.name) + '</option>';
    }).join('');
  }

  function seedChip(log) {
    return '<div class="seed-chip">' +
      '<div><span class="k">Seed</span><span class="v">' + esc(log.seed) + '</span></div>' +
      '<div><span class="k">Duel-log hash</span><span class="v">' + esc(E.shortHash(log)) + '</span></div>' +
      '</div>';
  }

  /* Replay identity banner: seed + duel-log hash in large type, so the
   * exact duel being replayed is identifiable at a glance. */
  function seedHashBanner(log) {
    return '<div class="seed-hash-banner">' +
      '<span class="k">Seed</span> <span class="v">' + esc(log.seed) + '</span>' +
      ' <span class="dot">·</span> ' +
      '<span class="k">Log hash</span> <span class="v">' + esc(E.shortHash(log)) + '</span>' +
      '</div>';
  }

  /* State of a duel after `revealed` orders (0..60), per bot (not seat). */
  function stateAt(log, revealed) {
    var perBot = {};
    perBot[log.botA] = { score: 0, capacity: E.START_CAPACITY, seat: 'A' };
    perBot[log.botB] = { score: 0, capacity: E.START_CAPACITY, seat: 'B' };
    var currentLeg = revealed <= E.ORDERS_PER_DUEL ? 1 : 2;
    if (revealed === 0) currentLeg = 1;
    log.legs.forEach(function (leg, li) {
      var inLeg = Math.max(0, Math.min(E.ORDERS_PER_DUEL, revealed - li * E.ORDERS_PER_DUEL));
      if (inLeg > 0) {
        var last = leg.entries[inLeg - 1];
        perBot[leg.seatA].score += last.scoreAfter.A;
        perBot[leg.seatB].score += last.scoreAfter.B;
        if (li + 1 === currentLeg || revealed === TOTAL_STEPS) {
          perBot[leg.seatA].capacity = last.capacityAfter.A;
          perBot[leg.seatB].capacity = last.capacityAfter.B;
        }
      }
    });
    // Seats in the leg currently on screen.
    var legNow = log.legs[currentLeg - 1];
    perBot[legNow.seatA].seat = 'A';
    perBot[legNow.seatB].seat = 'B';
    if (revealed > 0 && revealed <= E.ORDERS_PER_DUEL) {
      // capacity shown is leg-1 capacity (already set above)
    }
    return { perBot: perBot, leg: currentLeg };
  }

  function entryAt(log, revealed) {
    if (revealed <= 0) return null;
    var idx = revealed - 1;
    var leg = log.legs[Math.floor(idx / E.ORDERS_PER_DUEL)];
    return { leg: leg, entry: leg.entries[idx % E.ORDERS_PER_DUEL] };
  }

  function bidCard(log, leg, entry, seat) {
    var botId = seat === 'A' ? leg.seatA : leg.seatB;
    var v = entry.bids[seat];
    var isWinner = entry.winnerSeat === seat;
    var cls = 'bid-card' + (isWinner ? ' winner' : '') + (!v.valid && v.bid !== null ? ' invalid' : '');
    var bidHtml, note;
    if (v.bid === null) {
      bidHtml = '<div class="bid pass">Pass</div>';
      note = 'No bid submitted.';
    } else {
      bidHtml = '<div class="bid">' + v.bid + '</div>';
      if (isWinner) note = 'Wins · earns ' + v.bid + ' − ' + entry.cost + ' = +' + entry.profit + ' pts';
      else if (!v.valid) note = esc(E.reasonText(v.reason, entry));
      else note = 'Valid, but not the lowest bid.';
    }
    return '<div class="' + cls + '">' +
      (isWinner ? '<span class="crown">Winner</span>' : '') +
      '<div class="who">' + esc(botName(botId)) + ' · seat ' + seat + (seat === 'A' ? ' (tie priority)' : '') + '</div>' +
      bidHtml + '<div class="note">' + note + '</div></div>';
  }

  function orderCard(log, revealed, emptyText) {
    var found = entryAt(log, revealed);
    if (!found) {
      return '<div class="order-card"><div class="order-head"><span class="big">' +
        esc(emptyText || 'Ready') + '</span></div>' +
        '<p class="subtle" style="margin:0">Press play or step forward to reveal the first sealed bids. ' +
        'Both bots bid without seeing each other\'s bid; the lowest valid bid wins the order.</p></div>';
    }
    var leg = found.leg, entry = found.entry;
    var pips = '';
    for (var i = 0; i < 5; i++) pips += '<span class="pip' + (i < entry.size ? '' : ' off') + '"></span>';
    var nameOf = function (seat) { return botName(seat === 'A' ? leg.seatA : leg.seatB); };
    return '<div class="order-card">' +
      '<div class="order-head"><span class="big">Leg ' + leg.leg + ' · Order ' + (entry.index + 1) + ' of 30</span>' +
      '<span class="order-facts">' +
      '<span>Size <b>' + entry.size + '</b> units<span class="pips">' + pips + '</span></span>' +
      '<span>Ceiling <b>' + entry.ceiling + '</b> pts</span>' +
      '<span>Cost <b>' + entry.cost + '</b> pts</span>' +
      '</span></div>' +
      '<div class="bid-row">' + bidCard(log, leg, entry, 'A') + bidCard(log, leg, entry, 'B') + '</div>' +
      '<p class="explain"><b>Why:</b> ' + esc(E.explainEntry(entry, nameOf)) + '</p>' +
      '</div>';
  }

  function scoreboard(log, revealed) {
    var st = stateAt(log, revealed);
    function card(botId, side) {
      var bot = E.botById(botId);
      var s = st.perBot[botId];
      var pct = Math.round((s.capacity / E.START_CAPACITY) * 100);
      return '<div class="bot-card side-' + side + '">' +
        '<div class="name">' + esc(bot.name) + ' <span class="seat">SEAT ' + s.seat + '</span></div>' +
        '<div class="tagline">' + esc(bot.tagline) + '</div>' +
        '<div class="score">' + s.score + ' <small>pts</small></div>' +
        '<div class="cap-row"><span>Capacity left (leg ' + st.leg + ')</span><b>' + s.capacity + ' / ' + E.START_CAPACITY + '</b></div>' +
        '<div class="bar"><div style="width:' + pct + '%"></div></div>' +
        '</div>';
    }
    return '<div class="scoreboard">' + card(log.botA, 'a') + card(log.botB, 'b') + '</div>';
  }

  function legBanner(log, revealed) {
    var leg = revealed <= E.ORDERS_PER_DUEL ? 1 : 2;
    var inLeg = revealed === 0 ? 0 : ((revealed - 1) % E.ORDERS_PER_DUEL) + 1;
    var pct = Math.round((revealed / TOTAL_STEPS) * 100);
    var label = leg === 1
      ? 'Leg 1 — ' + botName(log.botA) + ' holds seat A'
      : 'Leg 2 — seats swapped, ' + botName(log.botB) + ' holds seat A';
    return '<div class="leg-banner"><span class="leg">' + esc(label) + '</span>' +
      '<span class="progress-track"><div style="width:' + pct + '%"></div></span>' +
      '<span class="progress">Order ' + inLeg + '/30 · ' + revealed + '/' + TOTAL_STEPS + ' revealed</span></div>';
  }

  function resultBanner(log, revealed) {
    if (revealed < TOTAL_STEPS) return '';
    var text = log.draw
      ? 'Draw — ' + log.totals.A + ' : ' + log.totals.B
      : botName(log.winner) + ' wins the duel ' + Math.max(log.totals.A, log.totals.B) +
        ' : ' + Math.min(log.totals.A, log.totals.B);
    return '<div class="result-banner">' + esc(text) +
      ' <span class="subtle">· seed <span class="mono">' + esc(log.seed) + '</span>' +
      ' · log hash <span class="mono">' + esc(E.shortHash(log)) + '</span>' +
      ' · open it any time in Replay</span></div>';
  }

  function ordersTables(log, revealed) {
    function bidCell(entry, seat, leg) {
      var v = entry.bids[seat];
      if (v.bid === null) return '<td class="pass-cell">pass</td>';
      var botId = seat === 'A' ? leg.seatA : leg.seatB;
      var cls = 'bid-cell';
      if (entry.winnerSeat === seat) cls = botId === log.botA ? 'win-a' : 'win-b';
      else if (!v.valid) cls = 'pass-cell';
      return '<td class="' + cls + '">' + v.bid + (v.valid ? '' : '*') + '</td>';
    }
    function table(leg, li) {
      var rows = leg.entries.map(function (entry) {
        var globalIdx = li * E.ORDERS_PER_DUEL + entry.index;
        var cls = globalIdx === revealed - 1 ? 'current' : globalIdx >= revealed ? 'future' : '';
        var winner = entry.winnerBot
          ? '<span class="' + (entry.winnerBot === log.botA ? 'win-a' : 'win-b') + '">' + esc(botName(entry.winnerBot)) + '</span>'
          : '<span class="pass-cell">unfilled</span>';
        var shown = globalIdx < revealed;
        return '<tr class="' + cls + '"><td>' + (entry.index + 1) + '</td>' +
          '<td>' + entry.size + '</td><td>' + entry.ceiling + '</td>' +
          (shown ? bidCell(entry, 'A', leg) + bidCell(entry, 'B', leg) +
            '<td>' + winner + '</td><td>' + (entry.winnerBot ? '+' + entry.profit : '—') + '</td>'
            : '<td class="pass-cell">·</td><td class="pass-cell">·</td><td class="pass-cell">sealed</td><td>—</td>') +
          '</tr>';
      }).join('');
      return '<div><div class="leg-table-title">Leg ' + leg.leg + ' — seat A: ' +
        esc(botName(leg.seatA)) + ' · seat B: ' + esc(botName(leg.seatB)) + '</div>' +
        '<table class="orders-table"><thead><tr><th>#</th><th>Size</th><th>Ceil.</th>' +
        '<th>' + esc(botName(leg.seatA)) + '</th><th>' + esc(botName(leg.seatB)) + '</th>' +
        '<th>Winner</th><th>Pts</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
    }
    return '<div class="panel orders-panel"><h3>All 60 orders ' +
      '<span class="subtle" style="font-weight:450">* invalid bid · bids stay sealed until revealed</span></h3>' +
      '<div class="legs-tables">' + table(log.legs[0], 0) + table(log.legs[1], 1) + '</div></div>';
  }

  /* ---------------- shared state ---------------- */
  var finishedDuels = []; // {seed, botA, botB, winner, totals, hash}
  function rememberDuel(log) {
    var key = log.hash;
    if (!finishedDuels.some(function (d) { return d.hash === key; })) {
      finishedDuels.unshift({
        seed: log.seed, botA: log.botA, botB: log.botB,
        winner: log.winner, draw: log.draw, totals: log.totals, hash: log.hash,
      });
    }
  }

  /* ---------------- Arena ---------------- */
  var arena = { log: null, revealed: 0, playing: false, timer: null, speed: 900 };

  function arenaControls(a, b, seed) {
    return '<div class="controls">' +
      '<div class="field"><label for="arena-a">Bot A</label><select id="arena-a">' + botOptions(a) + '</select></div>' +
      '<span class="vs">vs</span>' +
      '<div class="field"><label for="arena-b">Bot B</label><select id="arena-b">' + botOptions(b) + '</select></div>' +
      '<div class="field"><label for="arena-seed">Seed</label><input type="text" id="arena-seed" value="' + esc(seed) + '" size="16" spellcheck="false"></div>' +
      '<button class="btn" id="arena-random" title="Random seed">' + ICONS.dice + 'Random seed</button>' +
      '<button class="btn primary" id="arena-new">New duel</button>' +
      '<span id="arena-chip">' + seedChip(arena.log) + '</span>' +
      '</div>';
  }

  function renderArena() {
    var log = arena.log, revealed = arena.revealed;
    var transport =
      '<div class="panel" style="padding:12px 14px"><div class="transport">' +
      '<button class="btn" id="t-reset" title="Back to the start">' + ICONS.reset + 'Reset</button>' +
      '<button class="btn" id="t-prev" ' + (revealed === 0 ? 'disabled' : '') + '>' + ICONS.prev + 'Step back</button>' +
      '<button class="btn primary" id="t-play">' + (arena.playing ? ICONS.pause + 'Pause' : ICONS.play + (revealed >= TOTAL_STEPS ? 'Replay duel' : 'Play')) + '</button>' +
      '<button class="btn" id="t-next" ' + (revealed >= TOTAL_STEPS ? 'disabled' : '') + '>Step forward' + ICONS.next + '</button>' +
      '<span class="spacer"></span>' +
      '<label class="subtle" for="t-speed">Speed</label>' +
      '<select id="t-speed">' +
      [1600, 900, 450, 180].map(function (ms) {
        var label = ms === 1600 ? '0.5×' : ms === 900 ? '1×' : ms === 450 ? '2×' : '5×';
        return '<option value="' + ms + '"' + (arena.speed === ms ? ' selected' : '') + '>' + label + '</option>';
      }).join('') + '</select>' +
      '<button class="btn" id="t-finish">Reveal all</button>' +
      '</div></div>';

    $('#screen-arena').innerHTML =
      arenaControls(log.botA, log.botB, log.seed) +
      resultBanner(log, revealed) +
      '<div class="arena-grid"><div>' +
      scoreboard(log, revealed) +
      legBanner(log, revealed) +
      orderCard(log, revealed, 'Duel ready — bids are sealed') +
      transport +
      '</div>' + ordersTables(log, revealed) + '</div>';

    wireArena();
    if (revealed >= TOTAL_STEPS) rememberDuel(log);
  }

  function setArenaRevealed(n) {
    arena.revealed = clampStep(n);
    if (arena.revealed >= TOTAL_STEPS) stopArena();
    renderArena();
  }
  function stopArena() {
    arena.playing = false;
    if (arena.timer) { clearInterval(arena.timer); arena.timer = null; }
  }
  function playArena() {
    if (arena.revealed >= TOTAL_STEPS) arena.revealed = 0;
    arena.playing = true;
    if (arena.timer) clearInterval(arena.timer);
    arena.timer = setInterval(function () {
      if (arena.revealed >= TOTAL_STEPS) { stopArena(); renderArena(); return; }
      arena.revealed++;
      if (arena.revealed >= TOTAL_STEPS) stopArena();
      renderArena();
    }, arena.speed);
    renderArena();
  }

  function wireArena() {
    $('#arena-new').addEventListener('click', function () {
      stopArena();
      var aId = $('#arena-a').value, bId = $('#arena-b').value;
      if (aId === bId) { bId = E.BOTS.filter(function (x) { return x.id !== aId; })[0].id; }
      arena.log = E.runDuel(aId, bId, $('#arena-seed').value.trim() || 'arena-001');
      arena.revealed = 0;
      renderArena();
    });
    $('#arena-random').addEventListener('click', function () {
      $('#arena-seed').value = 'seed-' + Math.random().toString(36).slice(2, 9);
    });
    $('#t-reset').addEventListener('click', function () { stopArena(); setArenaRevealed(0); });
    $('#t-prev').addEventListener('click', function () { stopArena(); setArenaRevealed(arena.revealed - 1); });
    $('#t-next').addEventListener('click', function () { stopArena(); setArenaRevealed(arena.revealed + 1); });
    $('#t-finish').addEventListener('click', function () { stopArena(); setArenaRevealed(TOTAL_STEPS); });
    $('#t-play').addEventListener('click', function () {
      if (arena.playing) { stopArena(); renderArena(); } else playArena();
    });
    $('#t-speed').addEventListener('change', function (ev) {
      arena.speed = parseInt(ev.target.value, 10);
      if (arena.playing) playArena();
    });
  }

  /* ---------------- Replay ---------------- */
  var replay = { log: null, revealed: 0 };

  function renderReplay() {
    var log = replay.log, revealed = replay.revealed;
    var finished = finishedDuels.length
      ? '<div class="finished-list">' + finishedDuels.map(function (d, idx) {
          var result = d.draw ? 'draw ' + d.totals.A + ':' + d.totals.B
            : botName(d.winner) + ' won ' + Math.max(d.totals.A, d.totals.B) + ':' + Math.min(d.totals.A, d.totals.B);
          return '<button class="finished-item" data-finished="' + idx + '"><b>' +
            esc(botName(d.botA)) + ' vs ' + esc(botName(d.botB)) + '</b> — ' + esc(result) +
            '<br><span class="mono">seed ' + esc(d.seed) + ' · hash ' + esc(d.hash.slice(0, 10)) + '</span></button>';
        }).join('') + '</div>'
      : '<p class="subtle">No finished duels yet this session. Finish a duel in the Arena, or load one by seed above — any seed + bot pair reproduces its duel exactly.</p>';

    $('#screen-replay').innerHTML =
      '<div class="controls">' +
      '<div class="field"><label for="replay-a">Bot A</label><select id="replay-a">' + botOptions(log.botA) + '</select></div>' +
      '<span class="vs">vs</span>' +
      '<div class="field"><label for="replay-b">Bot B</label><select id="replay-b">' + botOptions(log.botB) + '</select></div>' +
      '<div class="field"><label for="replay-seed">Seed</label><input type="text" id="replay-seed" value="' + esc(log.seed) + '" size="16" spellcheck="false"></div>' +
      '<button class="btn primary" id="replay-load">Load duel</button>' +
      '</div>' +
      seedHashBanner(log) +
      resultBanner(log, TOTAL_STEPS) +
      '<div class="replay-grid"><div>' +
      scoreboard(log, revealed) +
      legBanner(log, revealed) +
      orderCard(log, revealed, 'Replay ready') +
      '<div class="panel" style="padding:12px 14px"><div class="transport">' +
      '<button class="btn" id="r-prev" ' + (revealed === 0 ? 'disabled' : '') + '>' + ICONS.prev + 'Previous order</button>' +
      '<button class="btn" id="r-next" ' + (revealed >= TOTAL_STEPS ? 'disabled' : '') + '>Next order' + ICONS.next + '</button>' +
      '<span class="spacer"></span><span class="subtle mono">' + revealed + ' / ' + TOTAL_STEPS + '</span></div>' +
      '<input type="range" id="r-slider" min="0" max="' + TOTAL_STEPS + '" value="' + revealed + '" aria-label="Replay position">' +
      '<p class="subtle" style="margin:4px 0 0">Scrub to any order. The card above explains why it was won or lost: lower valid bid, tie broken by seat priority, a pass, or an invalid bid.</p>' +
      '</div></div>' +
      '<div><div class="panel" style="margin-bottom:16px"><h2>Finished duels</h2>' +
      '<p class="subtle">Duels finished or loaded this session. Click to replay.</p>' + finished + '</div>' +
      ordersTables(log, revealed) + '</div></div>';

    $('#replay-load').addEventListener('click', function () {
      var ra = $('#replay-a').value, rb = $('#replay-b').value;
      if (ra === rb) { rb = E.BOTS.filter(function (x) { return x.id !== ra; })[0].id; }
      replay.log = E.runDuel(ra, rb, $('#replay-seed').value.trim() || 'arena-001');
      replay.revealed = TOTAL_STEPS;
      rememberDuel(replay.log);
      renderReplay();
    });
    $('#r-prev').addEventListener('click', function () { replay.revealed = clampStep(replay.revealed - 1); renderReplay(); });
    $('#r-next').addEventListener('click', function () { replay.revealed = clampStep(replay.revealed + 1); renderReplay(); });
    $('#r-slider').addEventListener('input', function (ev) {
      replay.revealed = clampStep(ev.target.value);
      renderReplay();
      var slider = $('#r-slider');
      if (slider) slider.focus();
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-finished]'), function (btn) {
      btn.addEventListener('click', function () {
        var d = finishedDuels[parseInt(btn.getAttribute('data-finished'), 10)];
        replay.log = E.runDuel(d.botA, d.botB, d.seed);
        replay.revealed = TOTAL_STEPS;
        renderReplay();
      });
    });
  }

  /* ---------------- Leaderboard ---------------- */
  var leagueCache = null;
  function renderLeaderboard() {
    if (!leagueCache) leagueCache = E.roundRobin(LEAGUE_SEEDS);
    var rr = leagueCache;
    var rows = rr.rows.map(function (r, idx) {
      var bot = E.botById(r.bot);
      return '<tr><td class="rank">' + (idx + 1) + '</td>' +
        '<td style="text-align:left"><span class="bot-name">' + esc(bot.name) + '</span> <span class="subtle">' + esc(bot.tagline) + '</span></td>' +
        '<td>' + r.played + '</td><td>' + r.wins + '</td><td>' + r.draws + '</td><td>' + r.losses + '</td>' +
        '<td class="pts">' + r.points + '</td>' +
        '<td>' + r.avgScore.toFixed(1) + '</td><td>' + r.avgAgainst.toFixed(1) + '</td></tr>';
    }).join('');

    var ids = rr.botIds;
    var matrixHead = '<tr><th>vs</th>' + ids.map(function (id) { return '<th>' + esc(botName(id)) + '</th>'; }).join('') + '</tr>';
    var matrixRows = ids.map(function (x) {
      var cells = ids.map(function (y) {
        if (x === y) return '<td class="diag">—</td>';
        var pair = rr.pairs[x + '|' + y] || rr.pairs[y + '|' + x];
        var xWins = pair.x === x ? pair.xWins : pair.yWins;
        var yWins = pair.x === x ? pair.yWins : pair.xWins;
        return '<td title="' + esc(botName(x)) + ' ' + xWins + ' wins, ' + pair.draws + ' draws, ' +
          esc(botName(y)) + ' ' + yWins + ' wins">' + xWins + '–' + pair.draws + '–' + yWins + '</td>';
      }).join('');
      return '<tr><td>' + esc(botName(x)) + '</td>' + cells + '</tr>';
    }).join('');

    $('#screen-leaderboard').innerHTML =
      '<div class="panel" style="margin-bottom:16px"><h2>Leaderboard — round-robin</h2>' +
      '<p class="subtle">Every pair of built-in bots meets in both seat orders on ' + LEAGUE_SEEDS.length +
      ' fixed seeds (<span class="mono">league-1</span> … <span class="mono">league-20</span>): ' +
      (ids.length * (ids.length - 1) / 2 * 2 * LEAGUE_SEEDS.length) +
      ' duels, fully deterministic. League points: 3 per win, 1 per draw. ' +
      'Average score is points per duel (both legs).</p>' +
      '<table class="data-table"><thead><tr><th></th><th>Bot</th><th>Played</th><th>W</th><th>D</th><th>L</th>' +
      '<th>Points</th><th>Avg score</th><th>Avg against</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<div class="panel"><h2>Head-to-head</h2><p class="subtle">Wins–draws–losses from the row bot\'s perspective, ' +
      (2 * LEAGUE_SEEDS.length) + ' duels per pair.</p>' +
      '<table class="data-table matrix"><thead>' + matrixHead + '</thead><tbody>' + matrixRows + '</tbody></table></div>';
  }

  /* ---------------- Version comparison ---------------- */
  var compareState = { x: 'taktik-v1', y: 'taktik-v2', opponents: ['sprint', 'sparer', 'zufall-fix'] };

  function renderCompare() {
    var cmp = E.compareVersions(compareState.x, compareState.y, compareState.opponents, COMPARE_SEEDS);
    var sx = cmp.summaryX, sy = cmp.summaryY;
    function delta(v, digits) {
      var cls = v > 0 ? 'pos' : v < 0 ? 'neg' : '';
      var sign = v > 0 ? '+' : '';
      return '<span class="' + cls + '">' + sign + v.toFixed(digits) + '</span>';
    }
    var changedRows = cmp.changedOrders.slice(0, 60).map(function (c) {
      function fmt(side) {
        return side.result + (side.result === 'won' ? ' (+' + side.profit + ')' : '');
      }
      return '<tr><td>' + esc(botName(c.opponent)) + '</td><td class="mono">' + esc(c.seed) + '</td>' +
        '<td>Leg ' + c.leg + ' · #' + (c.orderIndex + 1) + '</td><td>' + c.size + '</td><td>' + c.ceiling + '</td>' +
        '<td>' + esc(fmt(c.x)) + '</td><td>' + esc(fmt(c.y)) + '</td></tr>';
    }).join('');

    $('#screen-compare').innerHTML =
      '<div class="controls">' +
      '<div class="field"><label for="cmp-x">Version X</label><select id="cmp-x">' + botOptions(compareState.x) + '</select></div>' +
      '<span class="vs">vs</span>' +
      '<div class="field"><label for="cmp-y">Version Y</label><select id="cmp-y">' + botOptions(compareState.y) + '</select></div>' +
      compareState.opponents.map(function (opp, idx) {
        return '<div class="field"><label for="cmp-opp-' + idx + '">Opponent ' + (idx + 1) + '</label>' +
          '<select id="cmp-opp-' + idx + '">' + botOptions(opp) + '</select></div>';
      }).join('') +
      '<button class="btn primary" id="cmp-run">Compare</button>' +
      '</div>' +
      '<p class="subtle" style="margin:0 0 14px">Both versions face the same three opponents on the same ' +
      COMPARE_SEEDS.length + ' seeds (<span class="mono">compare-1</span> … <span class="mono">compare-10</span>), ' +
      'in the same seat order — identical tasks, so every difference is the bot change.</p>' +
      '<div class="summary-cards">' +
      '<div class="stat-card"><div class="k">' + esc(botName(sx.bot)) + ' (X)</div><div class="v">' + sx.wins + 'W · ' + sx.draws + 'D · ' + sx.losses + 'L</div><div class="d">avg score ' + sx.avgScore.toFixed(1) + ' · avg against ' + sx.avgAgainst.toFixed(1) + ' · ' + sx.played + ' duels</div></div>' +
      '<div class="stat-card"><div class="k">' + esc(botName(sy.bot)) + ' (Y)</div><div class="v">' + sy.wins + 'W · ' + sy.draws + 'D · ' + sy.losses + 'L</div><div class="d">avg score ' + sy.avgScore.toFixed(1) + ' · avg against ' + sy.avgAgainst.toFixed(1) + ' · ' + sy.played + ' duels</div></div>' +
      '<div class="stat-card"><div class="k">Difference (Y − X)</div><div class="v">' + delta(sy.wins - sx.wins, 0) + ' wins</div><div class="d">avg score ' + delta(sy.avgScore - sx.avgScore, 1) + ' pts/duel · total score ' + delta(sy.scoreFor - sx.scoreFor, 0) + '</div></div>' +
      '<div class="stat-card"><div class="k">Orders changed</div><div class="v">' + cmp.changedOrders.length + '</div><div class="d">of ' + cmp.totalOrdersCompared + ' orders compared (' + Math.round(cmp.changedOrders.length / cmp.totalOrdersCompared * 100) + '%)</div></div>' +
      '</div>' +
      '<div class="panel"><h2>Orders where the result changed</h2>' +
      '<p class="subtle">Every order whose outcome for the focal bot differs between X and Y' +
      (cmp.changedOrders.length > 60 ? ' — showing the first 60 of ' + cmp.changedOrders.length : '') +
      '. Load any seed in Replay with either version to inspect the full duel.</p>' +
      '<table class="data-table"><thead><tr><th>Opponent</th><th>Seed</th><th>Order</th><th>Size</th><th>Ceiling</th>' +
      '<th>' + esc(botName(sx.bot)) + '</th><th>' + esc(botName(sy.bot)) + '</th></tr></thead><tbody>' +
      changedRows + '</tbody></table></div>';

    $('#cmp-run').addEventListener('click', function () {
      compareState.x = $('#cmp-x').value;
      compareState.y = $('#cmp-y').value;
      compareState.opponents = [0, 1, 2].map(function (idx) { return $('#cmp-opp-' + idx).value; });
      renderCompare();
    });
  }

  /* ---------------- Developer ---------------- */
  function renderDeveloper() {
    var botEntries = E.BOTS.map(function (b) {
      return '<div class="bot-entry"><div class="name">' + esc(b.name) +
        ' <span class="subtle mono" style="font-size:12px">' + esc(b.id) + '</span></div>' +
        '<div class="tag">' + esc(b.tagline) + '</div><p>' + esc(b.description) + '</p></div>';
    }).join('');

    $('#screen-developer').innerHTML =
      '<div class="panel" style="margin-bottom:16px"><h2>Built-in bots</h2>' +
      '<p class="subtle">Six deterministic reference bots ship with the app, including two versions of Taktik ' +
      'so the version-comparison screen is meaningful out of the box.</p>' +
      '<div class="bot-list">' + botEntries + '</div></div>' +
      '<div class="dev-grid">' +
      '<div class="panel"><h2>The bot interface</h2>' +
      '<p class="subtle">A bot is a JavaScript function that receives the visible state and returns an ' +
      'integer bid, or <code class="inline">null</code> to pass. Under sealed bids the state contains only ' +
      'what the bot may see — never the opponent\'s bid, capacity or score.</p>' +
      '<pre><span class="cm">// state = {\n' +
      '//   orderIndex,  // 0..29 within the leg\n' +
      '//   ordersLeft,  // including this order\n' +
      '//   size,        // capacity units needed, 1..5\n' +
      '//   ceiling,     // price ceiling, 8..28\n' +
      '//   cost,        // 3 * size\n' +
      '//   capacity,    // your remaining capacity\n' +
      '//   score,       // your score this leg\n' +
      '//   leg,         // 1 or 2 (seats swapped in leg 2)\n' +
      '//   seat,        // "A" (tie priority) or "B"\n' +
      '// }\n' +
      '// rng is a seeded PRNG: deterministic per duel,\n' +
      '// so pseudo-random bots replay exactly.\n' +
      '// Return an integer bid, or null to pass.\n' +
      '// A bid is valid only if cost &lt; bid &lt;= ceiling\n' +
      '// and size &lt;= capacity.</span>\n' +
      '{\n' +
      '  id: \'my-bot\',\n' +
      '  name: \'My Bot\',\n' +
      '  family: \'My Bot\', version: \'1\',\n' +
      '  tagline: \'Bids cost + 2 per unit.\',\n' +
      '  description: \'...\',\n' +
      '  bid: function (state, rng) {\n' +
      '    if (state.size &gt; state.capacity) return null;\n' +
      '    var bid = state.cost + 2 * state.size;\n' +
      '    return bid &lt;= state.ceiling ? bid : null;\n' +
      '  },\n' +
      '}</pre>' +
      '<h3>Adding your bot</h3>' +
      '<ol class="steps">' +
      '<li>Open <code class="inline">game/engine.js</code> and add an entry like the one above to the <code class="inline">BOTS</code> array.</li>' +
      '<li>Reload <code class="inline">game/index.html</code> — your bot appears in every selector, the leaderboard and version comparison automatically.</li>' +
      '<li>To compare two versions, add both (e.g. <code class="inline">my-bot-v1</code>, <code class="inline">my-bot-v2</code>) and pick them on the Version comparison screen.</li>' +
      '<li>Run <code class="inline">node tests/engine.test.mjs</code> to verify determinism and the rules still hold.</li>' +
      '</ol>' +
      '<h3>Rules recap</h3>' +
      '<ul class="plain">' +
      '<li><b>30 orders</b> per leg, size 1–5, ceiling 8–28, cost 3 per unit, <b>24 capacity</b> per bot per leg.</li>' +
      '<li>Lowest valid bid wins and earns <b>bid − cost</b>; equal bids go to <b>seat A</b>.</li>' +
      '<li>The same 30 orders are played twice with <b>seats swapped</b>; higher total wins, equal totals draw.</li>' +
      '<li>Same seed + same two bots always produce the same duel log and hash.</li>' +
      '</ul></div>' +
      '<div class="panel"><h2>Duel log — export &amp; import</h2>' +
      '<p class="subtle">Export the current arena duel as JSON (seed, bots, all 60 orders, bids, ' +
      'capacities, scores and the log hash). Import validates the structure, recomputes the hash and ' +
      'replays seed + bots to confirm the log is genuine, then opens it in Replay.</p>' +
      '<div class="transport" style="margin-bottom:10px">' +
      '<button class="btn primary" id="dev-export">Export arena duel</button>' +
      '<button class="btn" id="dev-download">Download JSON</button>' +
      '<button class="btn" id="dev-copy">Copy</button></div>' +
      '<textarea id="dev-json" spellcheck="false" placeholder="Exported duel JSON appears here — or paste a duel log to import it."></textarea>' +
      '<div class="transport" style="margin-top:10px">' +
      '<button class="btn primary" id="dev-import">Import &amp; verify</button>' +
      '<label class="btn" for="dev-file" style="cursor:pointer">Import from file…</label>' +
      '<input type="file" id="dev-file" accept=".json,application/json" style="display:none">' +
      '</div>' +
      '<p class="status-line" id="dev-status"></p>' +
      '<h3 style="margin-top:18px">Determinism</h3>' +
      '<p class="subtle">The order sequence comes from a seeded PRNG (mulberry32 over a string hash of the seed). ' +
      'The pseudo-random bot Zufall-fix receives a PRNG seeded from the duel seed, its id and the leg, so even ' +
      'its play replays exactly. The log hash (cyrb53 over the canonical JSON) is shown on the Arena and Replay ' +
      'screens — if two runs show the same hash, the duels are identical.</p>' +
      '</div></div>';

    function setStatus(text, ok) {
      var el = $('#dev-status');
      el.textContent = text;
      el.className = 'status-line ' + (ok ? 'ok' : 'err');
    }
    function exportDuelLogJson() {
      return E.exportDuelLogJson(arena.log);
    }
    $('#dev-export').addEventListener('click', function () {
      $('#dev-json').value = exportDuelLogJson();
      setStatus('Exported ' + botName(arena.log.botA) + ' vs ' + botName(arena.log.botB) +
        ', seed ' + arena.log.seed + ', hash ' + E.shortHash(arena.log) + '.', true);
    });
    $('#dev-download').addEventListener('click', function () {
      var blob = new Blob([exportDuelLogJson()], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'botarena-' + arena.log.seed + '-' + E.shortHash(arena.log) + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    });
    $('#dev-copy').addEventListener('click', function () {
      var text = exportDuelLogJson();
      $('#dev-json').value = text;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(
          function () { setStatus('Copied duel JSON to the clipboard.', true); },
          function () { setStatus('Clipboard unavailable — the JSON is in the text box, copy it manually.', false); }
        );
      } else {
        setStatus('Clipboard unavailable — the JSON is in the text box, copy it manually.', false);
      }
    });
    function importDuelLogJson(text) {
      var result = E.importDuelLogJson(text);
      if (!result.ok) {
        setStatus(result.parseError
          ? 'Import failed: ' + result.errors.join(' ').replace(/^Not valid JSON/, 'not valid JSON')
          : 'Import rejected: ' + result.errors.join(' '), false);
        return;
      }
      var obj = result.log;
      replay.log = obj;
      replay.revealed = TOTAL_STEPS;
      rememberDuel(obj);
      setStatus('Verified: hash ' + E.shortHash(obj) + ' recomputes and seed + bots replay to the identical log. Opening in Replay…', true);
      setTimeout(function () { showScreen('replay'); }, 450);
    }
    $('#dev-import').addEventListener('click', function () { importDuelLogJson($('#dev-json').value); });
    $('#dev-file').addEventListener('change', function (ev) {
      var file = ev.target.files && ev.target.files[0];
      if (!file) return;
      file.text().then(function (text) {
        $('#dev-json').value = text;
        importDuelLogJson(text);
      });
    });
  }

  /* ---------------- navigation & init ---------------- */
  var rendered = {};
  function showScreen(name) {
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (tab) {
      tab.classList.toggle('is-active', tab.getAttribute('data-screen') === name);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.screen'), function (section) {
      section.classList.toggle('is-active', section.id === 'screen-' + name);
    });
    if (name !== 'arena') stopArena();
    if (name === 'arena') renderArena();
    else if (name === 'replay') renderReplay();
    else if (name === 'leaderboard') renderLeaderboard();
    else if (name === 'compare') renderCompare();
    else if (name === 'developer') renderDeveloper();
    rendered[name] = true;
  }

  function init() {
    var q = params();
    var a = E.botById(q.get('a')) ? q.get('a') : 'taktik-v2';
    var b = E.botById(q.get('b')) ? q.get('b') : 'marge';
    if (a === b) b = E.BOTS.filter(function (x) { return x.id !== a; })[0].id;
    var seed = q.get('seed') || 'arena-001';
    arena.log = E.runDuel(a, b, seed);
    arena.revealed = q.has('step') ? clampStep(q.get('step')) : 0;
    replay.log = E.runDuel(a, b, seed);
    replay.revealed = q.has('step') ? clampStep(q.get('step')) : TOTAL_STEPS;
    rememberDuel(replay.log);
    if (E.botById(q.get('x'))) compareState.x = q.get('x');
    if (E.botById(q.get('y'))) compareState.y = q.get('y');

    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (tab) {
      tab.addEventListener('click', function () { showScreen(tab.getAttribute('data-screen')); });
    });

    var screen = q.get('screen') || 'arena';
    if (['arena', 'replay', 'leaderboard', 'compare', 'developer'].indexOf(screen) < 0) screen = 'arena';
    showScreen(screen);
  }

  document.addEventListener('DOMContentLoaded', init);
})();

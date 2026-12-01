// Night Radar v3 — dashboard logic.
// Everything on the page is derived from window.RADAR (data.js, written by
// main.ts from the sealed snapshot): no protocol name, rank or value is
// hardcoded here, so the screenshots and the code agree by construction.

(function () {
  'use strict';
  var D = window.RADAR;
  var rows = D.rows;
  var bySlug = {};
  rows.forEach(function (r) { bySlug[r.slug] = r; });
  var maxImplied = rows.length ? rows[0].implied : 1;

  // --- formatting helpers -------------------------------------------------
  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function money(n) {
    if (n === null || n === undefined) return '—';
    var a = Math.abs(n);
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function pct(v) {
    if (v === null || v === undefined) return '—';
    var s = v >= 0 ? '+' : '';
    return s + v.toFixed(1) + '%';
  }
  function ageText(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days < 60) return days + 'd';
    if (days < 730) return Math.round(days / 30.44) + ' mo';
    return (days / 365).toFixed(1) + ' y';
  }
  function clsBadge(cls) {
    var label = cls === 'watchlist' ? 'watchlist'
      : cls === 'independent' ? 'independent' : 'product-linked';
    return '<span class="badge b-' + cls + '">' + label + '</span>';
  }
  function chgCell(v) {
    if (v === null || v === undefined) return '<span class="dim">—</span>';
    return '<span class="' + (v >= 0 ? 'pos' : 'neg') + '">' + pct(v) + '</span>';
  }
  function peersText(n, category) {
    if (n === 0) return 'no tokenized ' + esc(category) + ' peers (market median used)';
    return n + ' tokenized ' + esc(category) + (n === 1 ? ' peer' : ' peers');
  }

  // --- header + stats -------------------------------------------------------
  function renderHeader() {
    var s = D.stats;
    document.getElementById('snapline').innerHTML =
      'snapshot <b>' + esc(D.asOf) + '</b> · DefiLlama sealed input<br>' +
      'watchlist floor <b>' + money(D.floor) + '</b> · market median ratio <b>' +
      D.overallRatio.toFixed(3) + '</b>';
    var cards = [
      [String(s.preToken), 'pre-token protocols', 'ranked on this board'],
      [money(s.preTvl), 'combined TVL', 'across all ' + s.preToken + ' rows'],
      [String(s.watchlist), 'house watchlist', 'the floor, fully covered'],
      [String(s.classCounts.independent), 'independent candidates', 'below the floor, still ranked'],
      [String(s.classCounts.product), 'product-linked', 'flagged, ranked by the same model'],
      [money(s.topImplied), 'top implied value', rows.length ? esc(rows[0].name) : ''],
    ];
    document.getElementById('stats').innerHTML = cards.map(function (c) {
      return '<div class="stat"><div class="v">' + c[0] + '</div>' +
        '<div class="k">' + c[1] + '</div><div class="s">' + c[2] + '</div></div>';
    }).join('');
  }

  // --- board ----------------------------------------------------------------
  var COLUMNS = [
    { key: 'rank', label: '#', num: true },
    { key: 'name', label: 'Protocol' },
    { key: 'cls', label: 'Class' },
    { key: 'category', label: 'Category' },
    { key: 'chain', label: 'Chains' },
    { key: 'tvl', label: 'TVL', num: true },
    { key: 'chg', label: '7d %', num: true },
    { key: 'age', label: 'Age', num: true },
    { key: 'ratio', label: 'Ratio', num: true },
    { key: 'implied', label: 'Implied value', num: true },
    { key: 'bar', label: '', num: false },
  ];
  var sortState = { key: 'rank', dir: 1 };

  function renderHead() {
    document.getElementById('board-head').innerHTML = COLUMNS.map(function (c) {
      var arrow = '';
      if (sortState.key === c.key) {
        arrow = ' <span class="arrow">' + (sortState.dir === 1 ? '▲' : '▼') + '</span>';
      }
      var sortable = c.key !== 'bar';
      return '<th class="' + (c.num ? 'num ' : '') + (sortable ? 'sortable' : '') +
        '" data-key="' + c.key + '">' + c.label + arrow + '</th>';
    }).join('');
    document.querySelectorAll('#board-head th.sortable').forEach(function (th) {
      th.addEventListener('click', function () {
        var k = th.getAttribute('data-key');
        if (sortState.key === k) sortState.dir = -sortState.dir;
        else { sortState.key = k; sortState.dir = (k === 'name' || k === 'cls' || k === 'category' || k === 'chain') ? 1 : -1; }
        if (k === 'rank') sortState.dir = sortState.key === 'rank' ? sortState.dir : 1;
        renderHead();
        renderBoard();
      });
    });
  }

  function rowHtml(r) {
    var chains = r.chains.length > 1
      ? esc(r.chain) + ' <span class="dim">+' + (r.chains.length - 1) + '</span>'
      : esc(r.chain);
    var barW = Math.max(1.5, (r.implied / maxImplied) * 100);
    return '<tr data-slug="' + esc(r.slug) + '">' +
      '<td class="rank' + (r.rank <= 3 ? ' top' : '') + '">' + r.rank + '</td>' +
      '<td class="name">' + esc(r.name) + '<span class="slug">' + esc(r.slug) + '</span></td>' +
      '<td>' + clsBadge(r.cls) + '</td>' +
      '<td>' + esc(r.category) + '</td>' +
      '<td class="chains">' + chains + '</td>' +
      '<td class="num">' + money(r.tvl) + '</td>' +
      '<td class="num">' + chgCell(r.chg) + '</td>' +
      '<td class="num">' + ageText(r.age) + '</td>' +
      '<td class="num">' + r.ratio.toFixed(2) + '</td>' +
      '<td class="num implied">' + money(r.implied) + '</td>' +
      '<td class="bar-cell"><div class="bar"><i style="width:' + barW.toFixed(1) + '%"></i></div></td>' +
      '</tr>';
  }

  function passesFilters(r, f) {
    if (f.q) {
      var hay = (r.name + ' ' + r.slug).toLowerCase();
      if (hay.indexOf(f.q) === -1) return false;
    }
    if (f.cls && r.cls !== f.cls) return false;
    if (f.cat && r.category !== f.cat) return false;
    if (f.chain && r.chains.indexOf(f.chain) === -1) return false;
    if (f.tvl === '1e9' && r.tvl < 1e9) return false;
    if (f.tvl === '1e8' && (r.tvl < 1e8 || r.tvl >= 1e9)) return false;
    if (f.tvl === '5e7' && (r.tvl < 5e7 || r.tvl >= 1e8)) return false;
    if (f.tvl === '0' && r.tvl >= 5e7) return false;
    if (f.growth === 'surge' && !(r.chg !== null && r.chg > 10)) return false;
    if (f.growth === 'up' && !(r.chg !== null && r.chg > 0)) return false;
    if (f.growth === 'down' && !(r.chg !== null && r.chg < 0)) return false;
    if (f.growth === 'none' && r.chg !== null) return false;
    if (f.age === 'young' && !(r.age !== null && r.age <= 365)) return false;
    if (f.age === 'mid' && !(r.age !== null && r.age > 365 && r.age <= 1095)) return false;
    if (f.age === 'old' && !(r.age !== null && r.age > 1095)) return false;
    if (f.age === 'unknown' && r.age !== null) return false;
    return true;
  }

  function readFilters() {
    return {
      q: document.getElementById('f-q').value.trim().toLowerCase(),
      cls: document.getElementById('f-cls').value,
      cat: document.getElementById('f-cat').value,
      chain: document.getElementById('f-chain').value,
      tvl: document.getElementById('f-tvl').value,
      growth: document.getElementById('f-growth').value,
      age: document.getElementById('f-age').value,
    };
  }

  function compareRows(a, b) {
    var k = sortState.key;
    var va = a[k], vb = b[k];
    if (va === null || va === undefined) va = -Infinity;
    if (vb === null || vb === undefined) vb = -Infinity;
    var c;
    if (typeof va === 'string') c = va < vb ? -1 : va > vb ? 1 : 0;
    else c = va - vb;
    if (c === 0) c = a.rank - b.rank;
    return c * sortState.dir;
  }

  function renderBoard() {
    var f = readFilters();
    var list = rows.filter(function (r) { return passesFilters(r, f); });
    list.sort(compareRows);
    document.getElementById('board-body').innerHTML = list.map(rowHtml).join('');
    document.getElementById('f-count').textContent =
      list.length + ' of ' + rows.length + ' protocols';
    document.querySelectorAll('#board-body tr').forEach(function (tr) {
      tr.addEventListener('click', function () {
        location.hash = '#detail/' + tr.getAttribute('data-slug');
      });
    });
  }

  function populateFilterOptions() {
    var cats = {};
    rows.forEach(function (r) { cats[r.category] = (cats[r.category] || 0) + 1; });
    var catNames = Object.keys(cats).sort();
    document.getElementById('f-cat').innerHTML =
      '<option value="">All categories</option>' + catNames.map(function (c) {
        return '<option value="' + esc(c) + '">' + esc(c) + ' (' + cats[c] + ')</option>';
      }).join('');
    document.getElementById('f-chain').innerHTML =
      '<option value="">All chains</option>' + D.chains.map(function (c) {
        return '<option value="' + esc(c.name) + '">' + esc(c.name) + ' (' + c.n + ')</option>';
      }).join('');
  }

  // --- detail view ------------------------------------------------------------
  function waterfallHtml(r) {
    var v0 = r.tvl;
    var v1 = v0 * r.ratio;
    var v2 = v1 * r.momentum;
    var v3 = r.implied;
    var max = Math.max(v0, v1, v2, v3);
    function bar(cls, label, mult, val) {
      var w = Math.max(1.5, (val / max) * 100);
      return '<div class="wf-row"><span class="lbl">' + label + '</span>' +
        '<div class="wf-bar ' + cls + '"><i style="width:' + w.toFixed(1) + '%"></i></div>' +
        '<span class="val">' + mult + '</span></div>';
    }
    return '<div class="waterfall">' +
      bar('wf-tvl', 'TVL', money(v0), v0) +
      bar('wf-ratio', '× category ratio', '×' + r.ratio.toFixed(3), v1) +
      bar('wf-mom', '× momentum', '×' + r.momentum.toFixed(3), v2) +
      bar('wf-age', '× age factor', '×' + r.ageF.toFixed(3), v3) +
      bar('wf-final', 'Implied value', money(v3), v3) +
      '<p class="wf-note">Category ratio ' + r.ratio.toFixed(3) + ' from ' +
      peersText(r.ratioN, r.category) + ' (shrunk toward the market median ' +
      D.overallRatio.toFixed(3) + '). Momentum from ' +
      (r.chg === null ? 'no reported 7-day change (neutral 1.0)' : pct(r.chg) + ' in 7 days, clamped') +
      '. Age factor from ' +
      (r.age === null ? 'no tracking start recorded (neutral 1.0)' : r.age + ' days tracked') + '.</p></div>';
  }

  function pathSvg(r) {
    var W = 560, H = 120, pad = 8;
    var pts = [];
    var note;
    if (r.chg === null || r.chg <= -99.9) {
      for (var i = 0; i < 8; i++) pts.push(r.tvl);
      note = 'No 7-day change reported in the snapshot; the path is shown flat.';
    } else {
      var start = r.tvl / (1 + r.chg / 100);
      for (var j = 0; j < 8; j++) {
        pts.push(start * Math.pow(r.tvl / start, j / 7));
      }
      note = '7-day TVL path implied by the snapshot change figure (' + pct(r.chg) +
        '): ' + money(pts[0]) + ' → ' + money(r.tvl) + '. The snapshot carries the two ends; the path between them is interpolated.';
    }
    var lo = Math.min.apply(null, pts), hi = Math.max.apply(null, pts);
    if (hi - lo < hi * 0.02) { var mid = (hi + lo) / 2; lo = mid * 0.99; hi = mid * 1.01; }
    var coords = pts.map(function (v, i) {
      var x = pad + (i / 7) * (W - pad * 2);
      var y = H - pad - ((v - lo) / (hi - lo)) * (H - pad * 2);
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
    var color = (r.chg !== null && r.chg < 0) ? '#f26d6d' : '#4ade80';
    return '<figure class="spark"><svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="7-day TVL path">' +
      '<polyline points="' + coords + '" fill="none" stroke="' + color + '" stroke-width="2.5"/>' +
      '<circle cx="' + pad + '" cy="' + (H - pad - ((pts[0] - lo) / (hi - lo)) * (H - pad * 2)).toFixed(1) + '" r="3.5" fill="' + color + '"/>' +
      '<circle cx="' + (W - pad) + '" cy="' + (H - pad - ((pts[7] - lo) / (hi - lo)) * (H - pad * 2)).toFixed(1) + '" r="3.5" fill="' + color + '"/>' +
      '</svg><figcaption>' + note + '</figcaption></figure>';
  }

  function tierHtml(r) {
    var tiers = [
      ['$50', 'Starter — one market, learn the flow, minimal gas exposure.'],
      ['$200', 'Standard — two markets or pools, weekly touches, 90-day history.'],
      ['$1,000', 'Full size — the whole plan below, monthly compounding, exit rules armed.'],
    ];
    return '<div class="tiers">' + tiers.map(function (t) {
      return '<div class="tier"><div class="amt">' + t[0] + '</div><div class="what">' + t[1] + '</div></div>';
    }).join('') + '</div>';
  }

  function renderDetail(slug) {
    var r = bySlug[slug];
    var el = document.getElementById('detail');
    if (!r) { el.innerHTML = '<p class="dim">Protocol not found.</p>'; return; }
    var chains = r.chains.map(esc).join(', ');
    var facts =
      '<div class="kv">' +
      '<div><div class="k">Implied launch value</div><div class="v" style="color:var(--amber)">' + money(r.implied) + '</div></div>' +
      '<div><div class="k">Board rank</div><div class="v">#' + r.rank + ' <small>of ' + rows.length + '</small></div></div>' +
      '<div><div class="k">TVL</div><div class="v">' + money(r.tvl) + '</div></div>' +
      '<div><div class="k">7-day change</div><div class="v">' + chgCell(r.chg) + '</div></div>' +
      '<div><div class="k">Tracked since</div><div class="v">' + (r.listed ? esc(r.listed) : 'not recorded') +
      ' <small>(' + ageText(r.age) + ')</small></div></div>' +
      '<div><div class="k">Category</div><div class="v">' + esc(r.category) + '</div></div>' +
      '<div><div class="k">Chains</div><div class="v" style="font-size:13px">' + chains + '</div></div>' +
      '<div><div class="k">Signal class</div><div class="v">' + clsBadge(r.cls) + '</div></div>' +
      '</div>';
    var steps = '<ol class="farm-steps">' + r.farm.map(function (s) {
      return '<li>' + esc(s) + '</li>';
    }).join('') + '</ol>';
    var meta = '<div class="plan-meta">' +
      '<span>Setup day: <b>≈' + r.setupMin + ' min</b></span>' +
      '<span>Upkeep: <b>≈' + r.weeklyMin + ' min/week</b></span>' +
      '<span>Gas per action on ' + esc(r.chain) + ': <b>' + esc(r.gas) + '</b></span>' +
      '<span>Plan family: <b>' + esc(r.family) + '</b></span></div>';
    el.innerHTML =
      '<div class="detail-head"><h2>' + esc(r.name) + '</h2>' + clsBadge(r.cls) +
      '<span class="rankline">rank #' + r.rank + ' · implied ' + money(r.implied) + '</span></div>' +
      '<div class="detail-grid">' +
      '<div class="panel"><h3>Signal</h3>' + facts + pathSvg(r) + '</div>' +
      '<div class="panel"><h3>How the value is built</h3>' + waterfallHtml(r) + '</div>' +
      '</div>' +
      '<div class="panel" style="margin-top:16px"><h3>Farm plan — ' + esc(r.name) + '</h3>' +
      tierHtml(r) + steps + meta + '</div>';
  }

  // --- other views --------------------------------------------------------------
  function miniHead() {
    return '<th class="num">#</th><th>Protocol</th><th>Class</th><th>Category</th>' +
      '<th class="num">TVL</th><th class="num">7d %</th><th class="num">Age</th>' +
      '<th class="num">Implied</th>';
  }
  function miniRow(r) {
    return '<tr data-slug="' + esc(r.slug) + '">' +
      '<td class="rank num">' + r.rank + '</td>' +
      '<td class="name">' + esc(r.name) + '</td>' +
      '<td>' + clsBadge(r.cls) + '</td>' +
      '<td>' + esc(r.category) + '</td>' +
      '<td class="num">' + money(r.tvl) + '</td>' +
      '<td class="num">' + chgCell(r.chg) + '</td>' +
      '<td class="num">' + ageText(r.age) + '</td>' +
      '<td class="num implied">' + money(r.implied) + '</td></tr>';
  }
  function wireRows(tbodyId) {
    document.querySelectorAll('#' + tbodyId + ' tr').forEach(function (tr) {
      tr.addEventListener('click', function () {
        location.hash = '#detail/' + tr.getAttribute('data-slug');
      });
    });
  }

  function renderMomentum() {
    var top = rows
      .filter(function (r) { return r.cls !== 'product'; })
      .map(function (r) { return { r: r, score: r.implied * r.momentum }; })
      .sort(function (a, b) { return b.score - a.score; })
      .slice(0, 10);
    document.getElementById('momentum').innerHTML = top.map(function (x, i) {
      var r = x.r;
      return '<div class="card" data-slug="' + esc(r.slug) + '">' +
        '<div class="row1"><span class="nm">' + (i + 1) + '. ' + esc(r.name) + '</span>' +
        '<span class="score">' + money(x.score) + '</span></div>' +
        '<div class="meta">' + clsBadge(r.cls) + ' ' + esc(r.category) + ' · board rank <b>#' + r.rank + '</b></div>' +
        '<div class="meta">Implied <b>' + money(r.implied) + '</b> × momentum <b>' + r.momentum.toFixed(2) +
        '</b> (' + pct(r.chg) + ' in 7 days) · TVL <b>' + money(r.tvl) + '</b> · tracked <b>' +
        ageText(r.age) + '</b></div></div>';
    }).join('');
    document.querySelectorAll('#momentum .card').forEach(function (card) {
      card.addEventListener('click', function () {
        location.hash = '#detail/' + card.getAttribute('data-slug');
      });
    });
  }

  function renderWatchlist() {
    document.querySelector('#view-watchlist .mini-head').innerHTML = miniHead();
    var list = rows.filter(function (r) { return r.cls === 'watchlist'; });
    document.getElementById('watchlist-body').innerHTML = list.map(miniRow).join('');
    wireRows('watchlist-body');
  }

  function renderRecent() {
    document.querySelector('#view-recent .mini-head').innerHTML = miniHead() + '<th>Listed</th>';
    var list = rows
      .filter(function (r) { return r.age !== null && r.age <= 365; })
      .sort(function (a, b) { return a.age - b.age; });
    document.getElementById('recent-body').innerHTML = list.map(function (r) {
      return miniRow(r).replace('</tr>', '<td>' + esc(r.listed || '—') + '</td></tr>');
    }).join('');
    wireRows('recent-body');
  }

  function renderTrading() {
    document.getElementById('trading-body').innerHTML = D.trading.map(function (t) {
      return '<tr><td class="name">' + esc(t.name) + '</td><td>' + esc(t.symbol || '—') + '</td>' +
        '<td>' + esc(t.category) + '</td><td class="num">' + money(t.tvl) + '</td>' +
        '<td class="num">' + money(t.mcap) + '</td><td class="num">' + t.ratio.toFixed(3) + '</td></tr>';
    }).join('');
    document.getElementById('cattable-body').innerHTML = D.categories.map(function (c) {
      return '<tr><td>' + esc(c.name) + '</td><td class="num">' + c.ratio.toFixed(3) + '</td>' +
        '<td class="num">' + (c.raw === null ? '—' : c.raw.toFixed(3)) + '</td>' +
        '<td class="num">' + c.n + '</td></tr>';
    }).join('');
  }

  function renderMethodology() {
    document.getElementById('examples').innerHTML = D.examples.map(function (e) {
      return '<div class="example"><div class="ex-head"><span class="nm">#' + e.rank + ' ' +
        esc(e.name) + '</span>' + clsBadge(e.cls) +
        '<span class="dim">' + esc(e.category) + '</span></div>' +
        '<div class="arith">' + money(e.tvl) + ' TVL × ' + e.ratio.toFixed(3) + ' ratio × ' +
        e.momentum.toFixed(3) + ' momentum × ' + e.ageF.toFixed(3) + ' age = <b>' +
        money(e.implied) + '</b></div>' +
        '<div class="parts">Ratio from ' + peersText(e.ratioN, e.category) +
        ', shrunk toward the market median ' + D.overallRatio.toFixed(3) +
        '. Momentum from ' + (e.chg === null ? 'no reported change' : pct(e.chg) + ' in 7 days') +
        '. Age factor from ' + (e.age === null ? 'no tracking start recorded' : e.age + ' days tracked') + '.</div></div>';
    }).join('');
  }

  // --- routing + wiring ---------------------------------------------------------
  var VIEWS = ['board', 'detail', 'momentum', 'watchlist', 'recent', 'trading', 'methodology'];

  function showView(name) {
    VIEWS.forEach(function (v) {
      document.getElementById('view-' + v).classList.toggle('hidden', v !== name);
    });
    document.querySelectorAll('#tabs .tab').forEach(function (t) {
      t.classList.toggle('active', t.getAttribute('data-view') === name);
    });
    window.scrollTo(0, 0);
  }

  function route() {
    var h = location.hash.replace(/^#/, '');
    if (h.indexOf('detail/') === 0) {
      renderDetail(decodeURIComponent(h.slice('detail/'.length)));
      showView('detail');
    } else if (VIEWS.indexOf(h) !== -1 && h !== 'detail') {
      showView(h);
    } else {
      showView('board');
    }
  }

  function init() {
    renderHeader();
    populateFilterOptions();
    renderHead();
    renderBoard();
    renderMomentum();
    renderWatchlist();
    renderRecent();
    renderTrading();
    renderMethodology();

    document.querySelectorAll('#tabs .tab').forEach(function (t) {
      t.addEventListener('click', function () {
        location.hash = '#' + t.getAttribute('data-view');
      });
    });
    document.querySelectorAll('[data-goto]').forEach(function (b) {
      b.addEventListener('click', function () {
        location.hash = '#' + b.getAttribute('data-goto');
      });
    });
    document.getElementById('detail-back').addEventListener('click', function () {
      location.hash = '#board';
    });
    ['f-q', 'f-cls', 'f-cat', 'f-chain', 'f-tvl', 'f-growth', 'f-age'].forEach(function (id) {
      document.getElementById(id).addEventListener('input', renderBoard);
      document.getElementById(id).addEventListener('change', renderBoard);
    });
    document.getElementById('f-reset').addEventListener('click', function () {
      ['f-q', 'f-cls', 'f-cat', 'f-chain', 'f-tvl', 'f-growth', 'f-age'].forEach(function (id) {
        document.getElementById(id).value = '';
      });
      sortState = { key: 'rank', dir: 1 };
      renderHead();
      renderBoard();
    });
    window.addEventListener('hashchange', route);
    route();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

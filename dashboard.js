// ---------- Config ----------

const STATS = [
  { key: 'PTS', label: 'Points' },
  { key: 'REB', label: 'Rebounds' },
  { key: 'AST', label: 'Assists' },
  { key: 'FG3M', label: '3PT Made' },
  { key: 'STL', label: 'Steals' },
  { key: 'BLK', label: 'Blocks' },
  { key: 'TOV', label: 'Turnovers' },
];

const TIER_ORDER = { lock: 0, strong: 1, lean: 2 };

// ---------- Confidence tier logic (pure) ----------

function getStrength(rec) {
  if (!rec) return null;
  const upper = rec.toUpperCase();
  if (upper.includes('STRONG')) return 'STRONG';
  if (upper.includes('LEAN')) return 'LEAN';
  return null;
}

function getDirection(rec) {
  if (!rec) return null;
  const upper = rec.toUpperCase();
  if (upper.includes('OVER')) return 'OVER';
  if (upper.includes('UNDER')) return 'UNDER';
  return null;
}

function normalizeOppTier(oppTier) {
  if (!oppTier) return null;
  const upper = oppTier.toUpperCase();
  if (upper.includes('BOTTOM')) return 'BOTTOM';
  if (upper.includes('MIDDLE')) return 'MIDDLE';
  if (upper.includes('TOP')) return 'TOP';
  return null;
}

const TIER_MAP = {
  STRONG: {
    BOTTOM: { stars: 3, label: '⭐⭐⭐ LOCK', key: 'lock' },
    MIDDLE: { stars: 2, label: '⭐⭐ STRONG', key: 'strong' },
    TOP: { stars: 1, label: '⭐ LEAN', key: 'lean' },
  },
  LEAN: {
    BOTTOM: { stars: 2, label: '⭐⭐ STRONG', key: 'strong' },
    MIDDLE: { stars: 1, label: '⭐ LEAN', key: 'lean' },
    TOP: null,
  },
};

// ---------- Exclusion pre-filter (runs before getTier, gates what reaches it) ----------
// EDGE is read here for filtering only and must never be rendered/exposed in the DOM.
function passesFilters(stat, rec, edge, line) {
  const direction = getDirection(rec);
  if (stat === 'PTS' && direction === 'UNDER') return false;

  const edgeNum = parseFloat(edge);
  if (!Number.isNaN(edgeNum) && edgeNum >= 20 && edgeNum < 30) return false;

  // --- 4 heavy-hitter hide rules (overs only) ---
  if (direction === 'OVER') {
    const strength = getStrength(rec);
    const lineNum = parseFloat(line);

    // 1. Strong-tier overs (48.9% hit rate)
    if (strength === 'STRONG') return false;

    // 2. PTS overs under line 10 (44.8% hit rate)
    if (stat === 'PTS' && !Number.isNaN(lineNum) && lineNum < 10) return false;

    // 3. AST overs at line 6.5+ (34.9% hit rate)
    if (stat === 'AST' && !Number.isNaN(lineNum) && lineNum >= 6.5) return false;

    // 4. BLK overs at line 1.5 (40.9% hit rate)
    if (stat === 'BLK' && !Number.isNaN(lineNum) && lineNum === 1.5) return false;
  }

  return true;
}
// Single source of truth for the confidence-tier mapping. rec/oppTier are raw
// strings straight from the sheet; everything else is derived from this.
function getTier(rec, oppTier) {
  if (!oppTier) return getTierFromRec(rec);
  const strength = getStrength(rec);
  const opp = normalizeOppTier(oppTier);
  if (!strength || !opp) return null;
  return TIER_MAP[strength][opp] || null;
}

// NBA files have no opponent-tier columns; the model bakes the tier into the
// REC string itself ("🔒 LOCK OVER", "🔥 STRONG UNDER", "✅ LEAN OVER").
// CHECK / PASS / NO LINE are not picks.
const REC_TIERS = {
  LOCK: { stars: 3, label: '⭐⭐⭐ LOCK', key: 'lock' },
  STRONG: { stars: 2, label: '⭐⭐ STRONG', key: 'strong' },
  LEAN: { stars: 1, label: '⭐ LEAN', key: 'lean' },
};

function getTierFromRec(rec) {
  if (!rec) return null;
  const upper = rec.toUpperCase();
  if (upper.includes('LOCK')) return REC_TIERS.LOCK;
  if (upper.includes('STRONG')) return REC_TIERS.STRONG;
  if (upper.includes('LEAN')) return REC_TIERS.LEAN;
  return null;
}

function getReasoning(normalizedOppTier, statLabel) {
  switch (normalizedOppTier) {
    case 'BOTTOM':
      return `Weak matchup: opponent allows a lot of ${statLabel.toLowerCase()} to this position.`;
    case 'MIDDLE':
      return 'Average matchup.';
    case 'TOP':
      return `Tough matchup: opponent defends ${statLabel.toLowerCase()} well.`;
    default:
      return '';
  }
}

// ---------- CSV parsing ----------

function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const cleanRows = rows.filter((r) => !(r.length === 1 && r[0] === ''));
  if (cleanRows.length < 2) return [];

  const [header, ...dataRows] = cleanRows;
  const trimmedHeader = header.map((h) => h.trim());

  return dataRows.map((r) => {
    const obj = {};
    trimmedHeader.forEach((h, idx) => {
      obj[h] = (r[idx] ?? '').trim();
    });
    return obj;
  });
}

// ---------- Row -> pick cards ----------

function buildPicks(rows) {
  const picks = [];

  rows.forEach((row, rowIndex) => {
    const player = row.PLAYER || '';
    const opponent = row.OPP_ABBR || row.OPPONENT || row.OPP || '';

    STATS.forEach(({ key, label }) => {
      const line = row[`${key}_LINE`];
      const rec = row[`${key}_REC`];
      const edge = row[`${key}_EDGE`];
      const projection = row[key];
      const oppTierRaw = row[`${key}_OPP_TIER`] || row[`ALLOW_${key}_TIER`] || '';

      if (!line || line === 'NA' || !rec) return;
      if (!passesFilters(key, rec, edge, line)) return;

      const tier = getTier(rec, oppTierRaw);
      if (!tier) return;

      const direction = getDirection(rec);
      if (!direction) return;

      picks.push({
        id: `${rowIndex}-${key}`,
        player,
        opponent,
        statKey: key,
        statLabel: label,
        line,
        direction,
        projection,
        tier,
        reasoning: getReasoning(normalizeOppTier(oppTierRaw), label),
      });
    });
  });

  picks.sort((a, b) => {
    const byTier = TIER_ORDER[a.tier.key] - TIER_ORDER[b.tier.key];
    if (byTier !== 0) return byTier;
    return a.player.localeCompare(b.player);
  });

  return picks;
}

// ---------- Data loading ----------
// Convention: the daily file is named data/nba_preds_YYYYMMDD.csv (or .json),
// where the date is the game date. Drop it in /data and the page picks it up
// with no code changes. Today's slate wins; otherwise the nearest upcoming
// slate (files are often printed days ahead), then the most recent past one.

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toDateStamp(date) {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`;
}

function toDashDateStamp(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

async function tryFetchJSON(path) {
  try {
    const res = await fetch(path, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

async function tryFetchCSV(path) {
  try {
    const res = await fetch(path, { cache: 'no-store' });
    if (!res.ok) return null;
    const text = await res.text();
    const rows = parseCSV(text);
    return rows.length ? rows : null;
  } catch {
    return null;
  }
}

const LOOKAHEAD_DAYS = 7;
const LOOKBACK_DAYS = 14;

async function loadForStamp(stamp) {
  return (
    (await tryFetchJSON(`data/nba_preds_${stamp}.json`)) ||
    (await tryFetchCSV(`data/nba_preds_${stamp}.csv`))
  );
}

async function loadRows() {
  const today = new Date();
  // Day offsets in priority order: today, +1..+7, then -1..-14.
  const offsets = [0];
  for (let i = 1; i <= LOOKAHEAD_DAYS; i++) offsets.push(i);
  for (let i = 1; i <= LOOKBACK_DAYS; i++) offsets.push(-i);

  const results = await Promise.all(
    offsets.map((offset) => {
      const d = new Date(today);
      d.setDate(today.getDate() + offset);
      return loadForStamp(toDateStamp(d));
    })
  );
  return results.find(Boolean) || null;
}

async function loadExcludedKeys(dateStr) {
  const stamp = dateStr || toDashDateStamp(new Date());
  const list = await tryFetchJSON(`data/suppressed_${stamp}.json`);
  return new Set(Array.isArray(list) ? list : []);
}

// ---------- Rendering ----------

const state = {
  allPicks: [],
  tierFilter: 'all',
  statFilter: 'all',
  viewMode: 'grid',
};

const els = {
  status: document.getElementById('status-message'),
  updated: document.getElementById('last-updated'),
  cards: document.getElementById('cards-container'),
  tierPills: document.getElementById('tier-pills'),
  statSelect: document.getElementById('stat-select'),
  viewToggle: document.getElementById('view-toggle'),
};

function formatLastUpdated(dateStr) {
  if (!dateStr) return 'Last updated: —';

  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    return `Last updated: ${dateStr}`;
  }
  const [y, m, d] = parts;
  const dataDate = new Date(y, m - 1, d);
  const now = new Date();
  const isToday =
    dataDate.getFullYear() === now.getFullYear() &&
    dataDate.getMonth() === now.getMonth() &&
    dataDate.getDate() === now.getDate();

  const label = isToday
    ? `Today, ${now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : dataDate.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

  return `Last updated: ${label}`;
}

function applyFilters() {
  return state.allPicks.filter((p) => {
    if (state.tierFilter !== 'all' && p.tier.key !== state.tierFilter) return false;
    if (state.statFilter !== 'all' && p.statKey !== state.statFilter) return false;
    return true;
  });
}

function buildCardNode(pick) {
  const card = document.createElement('article');
  card.className = `pick-card tier-${pick.tier.key}`;

  const badge = document.createElement('span');
  badge.className = `tier-badge ${pick.tier.key}`;
  badge.textContent = pick.tier.label;
  card.appendChild(badge);

  const head = document.createElement('div');
  head.className = 'pick-head';

  const name = document.createElement('span');
  name.className = 'player-name';
  name.textContent = pick.player;
  head.appendChild(name);


  if (pick.opponent) {
    const opp = document.createElement('span');
    opp.className = 'opponent';
    opp.textContent = `vs ${pick.opponent}`;
    head.appendChild(opp);
  }
  card.appendChild(head);

  const row = document.createElement('div');
  row.className = 'pick-row';

  const dirPill = document.createElement('span');
  dirPill.className = `direction-pill dir-${pick.direction.toLowerCase()}`;
  dirPill.textContent = pick.direction === 'OVER' ? '▲ OVER' : '▼ UNDER';
  row.appendChild(dirPill);

  const statLine = document.createElement('span');
  statLine.className = 'stat-line';
  statLine.textContent = `${pick.statKey} ${pick.direction} ${pick.line}`;
  row.appendChild(statLine);

  card.appendChild(row);

  const projNum = parseFloat(pick.projection);
  if (!Number.isNaN(projNum)) {
    const proj = document.createElement('p');
    proj.className = 'model-proj';
    proj.textContent = `Model projects ${projNum.toFixed(1)} ${pick.statKey}`;
    card.appendChild(proj);
  }

  if (pick.reasoning) {
    const reasoning = document.createElement('p');
    reasoning.className = 'reasoning';
    reasoning.textContent = pick.reasoning;
    card.appendChild(reasoning);
  }

  return card;
}

function render() {
  const filtered = applyFilters();
  els.cards.innerHTML = '';

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No picks match these filters.';
    els.cards.appendChild(empty);
    return;
  }

  filtered.forEach((pick) => els.cards.appendChild(buildCardNode(pick)));
}

function populateStatSelect() {
  STATS.forEach(({ key, label }) => {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = label;
    els.statSelect.appendChild(opt);
  });
}

function wireControls() {
  els.tierPills.addEventListener('click', (e) => {
    const btn = e.target.closest('.pill-btn');
    if (!btn) return;
    els.tierPills.querySelectorAll('.pill-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.tierFilter = btn.dataset.tier;
    render();
  });

  els.statSelect.addEventListener('change', () => {
    state.statFilter = els.statSelect.value;
    render();
  });

  els.viewToggle.addEventListener('click', (e) => {
    const btn = e.target.closest('.view-btn');
    if (!btn) return;
    els.viewToggle.querySelectorAll('.view-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.viewMode = btn.dataset.view;
    els.cards.classList.toggle('view-list', state.viewMode === 'list');
  });
}

async function init() {
  populateStatSelect();
  wireControls();

  const rows = await loadRows();
  if (!rows) {
    els.status.textContent = 'No picks available right now. Check back soon.';
    return;
  }

  const excluded = await loadExcludedKeys(rows[0] && rows[0].DATE);
  state.allPicks = buildPicks(rows).filter((p) => !excluded.has(`${p.player}:${p.statKey}`));
  els.updated.textContent = formatLastUpdated(rows[0] && rows[0].DATE);
  els.status.style.display = 'none';
  render();
}

init();

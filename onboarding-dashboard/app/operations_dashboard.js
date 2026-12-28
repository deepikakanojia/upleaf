/* ============================================================================
   Onboarding Operations — Command Center
   ----------------------------------------------------------------------------
   Reads window.ONBOARDING_DATA (built by build_nho_data.py) and derives EVERYTHING —
   cohort counts, monthly roll-ups, every chart, the needs-attention queue — at
   render time from the single `hires` array. Nothing is pre-aggregated, so a
   change in the spreadsheet flows through the whole dashboard on rebuild.

   Two deliberate corrections to the behaviour of the dashboard this replaces:
     * All text reaches the DOM through textContent / createTextNode, never
       through innerHTML concatenation. Tracker cells are untrusted input.
     * "Today" is the dataset's own reference date, not the browser clock in
       UTC, so the past / active / upcoming boundaries cannot drift a day.
   ========================================================================== */
(function () {
'use strict';

var DATA  = window.ONBOARDING_DATA || {};
var HIRES = (DATA.hires || []).slice();
var TODAY = DATA.referenceDate || '2026-09-11';

/* ------------------------------------------------------------------ utils */

// Minimal DOM builder. Strings become text nodes, so nothing from the
// spreadsheet is ever parsed as markup.
function h(tag, props, kids) {
  var n = document.createElement(tag);
  if (props) {
    Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k === 'html') throw new Error('html is not allowed — use text');
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else if (k === 'style') n.setAttribute('style', v);
      else if (v === true) n.setAttribute(k, '');
      else n.setAttribute(k, v);
    });
  }
  (kids || []).forEach(function (c) {
    if (c === null || c === undefined || c === false) return;
    n.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  });
  return n;
}
function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }

var MONTHS_LONG  = ['January','February','March','April','May','June',
                    'July','August','September','October','November','December'];
var MONTHS_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
var DOW = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

// Parse at local noon: an ISO date string is a calendar date, not an instant,
// and midnight parsing shifts it by a day in negative-offset timezones.
function d(iso) {
  if (!iso) return null;
  var t = new Date(String(iso).slice(0, 10) + 'T12:00:00');
  return isNaN(t.getTime()) ? null : t;   // a truthy but unparseable cell -> null, never NaN
}
function ym(iso) { return iso ? iso.slice(0, 7) : ''; }
function addDays(iso, n) {
  var t = d(iso); t.setDate(t.getDate() + n);
  return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate());
}
function pad(n) { return (n < 10 ? '0' : '') + n; }
function fmtShort(iso) {           // "Mon, Sep 14"
  var t = d(iso); if (!t) return '—';
  return DOW[t.getDay()] + ', ' + MONTHS_SHORT[t.getMonth()] + ' ' + t.getDate();
}
function fmtDay(iso) {             // "Sep 14"
  var t = d(iso); if (!t) return '—';
  return MONTHS_SHORT[t.getMonth()] + ' ' + t.getDate();
}
function fmtLong(iso) {            // "Monday, September 14, 2026"
  var t = d(iso); if (!t) return '—';
  var dows = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  return dows[t.getDay()] + ', ' + MONTHS_LONG[t.getMonth()] + ' ' + t.getDate() + ', ' + t.getFullYear();
}
function fmtMonth(key) {           // "September 2026"
  var p = String(key || '').split('-');
  var m = MONTHS_LONG[+p[1] - 1];
  return m ? m + ' ' + p[0] : 'No date';
}
function fmtMonthShort(key) {
  var p = String(key || '').split('-');
  var m = MONTHS_SHORT[+p[1] - 1];
  return m ? m + ' ' + p[0].slice(2) : 'No date';
}
function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
function initials(hire) {
  return ((hire.first || ' ')[0] + (hire.last || ' ')[0]).toUpperCase().trim() || '?';
}
function uniq(a) { return a.filter(function (v, i) { return a.indexOf(v) === i; }); }
function byCountDesc(o) {
  return Object.keys(o).sort(function (a, b) { return o[b] - o[a] || a.localeCompare(b); });
}
function tally(list, keyFn) {
  var out = {};
  list.forEach(function (x) {
    var k = keyFn(x);
    (Array.isArray(k) ? k : [k]).forEach(function (kk) { out[kk] = (out[kk] || 0) + 1; });
  });
  return out;
}

/* ------------------------------------------------- derived hire attributes */

// The six onboarding steps the tracker actually records. System access only
// counts once the hire has started — before day 1 a blank cell is expected, not a gap.
// A column the tracker does not carry is not the same as a step left undone.
// fieldsPresent records which logical columns each source actually had, so an
// untracked step drops off the ladder instead of reading as permanently 0%.
var PRESENT = DATA.fieldsPresent || {};
// LMS dates live in their own file (lms_data.js). Without that file the step is
// simply not tracked, so nobody is shown as late for data we do not have.
if (window.LMS_SETUP) {
  Object.keys(PRESENT).forEach(function (k) { if (PRESENT[k].indexOf('lmsSetup') === -1) PRESENT[k].push('lmsSetup'); });
  (DATA.hires || []).forEach(function (x) { x.lmsSetup = window.LMS_SETUP[x.name + '|' + x.startDate] || ''; });
}
// Per SOURCE, not unioned: the archive workbook carries a welcome-call column
// and the main tracker currently does not. Unioning them would flag every
// tracker hire as "welcome call not sent" for a column that never existed.
function trackedFor(field, source) {
  if (!field) return true;
  var cols = PRESENT[source];
  if (!cols || !cols.length) return true;          // unknown provenance -> assume tracked
  var col = field === 'googleGroupDone' ? 'googleGroup' : field;   // derived from the URL column
  return cols.indexOf(col) !== -1;
}
function stepsFor(hire) {
  return STEPS.filter(function (s) { return trackedFor(s.key, hire.source); });
}

var STEPS = [
  { key: 'lmsSetup',         label: 'LMS setup',     icon: '▤' },
  { key: 'managerEmailSent', label: 'Manager notified', icon: '✉' },
  { key: 'welcomeCallSent',  label: 'Welcome call',  icon: '☎' },
  { key: 'slack',            label: 'Team channel',  icon: '#' },
  { key: 'googleGroupDone',  label: 'Google group',  icon: '◎' },
  { key: 'kitOrdered',       label: 'Kit',           icon: '▣' },
  { key: 'deviceShipDate',   label: 'Device',        icon: '▭' }
];
function hasStarted(hire) { return !!hire.startDate && hire.startDate <= TODAY; }
function stepDone(hire, key) { return !!hire[key]; }
function readiness(hire) {
  var steps = stepsFor(hire), done = 0;
  steps.forEach(function (s) { if (stepDone(hire, s.key)) done++; });
  return { done: done, total: steps.length };
}
function groupReadiness(list) {
  if (!list.length) return 0;
  var done = 0, total = 0;
  list.forEach(function (x) { var r = readiness(x); done += r.done; total += r.total; });
  return total ? Math.round(done / total * 100) : 0;
}

// A hire's "operational date" — the day the team must be ready for. Off-cycle
// hires are anchored to their real joining date, not the cohort they roll into.
function opDate(hire) { return hire.offCycle ? hire.startDate : (hire.cohortDate || hire.startDate); }
// A hire with neither a cohort nor a joining date has no place on any month,
// so it would silently vanish from the cohort view while still counting in the
// totals. These are surfaced in their own section instead.
function isUndated(hire) { return !opDate(hire); }

/* ---------------------------------------------------------- status system */

function cohortStatus(cohortDate, nextCohortDate) {
  if (!cohortDate) return 'upcoming';
  var windowEnd = addDays(cohortDate, 13);
  if (cohortDate <= TODAY && TODAY <= windowEnd) return 'active';
  if (cohortDate < TODAY) return 'completed';
  if (cohortDate === nextCohortDate) return 'next';
  return 'upcoming';
}
var STATUS_META = {
  active:    { label: 'Active',    cls: 'st-active',    icon: '●' },
  next:      { label: 'Next up',   cls: 'st-next',      icon: '▸' },
  upcoming:  { label: 'Upcoming',  cls: 'st-upcoming',  icon: '○' },
  completed: { label: 'Completed', cls: 'st-completed', icon: '✓' },
  offcycle:  { label: 'Off-cycle', cls: 'st-offcycle',  icon: '◆' },
  attention: { label: 'Attention', cls: 'st-attention', icon: '!' }
};
function statusBadge(key) {
  var m = STATUS_META[key] || STATUS_META.upcoming;
  return h('span', { class: 'st ' + m.cls }, [
    h('span', { class: 'dot', 'aria-hidden': 'true' }), m.label
  ]);
}

// First cohort on or after the reference date — computed once, order-independent.
function nextCohortDate() {
  var dates = uniq(HIRES.filter(function (x) { return !x.offCycle && x.cohortDate; })
                        .map(function (x) { return x.cohortDate; })).sort();
  for (var i = 0; i < dates.length; i++) if (dates[i] >= TODAY) return dates[i];
  return null;
}
var NEXT_COHORT = nextCohortDate();

/* --------------------------------------------------------- needs attention */

// Each rule is a precise condition over one hire. `window` limits a rule to
// hires the team can still act on: everything from two weeks ago onward.
var ACTION_WINDOW_START = addDays(TODAY, -14);
function inActionWindow(hire) {
  var day = opDate(hire);
  // An undated hire is always actionable — having no date IS the problem.
  if (!day) return true;
  return day >= ACTION_WINDOW_START;
}
var ATTENTION_RULES = ([
  { id: 'welcome',  sev: 'serious',  icon: '☎', title: 'Welcome call not sent',
    hint: 'Invitation still outstanding for an upcoming or in-flight employee.',
    field: 'welcomeCallSent',
    test: function (x) { return !x.welcomeCallSent; } },
  { id: 'slack',    sev: 'serious',  icon: '#', title: 'Team channel not set up',
    hint: 'Cohort channel membership not recorded in the tracker.',
    field: 'slack',
    test: function (x) { return !x.slack; } },
  { id: 'mgrmail',  sev: 'serious',  icon: '✉', title: 'Manager not notified',
    hint: 'The manager has not been briefed for this employee yet.',
    field: 'managerEmailSent',
    test: function (x) { return !x.managerEmailSent; } },
  { id: 'group',    sev: 'warning',  icon: '◎', title: 'Google Group not created',
    hint: 'No group link recorded against the cohort.',
    field: 'googleGroupDone',
    test: function (x) { return !x.googleGroupDone; } },
  { id: 'device',   sev: 'warning',  icon: '▭', title: 'Device information missing',
    hint: 'No ship date recorded — IT cannot confirm day-1 hardware.',
    field: 'deviceShipDate',
    test: function (x) { return !x.deviceShipDate; } },
  { id: 'kit',      sev: 'warning',  icon: '▣', title: 'Welcome kit not ordered',
    field: 'kitOrdered',
    test: function (x) { return !x.kitOrdered; } },
  { id: 'okta',     sev: 'critical', icon: '⚿', title: 'IT setup pending after start',
    hint: 'Employee has already started but system access has not been activated.',
    field: 'oktaActivated',
    test: function (x) { return hasStarted(x) && !x.oktaActivated; } },
  { id: 'lms',      sev: 'warning',  icon: '▤', title: 'LMS not set up',
    hint: 'No learning account yet, so training cannot start.',
    field: 'lmsSetup',
    test: function (x) { return !x.lmsSetup; } },
  { id: 'personal', sev: 'critical', icon: '✎', title: 'Personal email missing',
    hint: 'Pre-start communications cannot reach this employee.',
    field: 'personalEmail',
    test: function (x) { return !x.personalEmail; } },
  { id: 'manager',  sev: 'critical', icon: '☹', title: 'Manager information missing',
    hint: 'No manager name or email on the record.',
    field: 'managerName',
    test: function (x) { return !x.managerName || !x.managerEmail; } },
  { id: 'location', sev: 'warning',  icon: '⌖', title: 'Location missing',
    hint: 'Region routing and international handling cannot be determined.',
    field: 'location',
    test: function (x) { return !x.location; } },
  { id: 'nocohort', sev: 'critical', icon: '⊘', title: 'New employee not assigned to a cohort',
    hint: 'The employee would not appear on any cohort view.',
    field: 'cohortDate',
    test: function (x) { return !x.cohortDate; } }
]);
function attentionFor(list) {
  var pool = list.filter(inActionWindow);
  return ATTENTION_RULES.map(function (rule) {
    var hit = pool.filter(function (x) {
      return trackedFor(rule.field, x.source) && rule.test(x);
    });
    return { rule: rule, hires: hit, count: hit.length };
  }).filter(function (r) { return r.count > 0; });
}
function attentionCount(list) {
  return attentionFor(list).reduce(function (a, r) { return a + r.count; }, 0);
}
// A hire is "flagged" if any rule fires on it — used for the per-row indicator.
function hireFlags(hire) {
  if (!inActionWindow(hire)) return [];
  return ATTENTION_RULES.filter(function (r) {
    return trackedFor(r.field, hire.source) && r.test(hire);
  });
}

/* ------------------------------------------------------------------ state */

var state = {
  page: 'cohorts',
  month: null,            // 'YYYY-MM', or null for "all months"
  cohort: null,           // selected cohort/off-cycle date
  cohortKind: 'main',
  layout: 'batches',      // cohort page: 'batches' (current and upcoming, the default), 'list' or 'calendar'
  batch: null,            // batch opened there
  calDay: null,           // selected day in the calendar
  calKind: '',            // calendar colour chip: '', 'main' or 'offcycle'
  calPerson: null,        // person opened in the side panel; null = nobody
  query: '',              // global search
  cohortQuery: '',        // search inside a cohort
  role: null,             // role chip inside a cohort
  sessionId: null,
  sessionTab: 'upcoming',
  sessionReq: '',
  attentionRule: null,
  sessionQuery: '',
  sessionLayout: 'calendar',  // sessions page layout, then its month and selected day
  sessionMonth: null,
  sessionDay: null,
  sessionCohort: '',      // cohort date the sessions page is narrowed to, or '' for all
  plan: null,             // First 90 Days: person opened, their open step, then the list filters
  planStep: null,
  planNote: '',
  planMgr: '',
  planStatus: '',
  roi: { hires: 70, before: 10, after: 4, cost: 40 },
  exTab: 'manager',       // Analytics "Find people": how people are grouped, the search, the open group
  exQuery: '',
  exOpen: null,
  exSort: 'count',
  exPeople: {},           // people opened in that panel; several can be open at once
  all: {},                // lists the visitor asked to see in full, by list name
  planQuery: '',
  ftQuery: '',
  tbStage: '',            // Team and Bench: stage shown, bench reason, search and open duties
  tbReason: '',
  tbQuery: '',
  tbDuties: {},
  tbSupport: null,        // person open in the support check
  filtersOpen: false,
  filters: { kind: '', cohort: '', status: '', region: '', fn: '', dept: '', manager: '', recruiter: '', hrbp: '' }
};

function activeFilterCount() {
  return Object.keys(state.filters).filter(function (k) { return state.filters[k]; }).length;
}
// The filter row scopes every hire-derived number below it.
function applyFilters(list) {
  var f = state.filters;
  return list.filter(function (x) {
    if (f.kind === 'main' && x.offCycle) return false;
    if (f.kind === 'offcycle' && !x.offCycle) return false;
    if (f.kind === 'fast-track' && !x.pilot) return false;
    if (f.kind === 'nonus' && !x.nonUS) return false;
    if (f.cohort && x.cohortDate !== f.cohort) return false;
    if (f.status) {
      var s = x.offCycle ? 'offcycle' : cohortStatus(x.cohortDate, NEXT_COHORT);
      if (f.status === 'attention') { if (!hireFlags(x).length) return false; }
      else if (s !== f.status) return false;
    }
    if (f.region && x.region !== f.region) return false;
    if (f.fn && x.fn !== f.fn) return false;
    if (f.dept && (x.department || 'Not specified') !== f.dept) return false;
    if (f.manager && (x.managerName || 'No manager listed') !== f.manager) return false;
    if (f.recruiter && recruitersOf(x).indexOf(f.recruiter) === -1) return false;
    if (f.hrbp && (x.hrbp || 'Not assigned') !== f.hrbp) return false;
    return true;
  });
}
// One cell can credit several recruiters. Chart, filter and table all read it
// through here so a bar's count and its filtered result can never disagree.
function recruitersOf(hire) {
  var r = (hire.recruiter || '').trim();
  return r ? r.split(',').map(function (s) { return s.trim(); }).filter(Boolean) : ['Not listed'];
}

function searchMatch(hire, q) {
  if (!q) return true;
  return [hire.name, hire.jobTitle, hire.managerName, hire.recruiter, hire.hrbp,
          hire.department, hire.fn, hire.location, hire.workEmail, hire.personalEmail,
          hire.region, hire.pilotTrack]
    .join(' ').toLowerCase().indexOf(q.toLowerCase()) !== -1;
}

/* ------------------------------------------------------------- month model */

function monthsPresent() {
  return uniq(HIRES.map(function (x) { return ym(opDate(x)); }).filter(Boolean)).sort();
}
var ALL_MONTHS = monthsPresent();
function currentMonthKey() {
  var t = ym(TODAY);
  if (ALL_MONTHS.indexOf(t) !== -1) return t;
  for (var i = 0; i < ALL_MONTHS.length; i++) if (ALL_MONTHS[i] >= t) return ALL_MONTHS[i];
  return ALL_MONTHS[ALL_MONTHS.length - 1] || t;
}
function hiresInMonth(key, list) {
  return (list || HIRES).filter(function (x) { return ym(opDate(x)) === key; });
}
// Main cohorts in a month, as {date, hires[]} sorted by date.
function mainCohortsIn(list) {
  var by = {};
  list.filter(function (x) { return !x.offCycle && x.cohortDate; })
      .forEach(function (x) { (by[x.cohortDate] = by[x.cohortDate] || []).push(x); });
  return Object.keys(by).sort().map(function (k) { return { date: k, hires: by[k] }; });
}
function offCycleIn(list) {
  var by = {};
  list.filter(function (x) { return x.offCycle; })
      .forEach(function (x) { (by[x.startDate] = by[x.startDate] || []).push(x); });
  return Object.keys(by).sort().map(function (k) { return { date: k, hires: by[k] }; });
}

/* ---------------------------------------------------------------- tooltip */

var tipEl = document.getElementById('tip');
function showTip(ev, value, label) {
  clear(tipEl);
  tipEl.appendChild(h('div', { class: 'tv', text: String(value) }));
  if (label) tipEl.appendChild(h('div', { class: 'tl', text: label }));
  tipEl.style.opacity = '1';
  tipEl.setAttribute('aria-hidden', 'false');
  moveTip(ev);
}
function moveTip(ev) {
  var x = ev.clientX + 14, y = ev.clientY + 14;
  var r = tipEl.getBoundingClientRect();
  if (x + r.width > window.innerWidth - 8) x = ev.clientX - r.width - 14;
  if (y + r.height > window.innerHeight - 8) y = ev.clientY - r.height - 14;
  tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
}
function hideTip() {
  tipEl.style.opacity = '0';
  tipEl.setAttribute('aria-hidden', 'true');   // opacity alone keeps it announced
}
function attachTip(node, value, label) {
  node.addEventListener('pointerenter', function (e) { showTip(e, value, label); });
  node.addEventListener('pointermove', moveTip);
  node.addEventListener('pointerleave', hideTip);
  node.addEventListener('focus', function (e) {
    var r = node.getBoundingClientRect();
    showTip({ clientX: r.left + r.width / 2, clientY: r.top }, value, label);
  });
  node.addEventListener('blur', hideTip);
}

/* ----------------------------------------------------------------- charts */

// Horizontal bars: one series, one hue. Bars are scaled to the largest value,
// so length compares categories against the leader, not against a total.
function hbarChart(counts, opts) {
  opts = opts || {};
  var keys = byCountDesc(counts);
  if (opts.limit && keys.length > opts.limit) {
    var head = keys.slice(0, opts.limit);
    var tailSum = keys.slice(opts.limit).reduce(function (a, k) { return a + counts[k]; }, 0);
    counts = head.reduce(function (o, k) { o[k] = counts[k]; return o; }, {});
    var otherKey = tailSum ? 'Other (' + (keys.length - opts.limit) + ' more)' : null;
    keys = byCountDesc(counts);
    // The folded bucket is a remainder, not a category — it always sorts last,
    // however large it is, so it never reads as the leading category.
    if (otherKey) { counts[otherKey] = tailSum; keys.push(otherKey); }
  }
  var max = Math.max.apply(null, keys.map(function (k) { return counts[k]; }).concat([1]));
  var wrap = h('div', {});
  keys.forEach(function (k) {
    var pct = Math.max(1, Math.round(counts[k] / max * 100));
    var bar = h('div', { class: 'hbar', style: 'width:' + pct + '%' });
    var row = h('div', {
      class: 'hbar-row' + (opts.onPick ? ' clickable' : '') + (opts.selected === k ? ' sel' : ''),
      tabindex: opts.onPick ? '0' : null,
      role: opts.onPick ? 'button' : null
    }, [
      h('div', { class: 'hbar-label', title: k, text: k }),
      // The bar sits in its own bed so its width% resolves against the plot
      // area alone. Measuring against a flex row that also holds the value
      // label would shrink the longest bars and stop length encoding value.
      h('div', { class: 'hbar-track' }, [
        h('div', { class: 'hbar-bed' }, [bar]),
        h('span', { class: 'hbar-val', text: String(counts[k]) })
      ])
    ]);
    attachTip(row, counts[k] + ' ' + (counts[k] === 1 ? 'employee' : 'employees'), k);
    if (opts.onPick) {
      row.addEventListener('click', function () { opts.onPick(k); });
      row.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); opts.onPick(k); }
      });
    }
    wrap.appendChild(row);
  });
  if (!keys.length) wrap.appendChild(h('div', { class: 'empty', text: 'No data in the current selection.' }));
  return wrap;
}

// Columns over time — chronological, always ascending regardless of any
// other sort on the page.
function columnChart(counts, labelFn, emphasiseKey) {
  var keys = Object.keys(counts).sort();
  var max = Math.max.apply(null, keys.map(function (k) { return counts[k]; }).concat([1]));
  var chart = h('div', { class: 'col-chart' });
  keys.forEach(function (k) {
    // Emphasis, not a second series: one bar is picked out in the accent hue
    // and the rest share the primary. The emphasised bar is also named in the
    // caption, so the highlight is never the only thing saying which it is.
    var isNow = emphasiseKey && k === emphasiseKey;
    var when = !emphasiseKey ? '' : isNow ? ' now' : k < emphasiseKey ? ' past' : ' next';
    var bar = h('div', { class: 'col-bar' + when,
                         style: 'height:' + Math.max(2, Math.round(counts[k] / max * 130)) + 'px' });
    var item = h('div', { class: 'col-item' + (isNow ? ' now' : ''), tabindex: '0' }, [
      h('div', { class: 'col-num', text: String(counts[k]) }),
      h('div', { class: 'col-slot' }, [bar]),
      h('div', { class: 'col-lab', text: labelFn ? labelFn(k) : k })
    ]);
    attachTip(item, counts[k] + ' ' + (counts[k] === 1 ? 'employee' : 'employees'), labelFn ? labelFn(k) : k);
    chart.appendChild(item);
  });
  return h('div', {}, [emphasiseKey ? h('div', { class: 'col-key' }, [['past', 'Joined'], ['now', 'This month'], ['next', 'Coming up']].map(function (x) {
    return h('span', {}, [h('i', { class: 'col-bar ' + x[0], 'aria-hidden': 'true' }), x[1]]);
  })) : null, chart, h('div', { class: 'chart-base' })]);
}

/* ----------------------------------------- Analytics-page KPI-row pictograms
   Scoped to the top stat row of renderAnalytics() only — see statTile() near
   kpi() below. h() above always calls document.createElement, which cannot
   produce real (namespaced) SVG nodes, so the pictograms/rings here get their
   own tiny namespaced builder rather than reusing h(). */
function svgEl(tag, attrs, kids) {
  var n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  if (attrs) {
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      n.setAttribute(k, String(v));
    });
  }
  (kids || []).forEach(function (c) { n.appendChild(c); });
  return n;
}

// Solid, single-colour pictograms sized for the stat tiles. Each fill is
// currentColor, so .stat-icon's `color:var(--ink)` (CSS) is what actually
// paints them — no colour is set here.
function iconPeople() {
  return svgEl('svg', { viewBox: '0 0 24 24', width: '28', height: '28', 'aria-hidden': 'true' }, [
    svgEl('circle', { cx: '8', cy: '7.4', r: '3.3' }),
    svgEl('circle', { cx: '17.2', cy: '8.6', r: '2.6' }),
    svgEl('path', { d: 'M1.6 20.6c0-3.9 2.9-6.9 6.4-6.9s6.4 3 6.4 6.9v.4H1.6v-.4z' }),
    svgEl('path', { d: 'M14.9 14.6c2.8.5 4.9 3 4.9 6v.4h-4.2v-1.1c0-1.9-.5-3.7-1.5-5.1.28-.1.55-.17.8-.2z' })
  ]);
}
// Grid-of-squares — reads as "teams / org structure" without a chart library,
// following the same hand-rolled convention as hbarChart/columnChart above.
function iconTeams() {
  return svgEl('svg', { viewBox: '0 0 24 24', width: '28', height: '28', 'aria-hidden': 'true' }, [
    svgEl('rect', { x: '2',  y: '2',  width: '8.4', height: '8.4', rx: '1.6' }),
    svgEl('rect', { x: '13.6', y: '2',  width: '8.4', height: '8.4', rx: '1.6' }),
    svgEl('rect', { x: '2',  y: '13.6', width: '8.4', height: '8.4', rx: '1.6' }),
    svgEl('rect', { x: '13.6', y: '13.6', width: '8.4', height: '8.4', rx: '1.6' })
  ]);
}
// A single person + a chest badge — a deliberately different silhouette from
// iconPeople()'s two-person group, so "hiring managers" never reads as a
// duplicate of "total employees tracked".
function iconManager() {
  return svgEl('svg', { viewBox: '0 0 24 24', width: '28', height: '28', 'aria-hidden': 'true' }, [
    svgEl('circle', { cx: '12', cy: '7', r: '4' }),
    svgEl('path', { d: 'M3.5 21c0-4.7 3.8-8.5 8.5-8.5s8.5 3.8 8.5 8.5v.4h-17v-.4z' }),
    svgEl('rect', { x: '10.3', y: '15.4', width: '3.4', height: '4', rx: '.6' })
  ]);
}

// Hand-rolled ring meter — no chart library exists in this codebase (see
// hbarChart/columnChart above), so this is built the same way: plain SVG,
// derived at render time from numbers already computed by the caller.
// Track + arc are two stacked circles; stroke-dasharray/-dashoffset reveal
// `pct` of the arc, and rotating the whole SVG -90deg moves the start point
// from 3 o'clock to 12 o'clock, matching the reference screenshot. The
// percentage is placed as an absolutely-positioned HTML label (not SVG
// <text>) because SVG text is hard to make crisp/bold at this size.
function ring(pct, size) {
  size = size || 72;
  var stroke = 6;
  var r = size / 2 - stroke / 2 - 1;
  var c = 2 * Math.PI * r;
  var frac = Math.max(0, Math.min(100, pct)) / 100;
  var mid = size / 2;
  var svg = svgEl('svg', {
    width: size, height: size, viewBox: '0 0 ' + size + ' ' + size,
    style: 'display:block;transform:rotate(-90deg)'
  }, [
    svgEl('circle', { cx: mid, cy: mid, r: r, fill: 'none', stroke: 'var(--hairline)', 'stroke-width': stroke }),
    svgEl('circle', {
      cx: mid, cy: mid, r: r, fill: 'none', stroke: 'var(--c, var(--accent))', 'stroke-width': stroke,
      'stroke-linecap': 'round', 'stroke-dasharray': c, 'stroke-dashoffset': c * (1 - frac)
    })
  ]);
  var label = h('div', { class: 'stat-ring-label mono-n', text: (Math.round(pct * 10) / 10) + '%' });
  return h('div', { class: 'stat-ring', style: 'width:' + size + 'px;height:' + size + 'px' }, [svg, label]);
}

// Every chart ships a table view: the values stay reachable without hovering.
function chartCard(title, sub, chartNode, counts, colLabel, labelFn, chronological) {
  var tableWrap = h('div', { class: 'hidden' });
  // The table view is the accessible equivalent of the chart, so it has to
  // carry the same ordering the chart uses — chronological for a time series.
  var order = chronological ? Object.keys(counts).sort() : byCountDesc(counts);
  var rows = order.map(function (k) {
    return h('tr', {}, [h('td', { text: labelFn ? labelFn(k) : k }),
                        h('td', { class: 'num', text: String(counts[k]) })]);
  });
  tableWrap.appendChild(h('table', { class: 'dtable' }, [
    h('thead', {}, [h('tr', {}, [h('th', { text: colLabel || 'Category' }), h('th', { class: 'num', text: 'Employees' })])]),
    h('tbody', {}, rows)
  ]));
  var toggle = h('button', { class: 'chart-toggle', text: 'Table view' });
  toggle.addEventListener('click', function () {
    var showTable = chartNode.classList.toggle('hidden');
    tableWrap.classList.toggle('hidden', !showTable);
    toggle.textContent = showTable ? 'Chart view' : 'Table view';
  });
  return h('section', { class: 'card' }, [
    h('div', { class: 'card-h' }, [h('h3', { text: title }), sub ? h('span', { class: 'sub', text: sub }) : null, toggle]),
    h('div', { class: 'card-b' }, [chartNode, tableWrap])
  ]);
}

/* -------------------------------------------------------------- navigation */

var PAGES = [
  { id: 'cohorts',   label: 'Cohorts',           icon: '👥' },
  { id: 'analytics', label: 'Analytics',         icon: '📊' },
  { id: 'sessions',  label: 'Mandatory Sessions', icon: '🗓' },
  { id: 'manager',   label: 'First 90 Days',      icon: '🎯' },
  { id: 'fast-track', label: 'Fast-Track Programme', icon: '🚀' },
  { id: 'team', label: 'Team and Bench', icon: '📞' }
];
function navCount(id) {
  if (id === 'cohorts')   return HIRES.length;
  if (id === 'sessions')  return (DATA.sessions || []).length;
  if (id === 'manager')   return planPeople().length;
  if (id === 'team')      return TEAM.length;
  if (id === 'fast-track') return HIRES.filter(function (x) { return x.pilot; }).length;
  return null;
}
function renderNav() {
  var nav = document.getElementById('nav');
  clear(nav);
  nav.appendChild(h('div', { class: 'nav-label', text: 'Operations' }));
  PAGES.forEach(function (p, i) {
    if (i === 2) nav.appendChild(h('div', { class: 'nav-label', text: 'Programmes' }));
    var n = navCount(p.id);
    var btn = h('button', {
      class: 'nav-item', 'aria-current': state.page === p.id ? 'page' : null,
      onclick: function () { state.plan = null; go(p.id); }
    }, [
      h('span', { class: 'ico', 'aria-hidden': 'true', text: p.icon }),
      h('span', { text: p.label }),
      n !== null ? h('span', { class: 'n', text: String(n) }) : null
    ]);
    nav.appendChild(btn);
  });
}
function go(page, opts) {
  state.page = page;
  opts = opts || {};
  var toggle = document.getElementById('nav-toggle');
  if (toggle && toggle.getAttribute('aria-expanded') === 'true') setDrawer(false);
  // Search results replace the whole view, so a stale query would swallow this
  // navigation and the app would look frozen while the URL changed underneath.
  if (state.query) {
    state.query = '';
    var gs = document.getElementById('global-search');
    if (gs) gs.value = '';
  }
  if (opts.reset !== false) { state.cohort = null; state.sessionId = null; }
  if (opts.month !== undefined) state.month = opts.month;
  syncHash();
  render();
  document.getElementById('view').focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* =========================================================== PAGE: COHORTS */

function monthBar() {
  var idx = ALL_MONTHS.indexOf(state.month);
  var prev = idx > 0 ? ALL_MONTHS[idx - 1] : null;
  var next = idx >= 0 && idx < ALL_MONTHS.length - 1 ? ALL_MONTHS[idx + 1] : null;
  var isAll = state.month === null;

  var bar = h('div', { class: 'month-bar' }, [
    h('button', {
      class: 'mo-btn', disabled: isAll || !prev, title: prev ? fmtMonth(prev) : '',
      onclick: function () { state.month = prev; render(); },
      'aria-label': 'Previous month'
    }, ['‹ ', prev ? MONTHS_SHORT[+prev.split('-')[1] - 1].toUpperCase() : '—']),
    h('div', { class: 'mo-current' }, isAll ? ['All months'] : [
      fmtMonth(state.month).split(' ')[0] + ' ',
      h('span', { class: 'yr', text: state.month.split('-')[0] })
    ]),
    h('button', {
      class: 'mo-btn', disabled: isAll || !next, title: next ? fmtMonth(next) : '',
      onclick: function () { state.month = next; render(); },
      'aria-label': 'Next month'
    }, [next ? MONTHS_SHORT[+next.split('-')[1] - 1].toUpperCase() : '—', ' ›']),
    h('div', { class: 'mo-spacer' }),
    h('button', {
      class: 'chip-btn' + (state.month === currentMonthKey() ? ' on' : ''),
      onclick: function () { state.month = currentMonthKey(); render(); },
      text: 'Current month'
    }),
    h('button', {
      class: 'chip-btn' + (isAll ? ' on' : ''),
      onclick: function () { state.month = isAll ? currentMonthKey() : null; render(); },
      text: 'All months'
    }),
    layoutToggle()
  ]);
  return bar;
}

function filterRow(scope) {
  var f = state.filters;
  function sel(key, label, options, allLabel) {
    var s = h('select', {
      'aria-label': label,
      onchange: function (e) { state.filters[key] = e.target.value; render(); }
    }, [h('option', { value: '', text: allLabel || ('All ' + label.toLowerCase()) })]
       .concat(options.map(function (o) {
         return h('option', { value: o, selected: f[key] === o ? true : null, text: o });
       })));
    return s;
  }
  var opts = function (fn, fallback) {
    return uniq(HIRES.map(function (x) { return fn(x) || fallback; }).filter(Boolean)).sort();
  };
  var on = activeFilterCount(), open = state.filtersOpen;
  var button = h('button', { type: 'button', id: 'filters-btn', class: 'chip-btn' + (on ? ' on' : ''), 'aria-expanded': String(open),
    text: (open ? 'Hide filters' : 'Filters') + (on ? ' (' + on + ')' : ''),
    onclick: function () { state.filtersOpen = !open; render(); } });
  var clearBtn = on ? h('button', { type: 'button', class: 'clear', text: 'Clear ' + plural(on, 'filter'),
    onclick: function () { Object.keys(f).forEach(function (k) { f[k] = ''; }); render(); } }) : null;
  if (!open) return h('div', { class: 'filters shut' }, [button, h('span', { class: 'count', text: scope }), clearBtn]);
  var row = h('div', { class: 'filters' }, [
    button,
    h('select', {
      'aria-label': 'Cohort type',
      onchange: function (e) { state.filters.kind = e.target.value; render(); }
    }, [
      h('option', { value: '', text: 'Main + off-cycle' }),
      h('option', { value: 'main',     selected: f.kind === 'main' ? true : null,     text: 'Main cohorts only' }),
      h('option', { value: 'offcycle', selected: f.kind === 'offcycle' ? true : null, text: 'Off-cycle only' }),
      h('option', { value: 'fast-track', selected: f.kind === 'fast-track' ? true : null, text: 'Fast-track programme only' }),
      h('option', { value: 'nonus',    selected: f.kind === 'nonus' ? true : null,    text: 'International only' })
    ]),
    h('select', {
      'aria-label': 'Cohort',
      onchange: function (e) { state.filters.cohort = e.target.value; render(); }
    }, [h('option', { value: '', text: 'All cohorts' })].concat(
      uniq(HIRES.map(function (x) { return x.cohortDate; }).filter(Boolean)).sort()
        .map(function (cd) {
          return h('option', { value: cd, selected: f.cohort === cd ? true : null,
                               text: fmtDay(cd) + ', ' + cd.slice(0, 4) });
        }))),
    h('select', {
      'aria-label': 'Status',
      onchange: function (e) { state.filters.status = e.target.value; render(); }
    }, [
      h('option', { value: '', text: 'Any status' })
    ].concat(['active','next','upcoming','completed','offcycle','attention'].map(function (s) {
      return h('option', { value: s, selected: f.status === s ? true : null,
                           text: (STATUS_META[s] || {}).label || s });
    }))),
    sel('region',    'Region',    opts(function (x) { return x.region; }, 'Unknown')),
    sel('fn',        'Team',      opts(function (x) { return x.fn; }, 'Other'), 'All teams'),
    sel('dept',      'Department', opts(function (x) { return x.department; }, 'Not specified')),
    sel('manager',   'Manager',   opts(function (x) { return x.managerName; }, 'No manager listed')),
    sel('recruiter', 'Recruiter', opts(function (x) { return x.recruiter; }, 'Not listed')),
    sel('hrbp',      'HRBP',      opts(function (x) { return x.hrbp; }, 'Not assigned'), 'All HRBPs'),
    h('span', { class: 'count', text: scope }),
    clearBtn
  ]);
  return row;
}

var KPI_HUE = {
  'New employees': 'sky', 'Main cohorts': 'blue', 'Off-cycle employees': 'orange', 'Employees in cohort': 'sky', 'Onboarding steps complete': 'green', 'International employees': 'violet',
  'Sessions scheduled': 'sky', 'Upcoming': 'amber', 'Delivered': 'green', 'Attendance rate': 'teal', 'Need to attend': 'blue', 'Attended': 'green', 'Registered': 'green',
  'Members': 'sky', 'Joined': 'green', 'Tracks': 'violet',
  'People in their first 90 days': 'sky', 'Goals agreed': 'violet', 'Check-ins done': 'teal', 'Goals fully met': 'green'
};
function kpi(value, label, detail, cls) {
  var hue = cls === 'attention' ? 'red' : KPI_HUE[label];
  return h('div', { class: 'kpi' + (cls ? ' ' + cls : '') + (hue ? ' hue-' + hue : '') }, [
    h('div', { class: 'v mono-n', text: String(value) }),
    h('div', { class: 'l', text: label }),
    detail ? h('div', { class: 'd', text: detail }) : null
  ]);
}

// A pictogram/ring KPI treatment used ONLY for the top stat row on the
// Analytics page (see renderAnalytics()). Deliberately kept separate from
// kpi() above so every other KPI row in the app (cohorts, sessions, session
// detail, pilot) renders exactly as it did before this change. `body` is
// either statIconBody(...) or ring(...) — see the icon/ring builders above.
function statTile(label, body, caption, hue) {
  return h('div', { class: 'stat-tile hue-' + hue }, [
    h('div', { class: 'stat-l', text: label }),
    body,
    caption ? h('div', { class: 'stat-c', text: caption }) : null
  ]);
}
function statIconBody(iconNode, value) {
  return h('div', { class: 'stat-icon-body' }, [
    h('div', { class: 'stat-icon' }, [iconNode]),
    h('div', { class: 'stat-v mono-n', text: String(value) })
  ]);
}

function cohortRow(entry, kind) {
  var status = kind === 'offcycle' ? 'offcycle' : cohortStatus(entry.date, NEXT_COHORT);
  var pct = groupReadiness(entry.hires);
  var flagged = entry.hires.filter(function (x) { return hireFlags(x).length; }).length;
  var t = d(entry.date);
  var meterCls = pct === 100 ? 'done' : (pct < 34 ? 'low' : '');

  var btn = h('button', {
    class: 'cohort-row',
    onclick: function () { state.cohort = entry.date; state.cohortKind = kind; state.cohortQuery = ''; state.role = null; go('cohorts', { reset: false }); }
  }, [
    h('div', {}, [
      h('div', { class: 'd-day', text: MONTHS_SHORT[t.getMonth()] + ' ' + t.getDate() }),
      h('div', { class: 'd-dow', text: DOW[t.getDay()] })
    ]),
    h('div', {}, [
      h('div', { class: 't-name', text: kind === 'offcycle' ? 'Off-cycle start' : 'Main onboarding cohort' }),
      h('div', { class: 't-meta', text: kind === 'offcycle'
        ? 'Rolls into ' + fmtDay(entry.hires[0].cohortDate) + ' cohort'
        : uniq(entry.hires.map(function (x) { return x.fn; })).slice(0, 3).join(' · ') })
    ]),
    h('div', { class: 'n-hires' }, [String(entry.hires.length), h('small', { text: entry.hires.length === 1 ? 'employee' : 'employees' })]),
    h('div', { class: 'c-status' }, [statusBadge(status),
      flagged ? h('div', { style: 'margin-top:4px' }, [
        h('span', { class: 'st st-attention' }, [h('span', { class: 'dot' }), plural(flagged, 'flag')])
      ]) : null
    ]),
    h('div', { class: 'meter' }, [
      h('div', { class: 'meter-track' }, [h('div', { class: 'meter-fill ' + meterCls, style: 'width:' + pct + '%' })]),
      h('span', { class: 'meter-val', text: pct + '%' })
    ]),
    h('div', { class: 'chev', text: '›' })
  ]);
  attachTip(btn, pct + '% onboarding steps complete',
            entry.hires.length + ' employees · ' + fmtLong(entry.date));
  var item = h('div', { class: 'tl-item is-' + status }, [btn]);
  return item;
}

/* ---------------------------------------------------------- calendar view */
// Cohorts page: who joins on which day. Sessions page: which training runs, when,
// with which trainer and for which cohort. Nothing here is stored: it is read from
// HIRES and DATA.sessions on every render, so list and calendar cannot disagree.

var CAL_KINDS = {
  main:     { label: 'Main cohorts',      one: 'Main cohort' },
  offcycle: { label: 'Off-cycle starts',  one: 'Off-cycle start' },
  Mandatory:   { label: 'Mandatory' },
  Recommended: { label: 'Recommended' }
};
// Two pages share this calendar. Each entry names the state fields it uses.
var CALENDARS = {
  cohorts:  { layout: 'layout',        month: 'month',        day: 'calDay',     kind: 'calKind',
              kinds: ['main', 'offcycle'] },
  sessions: { layout: 'sessionLayout', month: 'sessionMonth', day: 'sessionDay', kind: 'sessionReq',
              kinds: ['main', 'offcycle', 'Mandatory', 'Recommended'] }
};
function calendar() { return CALENDARS[state.page]; }
function fmtTime(t) {                 // "14:00" -> "2 PM"
  var p = String(t || '').split(':'), hr = +p[0];
  if (!p[0] || isNaN(hr)) return '';
  return (hr % 12 || 12) + (+p[1] ? ':' + p[1] : '') + (hr < 12 ? ' AM' : ' PM');
}
function calendarJoins(scoped) {
  var out = [];
  mainCohortsIn(scoped).forEach(function (c) { out.push({ kind: 'main', date: c.date, hires: c.hires }); });
  offCycleIn(scoped).forEach(function (c) { if (c.date) out.push({ kind: 'offcycle', date: c.date, hires: c.hires }); });
  return out;
}
function sessionMatches(s) {
  var q = state.sessionQuery.toLowerCase();
  return !q || (String(s['Session Name']) + ' ' + String(s.Cohort) + ' ' + String(s.Facilitator)).toLowerCase().indexOf(q) !== -1;
}
// Joining dates and sessions together, narrowed to one cohort when chosen.
// An off-cycle start belongs to the cohort it rolls into.
function sessionEvents() {
  var pick = state.sessionCohort;
  var joins = state.sessionQuery ? [] : calendarJoins(HIRES.filter(function (x) { return !pick || x.cohortDate === pick; }));
  return joins.concat((DATA.sessions || []).filter(function (x) {
    return x.Date && (!pick || String(x.Cohort) === pick) && sessionMatches(x);
  }).map(function (x) { return { kind: String(x.Requirement), date: String(x.Date).slice(0, 10), session: x }; }))
    .sort(function (a, b) { return a.date.localeCompare(b.date) || (a.session ? 1 : 0) - (b.session ? 1 : 0); });
}
// The cohort that started most recently, and the one after it.
function thisAndNext(dates, today) {
  var begun = dates.filter(function (x) { return x <= today; });
  return { now: begun[begun.length - 1] || null, next: dates.filter(function (x) { return x > today; })[0] || null };
}
function sessionCohorts() {
  return uniq((DATA.sessions || []).map(function (x) { return String(x.Cohort || ''); }).filter(Boolean)).sort();
}
function pickCohort(date) {
  state.sessionCohort = date; state.sessionQuery = '';
  // Open the calendar on that cohort's next event; for a finished cohort, on its first day.
  // Early (off-cycle) starts are skipped: they can fall in the month before the sessions.
  var next = date ? sessionEvents().filter(function (e) { return e.date >= TODAY && e.kind !== 'offcycle'; })[0] : null;
  state.sessionDay = date ? (next ? next.date : date) : null;
  state.sessionMonth = ym(state.sessionDay || TODAY);
  if (date) state.sessionTab = 'all'; else state.sessionTab = 'upcoming';
  render();
}
function cohortPicker() {
  var dates = sessionCohorts(), near = thisAndNext(dates, TODAY), sel = state.sessionCohort;
  function b(id, date, label) {
    var on = sel === date;
    return h('button', { type: 'button', id: 'pick-' + id, class: on ? 'on' : '', 'aria-pressed': on ? 'true' : 'false',
      onclick: function () { pickCohort(date); } }, [label, date ? h('small', { text: 'Joins ' + fmtDay(date) }) : h('small', { text: dates.length + ' cohorts' })]);
  }
  var people = HIRES.filter(function (x) { return x.cohortDate === sel; }).length;
  var mine = (DATA.sessions || []).filter(function (x) { return String(x.Cohort) === sel; });
  var must = mine.filter(function (x) { return x.Requirement === 'Mandatory'; }).length;
  return h('div', { class: 'pick' }, [
    h('div', { class: 'seg', role: 'group', 'aria-label': 'Choose a cohort' }, [
      b('all', '', 'All cohorts'),
      near.now ? b('now', near.now, 'This cohort') : null,
      near.next ? b('next', near.next, 'Next cohort') : null
    ]),
    h('select', { id: 'pick-other', 'aria-label': 'Choose any cohort', onchange: function (e) { pickCohort(e.target.value); } },
      [h('option', { value: '', text: 'Any cohort…' })].concat(dates.map(function (x) {
        return h('option', { value: x, selected: sel === x ? true : null, text: 'Joins ' + fmtDay(x) + ', ' + x.slice(0, 4) }); }))),
    sel ? h('p', { role: 'status', text: fmtDay(sel) + ' cohort: ' + plural(people, 'person', 'people') + ', '
      + must + ' mandatory and ' + (mine.length - must) + ' recommended sessions' }) : null
  ]);
}
function addMonths(key, n) {
  var m = +key.slice(0, 4) * 12 + (+key.slice(5, 7) - 1) + n;
  return Math.floor(m / 12) + '-' + pad(m % 12 + 1);
}
// Whole weeks, Monday first, covering the month.
function monthGrid(key) {
  var first = key + '-01', lead = (d(first).getDay() + 6) % 7;
  var days = new Date(+key.slice(0, 4), +key.slice(5, 7), 0).getDate(), out = [];
  for (var i = 0; i < Math.ceil((lead + days) / 7) * 7; i++) out.push(addDays(first, i - lead));
  return out;
}
// Unlike the list's month arrows, the calendar also reaches months that hold
// only training sessions.
function calendarRange() {
  var all = (state.page === 'cohorts' ? ALL_MONTHS
    : (DATA.sessions || []).map(function (s) { return ym(String(s.Date || '')); })).concat([ym(TODAY)])
                      .filter(Boolean).sort();
  return [all[0], all[all.length - 1]];
}
function layoutToggle() {
  var C = calendar();
  function b(id, label) {
    var on = state[C.layout] === id;
    return h('button', {
      type: 'button', id: 'layout-' + id, class: on ? 'on' : '', 'aria-pressed': on ? 'true' : 'false', text: label,
      onclick: function () {
        if (state[C.layout] === id) return;
        state[C.layout] = id; state[C.day] = null;
        if (id === 'list' && state.page === 'cohorts' && ALL_MONTHS.indexOf(state.month) === -1) state.month = currentMonthKey();
        syncHash(); render();
      }
    });
  }
  return h('div', { class: 'seg', role: 'group', 'aria-label': 'Choose a view' }, state.page === 'cohorts' ? [b('batches', 'Batches'), b('list', 'List'), b('calendar', 'Calendar')] : [b('list', 'List'), b('calendar', 'Calendar')]);
}
function calendarBar() {
  var C = calendar();
  var range = calendarRange();
  function to(key) { state[C.month] = key; state[C.day] = null; render(); }
  function arrow(n, id, label, glyph) {
    var key = addMonths(state[C.month], n);
    return h('button', { type: 'button', class: 'mo-btn cal-arrow', id: id, 'aria-label': label, title: fmtMonth(key),
      disabled: key < range[0] || key > range[1], onclick: function () { to(key); }, text: glyph });
  }
  return h('div', { class: 'month-bar cal-bar' }, [
    h('h3', { class: 'cal-month', 'aria-live': 'polite' }, [
      MONTHS_LONG[+state[C.month].slice(5) - 1] + ' ', h('span', { class: 'yr', text: state[C.month].slice(0, 4) })]),
    arrow(-1, 'cal-prev', 'Previous month', '‹'),
    arrow(1, 'cal-next', 'Next month', '›'),
    h('button', { type: 'button', class: 'chip-btn', id: 'cal-today', text: 'Today',
      onclick: function () { state[C.month] = ym(TODAY); state[C.day] = TODAY; state.calPerson = null; render(); } }),
    h('div', { class: 'mo-spacer' }),
    layoutToggle()
  ]);
}
function eventMeta(e) {
  return e.session ? fmtTime(e.session.Time) : plural(e.hires.length, 'employee');
}
function eventTitle(e) {
  return e.session ? String(e.session['Session Name']) : CAL_KINDS[e.kind].one;
}
function renderCalendar(view, everything) {
  var C = calendar();
  var events = everything.filter(function (e) { return !state[C.kind] || e.kind === state[C.kind]; })
    .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  var month = events.filter(function (e) { return ym(e.date) === state[C.month]; });
  var on = function (iso) { return events.filter(function (e) { return e.date === iso; }); };

  // Open on the next thing due this month; failing that, the month's first.
  if (!state[C.day] || ym(state[C.day]) !== state[C.month]) {
    var pick = month.filter(function (e) { return e.date >= TODAY; })[0] || month[0];
    state[C.day] = pick ? pick.date : null;
  }

  view.appendChild(h('div', { class: 'cal-chips', role: 'group', 'aria-label': 'Show on the calendar' },
    [''].concat(C.kinds).map(function (k) {
      var n = everything.filter(function (e) { return ym(e.date) === state[C.month] && (!k || e.kind === k); }).length;
      return h('button', { type: 'button', id: 'cal-kind-' + (k || 'all'), class: 'cal-chip' + (state[C.kind] === k ? ' on' : ''),
        'aria-pressed': state[C.kind] === k ? 'true' : 'false',
        onclick: function () { state[C.kind] = k; state[C.day] = null; render(); } },
        [k ? h('i', { class: 'k-' + k, 'aria-hidden': 'true' }) : null, k ? CAL_KINDS[k].label : 'All', h('b', { text: String(n) })]);
    })));

  var grid = h('div', { class: 'cal-grid' });
  ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].forEach(function (w) {
    grid.appendChild(h('div', { class: 'cal-dow', 'aria-hidden': 'true', text: w }));
  });
  monthGrid(state[C.month]).forEach(function (iso) {
    var num = h('span', { class: 'cal-num', text: String(+iso.slice(8)) });
    if (ym(iso) !== state[C.month]) { grid.appendChild(h('div', { class: 'cal-day out', 'aria-hidden': 'true' }, [num])); return; }
    var list = on(iso), sel = iso === state[C.day];
    var cls = 'cal-day' + (iso === TODAY ? ' today' : '') + (sel ? ' sel' : '') + (iso < TODAY ? ' past' : '');
    if (!list.length) { grid.appendChild(h('div', { class: cls }, [num])); return; }
    grid.appendChild(h('button', {
      type: 'button', class: cls + ' has', id: 'cal-' + iso, 'aria-pressed': sel ? 'true' : 'false',
      'aria-label': fmtLong(iso) + ': ' + list.map(function (e) { return eventTitle(e) + ', ' + eventMeta(e); }).join('; '),
      onclick: function () { state[C.day] = iso; state.calPerson = null; render(); }
    }, [num].concat(list.slice(0, 2).map(function (e) {
      if (!e.session) return h('span', { class: 'cal-ev k-' + e.kind }, [
        h('span', { class: 't', text: e.hires.length + (iso < TODAY ? ' joined' : ' joining') })
      ]);
      return h('span', { class: 'cal-ev k-' + e.kind }, [
        h('span', { class: 't', text: eventTitle(e) }),
        h('span', { class: 'm', text: iso < TODAY ? 'Done' : eventMeta(e) })]);
    }), list.length > 2 ? [h('span', { class: 'cal-more', text: '+' + (list.length - 2) + ' more' })] : [])));
  });

  view.appendChild(h('div', { class: 'cal-wrap' }, [grid, calendarPanel(state[C.day] ? on(state[C.day]) : [], events)]));
}
// Cohorts opens on this: the batches running now and the ones coming up, as small
// blocks. Batches that already finished are grey and stay hidden until asked for.
function batchState(e) { return e.date > TODAY ? 'upcoming' : TODAY <= addDays(e.date, 13) ? 'active' : 'joined'; }
// At most two blocks a month: the main batch, and one block that groups the off-cycle
// dates. Nobody is left out; each person in a grouped block shows their own date.
function joinEvents(list) {
  if (list.length === 1) return list[0];
  var dates = list.map(function (e) { return e.date; });
  return { kind: list[0].kind, dates: dates, date: dates.filter(function (x) { return x >= TODAY; })[0] || dates[dates.length - 1],
           hires: list.reduce(function (a, e) { return a.concat(e.hires); }, []) };
}
function twoAMonth(events) {
  var months = {}, out = [];
  events.forEach(function (e) { (months[ym(e.date)] = months[ym(e.date)] || []).push(e); });
  Object.keys(months).sort().forEach(function (m) {
    var off = months[m].filter(function (e) { return e.kind === 'offcycle'; });
    var main = months[m].filter(function (e) { return e.kind !== 'offcycle'; }), room = off.length ? 1 : 2;
    if (main.length > room) main = main.slice(0, room - 1).concat([joinEvents(main.slice(room - 1))]);
    out = out.concat(main, off.length ? [joinEvents(off)] : []);
  });
  return out.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
}
function batchKey(e) { return e.date + '-' + e.kind; }
function renderBatches(view, scoped, todo) {
  var all = twoAMonth(calendarJoins(scoped).slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; }));
  var now = all.filter(function (e) { return batchState(e) !== 'joined'; });
  var past = all.filter(function (e) { return batchState(e) === 'joined'; }).reverse();
  var sel = all.filter(function (e) { return batchKey(e) === state.batch; })[0] ||
    now.filter(function (e) { return batchState(e) === 'active' && e.kind === 'main'; })[0] || now[0];
  function people(st) { return scoped.filter(function (x) { return opDate(x) && batchState({ date: opDate(x) }) === st; }).length; }
  function block(e) {
    var st = batchState(e), on = e === sel;
    return h('button', { type: 'button', id: 'bt-' + batchKey(e), class: 'bt ' + st + (e.kind === 'offcycle' ? ' off' : '') + (on ? ' on' : ''), 'aria-pressed': String(on),
      onclick: function () { state.batch = batchKey(e); state.calPerson = null; render(); } }, [
      h('span', { class: 'bt-d' }, [h('b', { text: String(+e.date.slice(8)) }), h('small', { text: MONTHS_SHORT[+e.date.slice(5, 7) - 1] })]),
      h('span', { class: 'bt-t' }, [h('b', { text: plural(e.hires.length, 'person', 'people') }), st === 'upcoming' ? null : h('small', { text: st === 'active' ? 'Active now' : 'Joined' }),
        e.kind === 'offcycle' || e.dates ? h('em', { text: (e.kind === 'offcycle' ? 'Off-cycle' : 'Main') + (e.dates ? ', ' + e.dates.length + ' dates' : '') }) : null])
    ]);
  }
  view.appendChild(h('div', { class: 'bt-head' }, [
    h('h3', { text: 'Batches' }),
    h('p', {}, [h('span', { class: 'a', text: people('active') + ' active' }), h('span', { class: 'u', text: people('upcoming') + ' joining next' }), h('span', { class: 't', text: todo + ' to do' })]),
    layoutToggle(), filterRow('')
  ]));
  view.appendChild(h('div', { class: 'bts', role: 'group', 'aria-label': 'Batches' }, now.map(block).concat(past.length ? [
    h('button', { type: 'button', id: 'bt-past', class: 'bt more', 'aria-expanded': String(!!state.all.past), text: state.all.past ? 'Hide joined' : 'Show ' + past.length + ' joined',
      onclick: function () { state.all.past = !state.all.past; render(); } })] : [])));
  if (state.all.past && past.length) view.appendChild(h('div', { class: 'bts old', role: 'group', 'aria-label': 'Batches that already joined' }, past.map(block)));
  if (!sel) { view.appendChild(h('div', { class: 'empty', text: 'No batch in this selection.' })); return; }

  var pct = groupReadiness(sel.hires), st = batchState(sel), n = sel.hires.length;
  view.appendChild(h('section', { class: 'card bt-box cal-card', 'aria-label': 'Selected batch' }, [
    h('div', { class: 'bt-line' }, [
      h('h4', { text: sel.dates ? sel.dates.map(fmtDay).join(', ') : fmtShort(sel.date) }),
      h('span', { text: plural(n, 'person', 'people') + (sel.dates ? (sel.kind === 'offcycle' ? ', off-cycle' : '') : st === 'upcoming' ? ' joining' : ' joined') + (!sel.dates && sel.kind === 'offcycle' && sel.hires[0].cohortDate ? '. Training with the ' + fmtDay(sel.hires[0].cohortDate) + ' batch' : '') }),
      h('div', { class: 'meter' }, [h('div', { class: 'meter-track' }, [h('div', { class: 'meter-fill' + (pct === 100 ? ' done' : pct < 34 ? ' low' : ''), style: 'width:' + pct + '%' })]), h('span', { class: 'meter-val', text: pct + '% ready' })]),
      sel.dates ? null : h('button', { type: 'button', class: 'chip-btn', id: 'bt-open', text: 'Full details',
        onclick: function () { state.cohort = sel.date; state.cohortKind = sel.kind; state.cohortQuery = ''; state.role = null; go('cohorts', { reset: false }); } })
    ]),
    dayPeople(sel.hires, !!sel.dates)
  ]));
}
function calendarPanel(today, events) {
  var C = calendar();
  var kids = [];
  if (state[C.day] && today.length) {
    kids.push(h('h4', { text: fmtShort(state[C.day]) }));
    today.forEach(function (e) { kids.push(e.session ? sessionPanel(e) : cohortPanel(e)); });
  } else {
    kids.push(h('h4', { text: state[C.day] ? fmtShort(state[C.day]) : fmtMonth(state[C.month]) }));
    kids.push(h('p', { class: 'cal-none', text: state[C.day] ? 'Nothing is planned on this day.' : 'Nothing is planned this month.' }));
  }
  var next = events.filter(function (e) { return e.date >= TODAY && e.date !== state[C.day]; })
                   .slice(0, state.page === 'sessions' && state.sessionCohort ? 8 : 4);
  if (next.length) {
    kids.push(h('h5', { text: 'Coming up' }));
    kids.push(h('div', { class: 'cal-next' }, next.map(function (e, i) {
      return h('button', { type: 'button', id: 'cal-up-' + i,
        onclick: function () { state[C.month] = ym(e.date); state[C.day] = e.date; state.calPerson = null; render(); } }, [
        h('i', { class: 'k-' + e.kind, 'aria-hidden': 'true' }), h('b', { text: fmtDay(e.date) }),
        h('span', {}, [eventTitle(e), h('small', { text: e.session ? eventMeta(e) + ' · ' + String(e.session.Facilitator || '')
          : plural(e.hires.length, 'person', 'people') + ' joining' })])]);
    })));
  }
  return h('aside', { class: 'cal-panel', 'aria-label': 'Day details' }, kids);
}
function byName(list) { return list.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }); }
function dayGap(iso) { return Math.round((d(iso) - d(TODAY)) / 864e5); }
// One person in the side panel: a row that opens to the details people ask for most.
function personDetails(x) {
  var flags = hireFlags(x), gap = dayGap(opDate(x));
  function row(k, v, cls) { return h('div', { class: cls || '' }, [h('dt', { text: k }), h('dd', { text: v })]); }
  return h('dl', {}, [
    row('Status', gap > 0 ? 'Joins in ' + plural(gap, 'day') : gap === 0 ? 'Joins today' : 'Joined ' + fmtDay(opDate(x)), gap > 0 ? '' : 'good'),
    row('Recruiter', x.recruiter || 'Not listed'),
    row('Hiring manager', x.managerName || 'Not listed'),
    row('Manager told', x.managerEmailSent ? 'Yes' : 'Not yet', x.managerEmailSent ? 'good' : 'todo'),
    row('HRBP', x.hrbp || 'Not assigned'),
    row('IT setup', x.oktaActivated ? 'Ready' : hasStarted(x) ? 'Late: not set up' : 'Not due yet', x.oktaActivated ? 'good' : hasStarted(x) ? 'bad' : ''),
    trackedFor('lmsSetup', x.source) ? row('LMS setup', x.lmsSetup ? 'Done ' + fmtDay(x.lmsSetup) : 'Not done', x.lmsSetup ? 'good' : 'todo') : null,
    row('Laptop', x.deviceShipDate ? (x.deviceShipDate.slice(0, 10) <= TODAY ? 'Shipped ' : 'Ships ') + fmtDay(x.deviceShipDate) : 'Not shipped yet', x.deviceShipDate ? 'good' : 'todo'),
    row('Welcome kit', x.kitOrdered ? 'Ordered' : 'Not ordered', x.kitOrdered ? 'good' : 'todo'),
    row('Team', x.fn || 'Not specified'),
    row('Location', x.location || 'Missing', 'wide'),
    row('Personal email', x.personalEmail || 'Missing', x.personalEmail ? 'wide' : 'wide bad'),
    row('Work email', x.workEmail || 'Not created yet', x.workEmail ? 'wide' : 'wide todo'),
    flags.length ? h('div', { class: 'need' }, [h('dt', { text: 'Needs attention' }),
      h('dd', {}, [h('ul', {}, flags.map(function (f) { return h('li', { text: f.title }); }))])]) : null,
    opDate(x) >= addDays(TODAY, -97) && opDate(x) <= addDays(TODAY, 30) ? h('div', { class: 'to90' }, [h('button', { type: 'button', class: 'chip-btn', text: 'Open first 90 days plan', onclick: function () { openPlan(x.id); } })]) : null
  ]);
}
// Day panel: names run down two or three columns, all closed. Clicking a name opens
// one wide details box under the names, so the names never move.
var STEP_WORDS = {
  lmsSetup:         ['LMS setup', 'Done', 'Not done'],
  managerEmailSent: ['Manager told', 'Done', 'Not told yet'],
  welcomeCallSent:  ['Welcome call', 'Sent', 'Not sent'],
  slack:            ['Team channel', 'Added', 'Not added'],
  googleGroupDone:  ['Google Group', 'Created', 'Not created'],
  kitOrdered:       ['Welcome kit', 'Ordered', 'Not ordered'],
  deviceShipDate:   ['Laptop', 'Shipped', 'Not shipped']
};
function stepNote(x, key) {
  var w = STEP_WORDS[key], v = x[key];
  if (!v) return w[2];
  if (key === 'deviceShipDate' && v.slice(0, 10) > TODAY) return 'Ships ' + fmtDay(v);
  return w[1] + (key === 'lmsSetup' || key === 'deviceShipDate' ? ' ' + fmtDay(v) : '');
}
// Problems that are not already one of the setup steps shown as tiles.
function otherFlags(x) {
  return hireFlags(x).filter(function (f) { return !STEPS.some(function (s) { return s.key === f.field; }); });
}
function dayDetail(x) {
  var gap = dayGap(opDate(x)), r = readiness(x), other = otherFlags(x);
  function fact(k, v, cls) { return h('div', { class: cls || '' }, [h('dt', { text: k }), h('dd', { text: v })]); }
  return h('div', { class: 'day-detail', id: 'day-detail', role: 'region', 'aria-label': 'Details for ' + x.name }, [
    h('div', { class: 'dd-top' }, [
      h('span', { class: 'avatar', 'aria-hidden': 'true', text: initials(x) }),
      h('div', {}, [h('b', { class: 'dn', text: x.name }), h('small', { text: (x.jobTitle || 'Role not recorded') + ' · ' + (gap > 0 ? 'Joins in ' + plural(gap, 'day') : gap === 0 ? 'Joins today' : 'Joined ' + fmtDay(opDate(x))) })]),
      h('button', { type: 'button', id: 'dd-close', class: 'dd-x', 'aria-label': 'Close details for ' + x.name, text: '✕', onclick: function () {
        state.calPerson = null; render();
        var back = document.getElementById('who-' + slugId(x.id)); if (back) back.focus();
      } })
    ]),
    h('div', { class: 'dd-h' }, [h('h6', { text: 'Setup' }), h('span', { text: r.done + ' of ' + r.total + ' done' })]),
    h('ul', { class: 'dd-steps' }, stepsFor(x).map(function (s) {
      var ok = stepDone(x, s.key);
      return h('li', { class: ok ? 'ok' : '' }, [h('i', { 'aria-hidden': 'true', text: ok ? '✓' : '' }),
        h('span', {}, [h('b', { text: STEP_WORDS[s.key][0] }), h('small', { text: stepNote(x, s.key) })])]);
    })),
    other.length ? h('p', { class: 'dd-alert' }, [h('b', { text: 'Needs attention: ' }), other.map(function (f) { return f.title; }).join(', ')]) : null,
    h('div', { class: 'dd-h' }, [h('h6', { text: 'People and place' })]),
    h('dl', {}, [
      fact('Hiring manager', x.managerName || 'Not listed'), fact('HRBP', x.hrbp || 'Not assigned'), fact('Recruiter', x.recruiter || 'Not listed'), fact('Team', x.fn || 'Not specified'),
      fact('Location', x.location || 'Missing', 'wide'), fact('Personal email', x.personalEmail || 'Missing', x.personalEmail ? 'wide' : 'wide bad'), fact('Work email', x.workEmail || 'Not created yet', 'wide'),
      fact('System access', x.oktaActivated ? 'Ready ' + fmtDay(x.oktaActivated) : hasStarted(x) ? 'Late' : 'Opens on day 1')
    ]),
    opDate(x) >= addDays(TODAY, -97) && opDate(x) <= addDays(TODAY, 30) ? h('button', { type: 'button', id: 'dd-plan', class: 'chip-btn', text: 'Open first 90 days plan', onclick: function () { openPlan(x.id); } }) : null
  ]);
}
function dayPeople(list, showDate) {
  var rows = byName(list), wide = window.innerWidth > 640 && state.layout !== 'calendar', n = wide ? 3 : 2;
  if (wide && window.innerWidth >= 1200 && rows.length === 4) n = 4;
  if (rows.length > n) n = Math.ceil(rows.length / Math.ceil(rows.length / n));
  var who = rows.filter(function (x) { return x.id === state.calPerson; })[0];
  return h('div', { class: 'day-people' }, [
    h('ul', { class: 'day-names', style: 'grid-template-columns:repeat(' + n + ',minmax(0,1fr));grid-template-rows:repeat(' + Math.ceil(rows.length / n) + ',auto)' }, rows.map(function (x) {
      var open = who === x, rd = readiness(x), late = otherFlags(x).length;
      return h('li', {}, [h('button', { type: 'button', id: 'who-' + slugId(x.id), class: open ? 'on' : '', 'aria-expanded': String(open),
        onclick: function () {
          state.calPerson = open ? null : x.id; render();
          var box = document.getElementById('day-detail');
          if (box) box.scrollIntoView({ block: 'nearest' });
        } }, [
        h('span', { class: 'avatar', 'aria-hidden': 'true', text: initials(x) }),
        h('span', { class: 'nm' }, [h('b', { text: x.name }), h('small', { text: (x.jobTitle || 'Role not recorded') + (showDate ? ' · ' + fmtDay(opDate(x)) : '') }),
          h('span', { class: 'dots', 'aria-hidden': 'true' }, stepsFor(x).map(function (s) { return h('i', { class: stepDone(x, s.key) ? 'on' : '' }); })),
          h('em', { class: late ? 'bad' : rd.done === rd.total ? 'good' : '', text: late ? '! Needs attention' : rd.done === rd.total ? '✓ All set' : rd.done + ' of ' + rd.total + ' done' })])
      ])]);
    })),
    who ? dayDetail(who) : null
  ]);
}
function personRow(x, open, onToggle) {
  var flags = hireFlags(x), id = 'who-' + slugId(x.id);
  return h('li', { class: open ? 'open' : '' }, [
    h('button', { type: 'button', id: id, 'aria-expanded': open ? 'true' : 'false',
      onclick: onToggle || function () { state.calPerson = open ? '' : x.id; render(); } }, [
      h('span', { class: 'avatar', 'aria-hidden': 'true', text: initials(x) }),
      h('span', { class: 'nm' }, [h('b', { text: x.name }), h('small', { text: x.jobTitle || 'Role not recorded' })]),
      flags.length ? h('span', { class: 'fl', text: plural(flags.length, 'flag') }) : h('span', { class: 'ok', text: 'On track' })
    ]),
    open ? personDetails(x) : null
  ]);
}
function slugId(v) { return String(v).replace(/[^a-z0-9]+/gi, '-'); }
function cohortPanel(e) {
  var pct = groupReadiness(e.hires);
  var flagged = e.hires.filter(function (x) { return hireFlags(x).length; }).length;
  return h('div', { class: 'cal-card' }, [
    h('div', { class: 'top k-' + e.kind }, [h('b', { text: String(e.hires.length) }),
      h('span', { text: (e.hires.length === 1 ? 'employee' : 'employees') + (e.date < TODAY ? ' joined' : ' joining') }),
      state.page === 'cohorts' ? statusBadge(e.kind === 'offcycle' ? 'offcycle' : cohortStatus(e.date, NEXT_COHORT)) : null]),
    h('div', { class: 'in' }, [
      state.page === 'cohorts' ? null : h('div', { class: 'ti' }, [eventTitle(e), statusBadge(e.kind === 'offcycle' ? 'offcycle' : cohortStatus(e.date, NEXT_COHORT))]),
      e.kind === 'offcycle' && e.hires[0].cohortDate
        ? h('p', { text: 'Joins the ' + fmtDay(e.hires[0].cohortDate) + ' cohort for training.' }) : null,
      h('div', { class: 'meter' }, [
        h('div', { class: 'meter-track' }, [h('div', { class: 'meter-fill' + (pct === 100 ? ' done' : pct < 34 ? ' low' : ''), style: 'width:' + pct + '%' })]),
        h('span', { class: 'meter-val', text: pct + '% ready' })]),
      state.page === 'cohorts'
        ? dayPeople(e.hires)
        : h('ul', {}, byName(e.hires).slice(0, 4).map(function (x) {
            return h('li', {}, [h('b', { text: x.name }), h('span', { text: x.jobTitle || x.fn || '' })]); })),
      state.page !== 'cohorts' && e.hires.length > 4 ? h('p', { text: '+' + (e.hires.length - 4) + ' more' }) : null,
      flagged ? h('p', { class: 'flag', text: plural(flagged, 'person needs', 'people need') + ' attention' }) : null,
      h('button', { type: 'button', class: 'cal-open', text: 'Open full details',
        onclick: function () { state.cohort = e.date; state.cohortKind = e.kind; state.cohortQuery = ''; state.role = null; go('cohorts', { reset: false }); } })
    ])
  ]);
}
// Who a session is for. Everyone in the cohort is listed once: people who need
// to attend, and people who do not, with the reason. A hire is matched to the
// attendance sheet by work email, or by name while they have no address yet.
function audience(s) {
  var rows = (DATA.attendance || []).filter(function (a) { return a['Session ID'] === s['Session ID']; });
  var used = [];
  var people = HIRES.filter(function (x) { return x.cohortDate === String(s.Cohort); }).map(function (x) {
    var mail = (x.workEmail || '').toLowerCase();
    var a = rows.filter(function (r) {
      var m = String(r['Work Email'] || '').toLowerCase();
      return m ? m === mail : String(r.Attendee) === x.name;
    })[0];
    if (a) used.push(a);
    return { name: x.name, email: x.workEmail || '', role: x.jobTitle || '', hire: x,
             status: a ? String(a.Attendance) : 'No record', reason: a ? String(a.Reason || '') : '' };
  });
  // Anyone in the attendance sheet who is not in the cohort is still shown.
  rows.forEach(function (r) {
    if (used.indexOf(r) === -1) people.push({ name: String(r.Attendee), email: String(r['Work Email'] || ''), role: '', hire: null,
                                              status: String(r.Attendance), reason: String(r.Reason || '') });
  });
  var past = String(s.Date) < TODAY;
  var need = people.filter(function (x) { return x.status !== 'Not required'; });
  var count = function (st) { return need.filter(function (x) { return x.status === st; }).length; };
  return { past: past, all: people, need: need, skip: people.filter(function (x) { return x.status === 'Not required'; }),
           done: count(past ? 'Attended' : 'Registered'), waiting: count('Waiting for work email'), count: count };
}
function sessionPanel(e) {
  var s = e.session, past = e.date < TODAY;
  var who = audience(s);
  return h('div', { class: 'cal-card' }, [
    h('div', { class: 'top k-' + e.kind }, [h('b', { text: fmtTime(s.Time) || 'Session' }),
      s['Duration (min)'] ? h('span', { text: s['Duration (min)'] + ' minutes' }) : null]),
    h('div', { class: 'in' }, [
      h('div', { class: 'ti' }, [eventTitle(e), statusBadge(past ? 'completed' : 'upcoming')]),
      h('dl', { class: 'facts' }, [['Trainer', s.Facilitator || 'No trainer yet'], ['Cohort', 'Joined ' + fmtDay(String(s.Cohort))], ['Type', s.Requirement]].map(function (r) {
        if (r[0] === 'Cohort' && String(s.Cohort) > TODAY) r[1] = 'Joins ' + fmtDay(String(s.Cohort));
        return h('div', {}, [h('dt', { text: r[0] }), h('dd', { text: String(r[1]) })]); })),
      who.all.length ? h('p', { class: 'seats', text: who.need.length + ' of ' + who.all.length + ' need to attend' }) : null,
      who.need.length ? h('div', { class: 'meter' }, [
        h('div', { class: 'meter-track' }, [h('div', { class: 'meter-fill', style: 'width:' + Math.round(who.done / who.need.length * 100) + '%' })]),
        h('span', { class: 'meter-val', text: who.done + ' of ' + who.need.length + (past ? ' attended' : ' registered') })]) : null,
      who.waiting ? h('p', { class: 'flag', text: plural(who.waiting, 'person is', 'people are') + ' waiting for a work email' }) : null,
      who.skip.length ? h('details', { class: 'skip' }, [
        h('summary', { text: plural(who.skip.length, 'person does', 'people do') + ' not need to attend' }),
        h('ul', {}, who.skip.map(function (x) { return h('li', {}, [h('b', { text: x.name }), h('span', { text: x.reason })]); }))]) : null,
      h('button', { type: 'button', class: 'cal-open', text: 'Open this session',
        onclick: function () { state.cohort = null; state.sessionId = s['Session ID']; go('sessions', { reset: false }); } })
    ])
  ]);
}

function renderCohortLists(view, mains, offs) {
  // Main cohorts
  view.appendChild(h('div', { class: 'sec-title' }, [
    'Main cohorts', h('span', { class: 'rule' }), h('span', { class: 'n', text: String(mains.length) })
  ]));
  if (mains.length) {
    var tl = h('div', { class: 'timeline' });
    mains.forEach(function (c) { tl.appendChild(cohortRow(c, 'main')); });
    view.appendChild(tl);
  } else {
    view.appendChild(h('div', { class: 'card' }, [h('div', { class: 'empty' }, [
      h('div', { class: 'big', text: 'No main cohort this month' }),
      'Use the month arrows or switch to All months.'
    ])]));
  }

  // Off-cycle — always its own section, never folded into the cohort list.
  view.appendChild(h('div', { class: 'sec-title' }, [
    'Off-cycle employees', h('span', { class: 'rule' }),
    h('span', { class: 'n', text: String(offs.reduce(function (a, o) { return a + o.hires.length; }, 0)) })
  ]));
  if (offs.length) {
    var grid = h('div', { class: 'oc-grid' });
    offs.forEach(function (o) {
      var b = h('button', {
        class: 'oc-item',
        onclick: function () { state.cohort = o.date; state.cohortKind = 'offcycle'; state.cohortQuery = ''; state.role = null; go('cohorts', { reset: false }); }
      }, [
        h('div', {}, [
          h('div', { class: 'd', text: fmtDay(o.date) }),
          h('div', { class: 'm', text: 'rolls into ' + fmtDay(o.hires[0].cohortDate) })
        ]),
        h('div', { class: 'c', text: String(o.hires.length) })
      ]);
      attachTip(b, plural(o.hires.length, 'off-cycle employee'), fmtLong(o.date));
      grid.appendChild(b);
    });
    view.appendChild(grid);
    view.appendChild(h('p', { class: 'muted', style: 'font-size:11.5px;margin-top:8px',
      text: 'Off-cycle employees join outside the two-week onboarding cadence. They are rolled into the next official cohort for sessions, but their day-1 readiness runs on their own joining date.' }));
  } else {
    view.appendChild(h('div', { class: 'card' }, [h('div', { class: 'empty', text: 'No off-cycle starts in this period.' })]));
  }
}

function renderCohortsPage(view) {
  if (state.month === null && (!ALL_MONTHS.length || state.layout === 'calendar')) state.month = currentMonthKey();
  var scoped = applyFilters(HIRES);
  var byBatch = state.layout === 'batches';
  var monthHires = byBatch ? scoped.filter(function (x) { return opDate(x) >= addDays(TODAY, -13); }) : state.month === null ? scoped : hiresInMonth(state.month, scoped);
  var mains = mainCohortsIn(monthHires);
  var offs  = offCycleIn(monthHires);
  var att   = attentionFor(monthHires);
  var attTotal = att.reduce(function (a, r) { return a + r.count; }, 0);

  var cal = state.layout === 'calendar';
  if (byBatch) renderBatches(view, scoped, attTotal);
  else {
    view.appendChild(cal ? calendarBar() : monthBar());
    view.appendChild(h('div', { class: 'kpi-row' }, [
      kpi(monthHires.length, 'New employees', state.month === null ? 'Across all months' : fmtMonth(state.month)),
      kpi(mains.length, 'Main cohorts', mains.length ? fmtDay(mains[0].date) + ' – ' + fmtDay(mains[mains.length - 1].date) : 'None scheduled'),
      kpi(offs.reduce(function (a, o) { return a + o.hires.length; }, 0), 'Off-cycle employees',
          offs.length ? plural(offs.length, 'separate date') : 'None'),
      kpi(attTotal, 'Actions pending', attTotal ? 'Across ' + plural(att.length, 'category', 'categories') : 'Nothing outstanding',
          attTotal ? 'attention' : null)
    ]));

    view.appendChild(filterRow(monthHires.length + ' of ' + HIRES.length + ' employees in view'));
  }

  // The calendar and the two lists below show the same dates, so only one is drawn.
  if (cal) renderCalendar(view, calendarJoins(scoped));
  else if (!byBatch) renderCohortLists(view, mains, offs);

  // Hires with no date at all belong to no month, so they would never appear
  // on this page. They are shown regardless of the month selection.
  var undated = applyFilters(HIRES).filter(isUndated);
  if (undated.length) {
    view.appendChild(h('div', { class: 'sec-title' }, [
      'Not scheduled', h('span', { class: 'rule' }), h('span', { class: 'n', text: String(undated.length) })
    ]));
    view.appendChild(h('section', { class: 'card' }, [
      h('div', { class: 'card-h' }, [
        h('h3', { text: 'Employees with no joining or cohort date' }),
        h('span', { class: 'sub', text: 'Shown in every month — they belong to none' })
      ]),
      h('div', { class: 'card-b' }, [h('div', { class: 'hire-list' },
        undated.map(function (x) { return hireCard(x); }))])
    ]));
  }

  // Needs attention
  if (!byBatch) view.appendChild(h('div', { class: 'sec-title' }, [
    'Needs attention', h('span', { class: 'rule' }), h('span', { class: 'n', text: String(attTotal) })
  ]));
  var naCard = byBatch
    ? h('details', { class: 'card fold', id: 'todo', open: state.all.todo, ontoggle: function (e) { state.all.todo = e.target.open; } }, [h('summary', { text: 'What needs doing (' + attTotal + ')' })])
    : h('section', { class: 'card' }, [
      h('div', { class: 'card-h' }, [
        h('h3', { text: 'What needs doing' }),
        h('span', { class: 'sub', text: 'Employees joining from ' + fmtDay(ACTION_WINDOW_START) + ' onward' })
      ])
    ]);
  if (att.length) {
    var list = h('div', { class: 'na-list' });
    att.sort(function (a, b) {
      var order = { critical: 0, serious: 1, warning: 2 };
      return order[a.rule.sev] - order[b.rule.sev] || b.count - a.count;
    }).forEach(function (r) {
      var open = state.attentionRule === r.rule.id;
      list.appendChild(h('button', {
        class: 'na-row sev-' + r.rule.sev + (open ? ' open' : ''),
        'aria-expanded': open ? 'true' : 'false',
        onclick: function () {
          state.attentionRule = open ? null : r.rule.id;
          render();
        }
      }, [
        h('div', { class: 'ic', 'aria-hidden': 'true', text: r.rule.icon }),
        h('div', { class: 'tx' }, [
          h('div', { class: 't' }, [
            r.rule.title,
            // Severity is stated, not only tinted — the glyph is rule-specific.
            h('span', { class: 'sev-tag sev-' + r.rule.sev, text: r.rule.sev })
          ]),
          open && r.rule.hint ? h('div', { class: 's', text: r.rule.hint }) : null,
          open ? h('div', { class: 'who', text: r.hires.map(function (x) { return x.name; }).join(', ') }) : null
        ]),
        h('span', { class: 'ct', text: String(r.count) }),
        h('span', { class: 'chev', 'aria-hidden': 'true', text: open ? '⌃' : '⌄' })
      ]));
    });
    naCard.appendChild(list);
  } else {
    naCard.appendChild(h('div', { class: 'empty' }, [
      h('div', { class: 'big', text: 'Nothing outstanding' }),
      'Every tracked step is complete for employees in this window.'
    ]));
  }
  view.appendChild(naCard);

  // Automation status — informational only.
  var a = DATA.automation || { manual: [], automated: [] };
  view.appendChild(h('details', { class: 'card fold', open: state.all.auto, ontoggle: function (e) { state.all.auto = e.target.open; } }, [
    h('summary', { text: 'What is automated, and what is still manual' }),
    h('div', { class: 'auto-grid' }, [
      h('div', { class: 'auto-col manual' }, [
        h('h4', {}, ['◐ Still manual']),
        h('ul', {}, a.manual.map(function (s) { return h('li', { text: s }); }))
      ]),
      h('div', { class: 'auto-col auto' }, [
        h('h4', {}, ['◉ Automated']),
        h('ul', {}, a.automated.map(function (s) { return h('li', { text: s }); }))
      ])
    ])
  ]));
}

/* ==================================================== PAGE: COHORT DETAIL */

function statusPill(on, label, value) {
  return h('span', { class: 'tag ' + (on ? 'on' : 'off') }, [
    h('span', { 'aria-hidden': 'true', text: on ? '✓' : '–' }),
    label + (value ? ' ' + value : '')
  ]);
}
function copyBtn(value) {
  var b = h('button', { class: 'copy', text: 'Copy', 'aria-label': 'Copy ' + value });
  b.addEventListener('click', function (e) {
    e.stopPropagation();
    var done = function () {
      b.textContent = 'Copied'; b.classList.add('ok');
      setTimeout(function () { b.textContent = 'Copy'; b.classList.remove('ok'); }, 1500);
    };
    var fail = function () {
      b.textContent = 'Press ⌘C'; setTimeout(function () { b.textContent = 'Copy'; }, 2000);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(done).catch(fail);
    } else { fail(); }
  });
  return b;
}
// Sheet cells reach the DOM as text everywhere else; href is the one place a
// cell would become a live URL, so the scheme is checked before it is used.
function safeUrl(v) {
  var s = String(v || '').trim();
  return /^https?:\/\//i.test(s) ? s : '';
}

function kvGroup(title, rows) {
  rows = (rows || []).filter(Boolean);
  if (!rows.length) return null;
  return h('div', { class: 'kv-group' }, [
    h('div', { class: 'kv-group-h', text: title }),
    h('div', { class: 'kv-list' }, rows)
  ]);
}
function kv(label, value, cls, extra) {
  return h('div', { class: 'kv' }, [
    h('div', { class: 'k', text: label }),
    h('div', { class: 'v' + (cls ? ' ' + cls : '') }, [value || '—', extra || null])
  ]);
}

function hireCard(hire) {
  var flags = hireFlags(hire);
  // Worst-severity flag drives the card's left-rail colour (critical beats
  // serious beats warning), so the rail is one unambiguous signal.
  var worst = flags.reduce(function (acc, f) {
    var rank = { critical: 3, serious: 2, warning: 1 };
    return (rank[f.sev] || 0) > (rank[acc] || 0) ? f.sev : acc;
  }, null);
  var card = h('div', { class: 'hire' + (worst ? ' flag-' + worst : '') });
  var head = h('button', {
    class: 'hire-h', 'aria-expanded': 'false',
    onclick: function () {
      var open = card.classList.toggle('open');
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
  }, [
    h('div', { class: 'avatar', 'aria-hidden': 'true', text: initials(hire) }),
    h('div', {}, [
      h('div', { class: 'nm' }, [
        hire.name,
        hire.pilot ? h('span', { class: 'tag pilot', text: 'FAST-TRACK' }) : null,
        hire.offCycle ? h('span', { class: 'tag warn', text: 'OFF-CYCLE' }) : null,
        flags.length ? h('span', { class: 'st st-attention' }, [h('span', { class: 'dot' }), plural(flags.length, 'flag')]) : null
      ]),
      h('div', { class: 'rl', text: hire.jobTitle || 'Role not recorded' })
    ]),
    h('div', { class: 'cl' }, [h('small', { text: 'Manager' }), hire.managerName || '—']),
    h('div', { class: 'cl hide-md' }, [h('small', { text: 'HRBP' }), hire.hrbp || 'Not assigned']),
    h('div', { class: 'cl loc' }, [h('small', { text: 'Location' }),
      hire.location ? (hire.nonUS ? '🌍 ' : '') + hire.location : 'Missing']),
    h('div', { class: 'pills' }, stepsFor(hire).slice(0, 4).map(function (s) {
      var done = stepDone(hire, s.key);
      // ✓ / – is the non-colour cue: the step glyph alone is identical in both
      // states, so green-vs-grey would be carrying the meaning by itself.
      return h('span', {
        class: 'tag ' + (done ? 'on' : 'off'), title: s.label + ': ' + (done ? 'done' : 'not done'),
        role: 'img', 'aria-label': s.label + ': ' + (done ? 'done' : 'not done')
      }, [h('span', { 'aria-hidden': 'true', text: s.icon + (done ? '✓' : '–') })]);
    })),
    h('div', { class: 'chev', 'aria-hidden': 'true', text: '⌄' })
  ]);
  card.appendChild(head);

  var body = h('div', { class: 'hire-b' }, [
    kvGroup('Role & team', [
      kv('Role', hire.jobTitle),
      kv('Department', hire.department || 'Not specified'),
      kv('Team / function', hire.fn)
    ]),
    kvGroup('People', [
      kv('Manager', hire.managerName, hire.managerName ? '' : 'missing',
         hire.managerEmail ? copyBtn(hire.managerEmail) : null),
      kv('Recruiter', hire.recruiter || 'Not listed'),
      kv('HRBP', hire.hrbp || 'Not assigned')
    ]),
    kvGroup('Location', [
      kv('Location', hire.location || 'Missing', hire.location ? '' : 'missing'),
      kv('Region', hire.region)
    ]),
    kvGroup('Contact', [
      kv('Personal email', hire.personalEmail || 'Missing', hire.personalEmail ? '' : 'missing',
         hire.personalEmail ? copyBtn(hire.personalEmail) : null),
      kv('Work email', hire.workEmail || 'Pending', hire.workEmail ? '' : 'pending',
         hire.workEmail ? copyBtn(hire.workEmail) : null)
    ]),
    // Same fields the collapsed header's icon pills summarise, spelled out in
    // full here -- this is the one place they are shown, so nothing repeats.
    kvGroup('Onboarding', [
      kv('Start date', fmtLong(hire.startDate)),
      kv('Onboarding cohort', hire.cohortDate ? fmtLong(hire.cohortDate) + (hire.offCycle ? ' (rolled in)' : '') : 'Not assigned',
         hire.cohortDate ? '' : 'missing'),
      kv('Onboarding task', hire.ctaStatus || 'Not set'),
      kv('System access', hire.oktaActivated ? fmtDay(hire.oktaActivated) : (hasStarted(hire) ? 'Pending' : 'Not due yet'),
         hire.oktaActivated ? '' : (hasStarted(hire) ? 'missing' : 'pending')),
      trackedFor('lmsSetup', hire.source) ? kv('LMS setup', hire.lmsSetup ? fmtDay(hire.lmsSetup) : 'Not done', hire.lmsSetup ? '' : 'pending') : null,
      kv('Device ship date', hire.deviceShipDate ? fmtDay(hire.deviceShipDate) : 'Not recorded',
         hire.deviceShipDate ? '' : 'pending'),
      hire.pilot ? kv('Fast-track', hire.pilotTrack + (hire.pilotCoach ? ' · ' + hire.pilotCoach : '')) : null,
      safeUrl(hire.googleGroup) ? h('div', { class: 'kv' }, [
        h('div', { class: 'k', text: 'Google group' }),
        h('div', { class: 'v' }, [h('a', { href: safeUrl(hire.googleGroup), target: '_blank',
                                           rel: 'noopener noreferrer', text: 'Open group' })])
      ]) : null
    ])
  ]);
  card.appendChild(body);
  return card;
}

function renderCohortDetail(view) {
  var isOff = state.cohortKind === 'offcycle';
  var inCohort = function (x) {
    return isOff ? (x.offCycle && x.startDate === state.cohort)
                 : (!x.offCycle && x.cohortDate === state.cohort);
  };
  var cohortTotal = HIRES.filter(inCohort).length;
  var all = applyFilters(HIRES).filter(inCohort);
  var status = isOff ? 'offcycle' : cohortStatus(state.cohort, NEXT_COHORT);

  // role chips restore a filter the previous dashboard had lost
  var roles = byCountDesc(tally(all, function (x) { return x.jobTitle || 'Role not recorded'; })).slice(0, 8);
  var shown = all.filter(function (x) {
    if (state.role && (x.jobTitle || 'Role not recorded') !== state.role) return false;
    return searchMatch(x, state.cohortQuery);
  }).sort(function (a, b) { return a.name.localeCompare(b.name); });

  view.appendChild(h('button', {
    class: 'chip-btn', style: 'margin-bottom:16px',
    onclick: function () { state.cohort = null; syncHash(); render(); }
  }, ['‹ Back to ', state.month === null ? 'all months' : fmtMonth(state.month)]));

  var pct = groupReadiness(all);
  view.appendChild(h('div', { class: 'kpi-row' }, [
    kpi(all.length, isOff ? 'Off-cycle employees' : 'Employees in cohort', fmtLong(state.cohort)),
    kpi(pct + '%', 'Onboarding steps complete',
        plural(all.length ? stepsFor(all[0]).length : STEPS.length, 'tracked step')),
    kpi(all.filter(function (x) { return x.nonUS; }).length, 'International employees',
        uniq(all.filter(function (x) { return x.nonUS; }).map(function (x) { return x.country; })).join(', ') || 'All domestic'),
    kpi(attentionCount(all), 'Actions pending', 'In this cohort',
        attentionCount(all) ? 'attention' : null)
  ]));

  view.appendChild(h('div', { style: 'display:flex;align-items:center;gap:10px;margin:18px 0 4px;flex-wrap:wrap' }, [
    h('h3', { style: 'font-size:17px;font-weight:660;letter-spacing:-.3px',
              text: (isOff ? 'Off-cycle start · ' : 'Main onboarding cohort · ') + fmtLong(state.cohort) }),
    statusBadge(status)
  ]));
  // Filters set elsewhere still scope this page, so the control that set them
  // has to be visible here — otherwise the KPIs above quietly report a subset.
  if (activeFilterCount()) {
    view.appendChild(h('p', { class: 'muted', style: 'font-size:12px;margin:6px 0 0',
      text: 'Filters from the cohort view are still applied to this cohort.' }));
    view.appendChild(filterRow(all.length + ' of ' + cohortTotal + ' employees in this cohort'));
  }
  if (isOff && all.length) {
    view.appendChild(h('p', { class: 'muted', style: 'font-size:12px;margin-bottom:10px',
      text: 'These employees join outside the standard cadence and roll into the ' + fmtDay(all[0].cohortDate) + ' cohort for sessions.' }));
  }

  // Toolbar: search + role chips + expand all
  var listWrap = h('div', { class: 'hire-list' });
  var tb = h('div', { class: 'toolbar' }, [
    h('input', {
      type: 'text', id: 'cohort-search',
      placeholder: 'Search this cohort — name, role, manager, HRBP, recruiter…',
      value: state.cohortQuery, 'aria-label': 'Search within cohort',
      oninput: function (e) { state.cohortQuery = e.target.value; render(); }
    }),
    h('span', { class: 'count muted', style: 'font-size:12px',
                text: shown.length + ' of ' + all.length + ' shown' }),
    h('button', {
      class: 'chip-btn', text: 'Expand all',
      onclick: function () {
        listWrap.querySelectorAll('.hire').forEach(function (c) {
          c.classList.add('open');
          c.querySelector('.hire-h').setAttribute('aria-expanded', 'true');
        });
      }
    }),
    h('button', {
      class: 'chip-btn', text: 'Collapse all',
      onclick: function () {
        listWrap.querySelectorAll('.hire').forEach(function (c) {
          c.classList.remove('open');
          c.querySelector('.hire-h').setAttribute('aria-expanded', 'false');
        });
      }
    })
  ]);
  view.appendChild(tb);
  if (roles.length > 1) {
    view.appendChild(h('div', { class: 'role-chips', style: 'margin-bottom:14px' },
      [h('button', {
        class: 'chip-btn' + (state.role ? '' : ' on'), text: 'All roles',
        onclick: function () { state.role = null; render(); }
      })].concat(roles.map(function (r) {
        return h('button', {
          class: 'chip-btn' + (state.role === r ? ' on' : ''), text: r,
          onclick: function () { state.role = state.role === r ? null : r; render(); }
        });
      }))));
  }

  if (shown.length) shown.forEach(function (x) { listWrap.appendChild(hireCard(x)); });
  else listWrap.appendChild(h('div', { class: 'card' }, [h('div', { class: 'empty' }, [
    h('div', { class: 'big', text: 'No employees match' }), 'Clear the search or role filter to see the full cohort.'
  ])]));
  view.appendChild(listWrap);

  // Supporting sections carried over from the old detail view
  var nonUS = all.filter(function (x) { return x.nonUS; });
  var noDevice = all.filter(function (x) { return !x.deviceShipDate || !x.kitOrdered; });
  var mgrs = tally(all, function (x) { return x.managerName || 'No manager listed'; });

  var cols = h('div', { class: 'chart-grid', style: 'margin-top:22px' }, [
    h('section', { class: 'card' }, [
      h('div', { class: 'card-h' }, [h('h3', { text: 'International employees' }),
        h('span', { class: 'sub', text: nonUS.length + ' of ' + all.length })]),
      nonUS.length
        ? h('div', { class: 'card-b' }, [h('table', { class: 'dtable' }, [
            h('thead', {}, [h('tr', {}, [h('th', { text: 'Employee' }), h('th', { text: 'Location' }), h('th', { text: 'Region' })])]),
            h('tbody', {}, nonUS.map(function (x) {
              return h('tr', {}, [h('td', { text: x.name }), h('td', { text: x.location }), h('td', { text: x.region })]);
            }))
          ])])
        : h('div', { class: 'empty', text: 'Everyone in this cohort is based domestically.' })
    ]),
    h('section', { class: 'card' }, [
      h('div', { class: 'card-h' }, [h('h3', { text: 'Device / IT setup' }),
        h('span', { class: 'sub', text: noDevice.length + ' need follow-up' })]),
      h('div', { class: 'card-b' }, [h('table', { class: 'dtable' }, [
        h('thead', {}, [h('tr', {}, [h('th', { text: 'Employee' }), h('th', { text: 'Kit' }),
                                     h('th', { text: 'Ship date' }), h('th', { text: 'Access' })])]),
        h('tbody', {}, all.map(function (x) {
          return h('tr', {}, [
            h('td', { text: x.name }),
            h('td', { text: x.kitOrdered ? 'Ordered' : 'Not ordered' }),
            h('td', { text: x.deviceShipDate ? fmtDay(x.deviceShipDate) : '—' }),
            h('td', { text: x.oktaActivated ? fmtDay(x.oktaActivated) : (hasStarted(x) ? 'Pending' : '—') })
          ]);
        }))
      ])])
    ]),
    h('section', { class: 'card' }, [
      h('div', { class: 'card-h' }, [h('h3', { text: 'Hiring managers' }),
        h('span', { class: 'sub', text: plural(Object.keys(mgrs).length, 'manager') })]),
      h('div', { class: 'card-b' }, [hbarChart(mgrs)])
    ])
  ]);
  view.appendChild(cols);
}

/* ========================================================= PAGE: ANALYTICS */

// Long lists show the first few rows. The rest appear only when asked for.
function shortList(name, rows, limit) {
  return state.all[name] || rows.length <= limit + 1 ? rows : rows.slice(0, limit);
}
function moreButton(name, total, limit, what) {
  if (total <= limit + 1) return null;
  var on = !!state.all[name];
  return h('button', { type: 'button', id: 'more-' + name, class: 'more-btn', 'aria-expanded': String(on),
    text: on ? 'Show fewer' : 'Show all ' + total + ' ' + what,
    onclick: function () { state.all[name] = !on; render(); } });
}
function searchBox(id, key, label, onType) {
  return h('div', { class: 'ex-search' }, [
    h('span', { 'aria-hidden': 'true', text: '⌕' }),
    h('input', { type: 'text', id: id, value: state[key], 'aria-label': label, placeholder: label, autocomplete: 'off',
      oninput: function (e) { state[key] = e.target.value; if (onType) onType(); render(); } }),
    state[key] ? h('button', { type: 'button', 'aria-label': 'Clear search', text: '×',
      onclick: function () { state[key] = ''; render(); var n = document.getElementById(id); if (n) n.focus(); } }) : null
  ]);
}
function nameHit(x, q) {
  return [x.name, x.jobTitle].join(' ').toLowerCase().indexOf(q) !== -1;
}

/* Find people: one panel for every grouping. Numbers first; names appear when a
   group is opened, and a person's details when that person is opened. */
var EX_TABS = [
  { id: 'manager', hue: 'blue',   label: 'Manager',    many: 'managers',    filter: 'manager',   keys: function (x) { return [x.managerName || 'No manager listed']; } },
  { id: 'fn', hue: 'teal',        label: 'Team',       many: 'teams',       filter: 'fn',        keys: function (x) { return [x.fn || 'Other']; } },
  { id: 'region', hue: 'violet',    label: 'Region',     many: 'regions',     filter: 'region',    keys: function (x) { return [x.region || 'Unknown']; } },
  { id: 'dept', hue: 'indigo',      label: 'Department', many: 'departments', filter: 'dept',      keys: function (x) { return [x.department || 'Not specified']; } },
  { id: 'hrbp', hue: 'rose',      label: 'HRBP',       many: 'HRBPs',       filter: 'hrbp',      keys: function (x) { return [x.hrbp || 'Not assigned']; } },
  { id: 'recruiter', hue: 'orange', label: 'Recruiter',  many: 'recruiters',  filter: 'recruiter', keys: function (x) { return recruitersOf(x); } }
];
// Line icons for the tabs. Colour is never the only sign: every tab has a word and an icon.
var EX_ICONS = {
  manager:   ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M4.500 20.500c0-3.900 3.300-6.500 7.500-6.500s7.500 2.600 7.500 6.500'],
  fn:        ['M4 4h6.500v6.500H4z', 'M13.500 4H20v6.500h-6.500z', 'M4 13.500h6.500V20H4z', 'M13.500 13.500H20V20h-6.500z'],
  region:    ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M3 12h18', 'M12 3c3 3 3 15 0 18c-3-3-3-15 0-18z'],
  dept:      ['M4 20.500V8l8-4.500L20 8v12.500z', 'M9.500 20.500v-6h5v6'],
  hrbp:      ['M12 20s-7.500-4.600-7.500-10A4.300 4.300 0 0 1 12 7.400 4.300 4.300 0 0 1 19.500 10c0 5.400-7.500 10-7.500 10z'],
  recruiter: ['M10.500 17a6.500 6.500 0 1 0 0-13 6.500 6.500 0 0 0 0 13z', 'M15.500 15.500L20.500 20.500']
};
function tabIcon(id) {
  return svgEl('svg', { viewBox: '0 0 24 24', width: '18', height: '18', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
    EX_ICONS[id].map(function (p) { return svgEl('path', { d: p }); }));
}
function exploreGroups(list, tab) {
  var g = {};
  list.forEach(function (x) { tab.keys(x).forEach(function (k) { (g[k] || (g[k] = [])).push(x); }); });
  return g;
}
// How many people fit side by side: three on a computer, two on a tablet, one on a phone.
function peopleCols() { var w = window.innerWidth; return w >= 1000 ? 3 : w >= 680 ? 2 : 1; }
// Names run down each column. A person opens inside their own column, so several
// people can be open side by side and compared.
function peopleList(name, list) {
  var n = peopleCols(), limit = n === 1 ? 6 : n * 3;
  var rows = shortList(name, byName(list), limit), cols = [], at = 0;
  for (var c = 0; c < n; c++) {
    var size = Math.ceil((rows.length - at) / (n - c));
    if (size > 0) cols.push(rows.slice(at, at + size));
    at += size;
  }
  return h('div', { class: 'cal-card ex-people' }, [
    h('div', { class: 'ex-cols', style: 'grid-template-columns:repeat(' + n + ',minmax(0,1fr))' }, cols.map(function (col) {
      return h('ul', { class: 'who' }, col.map(function (x) {
        var open = !!state.exPeople[x.id];
        return personRow(x, open, function () { state.exPeople[x.id] = !open; render(); });
      }));
    })),
    moreButton(name, list.length, limit, 'people')
  ]);
}
function explorer(scoped) {
  var tab = EX_TABS.filter(function (t) { return t.id === state.exTab; })[0];
  var q = state.exQuery.trim().toLowerCase();
  var groups = exploreGroups(scoped, tab);
  var counts = {}; Object.keys(groups).forEach(function (k) { counts[k] = groups[k].length; });
  var keys = state.exSort === 'name' ? Object.keys(groups).sort(function (a, b) { return a.localeCompare(b); }) : byCountDesc(counts);
  var max = Math.max.apply(null, keys.map(function (k) { return counts[k]; }).concat([1]));
  var hits = q ? scoped.filter(function (x) { return nameHit(x, q); }) : [];
  if (q) keys = keys.filter(function (k) { return k.toLowerCase().indexOf(q) !== -1; });

  function group(k) {
    var open = state.exOpen === k, id = 'ex-' + tab.id + '-' + slugId(k);
    var need = groups[k].filter(function (x) { return hireFlags(x).length; }).length;
    return h('li', { class: open ? 'open' : '' }, [
      h('button', { type: 'button', id: id, class: 'ex-row', 'aria-expanded': String(open),
        onclick: function () { state.exOpen = open ? null : k; state.exPeople = {}; state.all.exp = false; render(); } }, [
        h('b', { text: k }),
        h('span', { class: 'ex-bar', 'aria-hidden': 'true' }, [h('i', { style: 'width:' + Math.max(3, Math.round(counts[k] / max * 100)) + '%' })]),
        h('span', { class: 'ex-n' }, [String(counts[k]), h('span', { class: 'sr', text: counts[k] === 1 ? ' person' : ' people' })]),
        h('span', { class: 'ex-c', 'aria-hidden': 'true' })
      ]),
      open ? h('div', { class: 'ex-in' }, [
        h('div', { class: 'ex-sum' }, [
          h('span', { class: need ? 'need' : 'fine', text: need ? plural(need, 'person needs', 'people need') + ' attention' : 'Everyone is on track' }),
          h('button', { type: 'button', class: 'chip-btn', text: 'See start dates',
            onclick: function () { state.filters[tab.filter] = k; state.layout = 'list'; go('cohorts', { month: null }); } })
        ]),
        peopleList('exp', groups[k])
      ]) : null
    ]);
  }

  var shown = q ? keys : shortList('exg', keys, 6);
  if (!q && state.exOpen && groups[state.exOpen] && shown.indexOf(state.exOpen) === -1) shown = shown.concat([state.exOpen]);
  return h('section', { class: 'card ex hue-' + tab.hue, 'aria-label': 'Find people' }, [
    h('div', { class: 'ex-top' }, [
      h('h3', { text: 'Find people' }),
      searchBox('ex-search', 'exQuery', 'Search a person, role or ' + (tab.id === 'hrbp' ? 'HRBP' : tab.label.toLowerCase()),
        function () { state.exOpen = null; state.exPeople = {}; state.all.exh = false; })
    ]),
    h('div', { class: 'ex-tabs', role: 'group', 'aria-label': 'Group people by' }, EX_TABS.map(function (t) {
      return h('button', { type: 'button', id: 'ex-tab-' + t.id, class: 'ex-tab hue-' + t.hue + (t === tab ? ' on' : ''), 'aria-pressed': String(t === tab),
        onclick: function () { state.exTab = t.id; state.exOpen = null; state.exPeople = {}; state.all.exg = false; render(); } }, [tabIcon(t.id), t.label]);
    })),
    q ? h('p', { class: 'ex-note', role: 'status', text: hits.length || keys.length
      ? [keys.length ? plural(keys.length, tab.label === 'HRBP' ? tab.label : tab.label.toLowerCase(), tab.many) : '', hits.length ? plural(hits.length, 'person', 'people') : ''].filter(Boolean).join(' and ') + ' found'
      : 'Nothing matches “' + state.exQuery.trim() + '”. Try part of a name.' }) : null,
    keys.length ? h('ul', { class: 'ex-list' }, shown.map(group)) : null,
    !q && !keys.length ? h('div', { class: 'empty', text: 'No data in the current selection.' }) : null,
    !q ? h('div', { class: 'ex-foot' }, [
      moreButton('exg', keys.length, 6, tab.many),
      h('button', { type: 'button', id: 'ex-sort', class: 'more-btn', text: state.exSort === 'name' ? 'Sort by number' : 'Sort A to Z',
        onclick: function () { state.exSort = state.exSort === 'name' ? 'count' : 'name'; render(); } })
    ]) : null,
    hits.length && !(state.exOpen && keys.length) ? peopleList('exh', hits) : null
  ]);
}

function renderAnalytics(view) {
  var scoped = applyFilters(HIRES);
  var joined = scoped.filter(function (x) { return x.startDate && x.startDate <= TODAY; });
  var fns   = tally(scoped, function (x) { return x.fn || 'Other'; });
  var months = tally(scoped.filter(function (x) { return !isUndated(x); }),
                     function (x) { return ym(opDate(x)); });
  var mgrs = tally(scoped, function (x) { return x.managerName || 'No manager listed'; });

  view.appendChild(h('div', { style: 'display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;margin-bottom:16px' }, [
    h('h2', { style: 'font-size:22px;font-weight:680;letter-spacing:-.6px', text: 'Onboarding analytics' }),
    h('span', { class: 'muted', style: 'font-size:12px',
      text: scoped.length + ' of ' + HIRES.length + ' employees' })
  ]));

  // Reuses the existing .kpi-row grid (auto-fit, wraps on narrow screens) —
  // only the tile markup inside it is new. "Already joined" / "Starting soon"
  // are the same two counts used everywhere else on this page, just shown as
  // a share of `scoped` instead of a raw count. joinedPct/startingSoonPct are
  // computed as complements of each other (100 - x) rather than two
  // independent divisions, so the two rounded ring percentages always sum to
  // exactly 100 — never 99.9/100.1 from independent rounding.
  var joinedPct = scoped.length ? (joined.length / scoped.length * 100) : 0;
  var startingSoonPct = scoped.length ? (100 - joinedPct) : 0;
  view.appendChild(h('div', { class: 'kpi-row' }, [
    statTile('Total employees tracked', statIconBody(iconPeople(), scoped.length), null, 'sky'),
    statTile('Already joined', ring(joinedPct), 'By ' + fmtDay(TODAY), 'green'),
    statTile('Starting soon', ring(startingSoonPct), 'After ' + fmtDay(TODAY), 'amber'),
    statTile('Teams / functions', statIconBody(iconTeams(), Object.keys(fns).length), null, 'teal'),
    statTile('Hiring managers', statIconBody(iconManager(), Object.keys(mgrs).length), null, 'blue')
  ]));

  view.appendChild(filterRow(scoped.length + ' employees'));

  view.appendChild(explorer(scoped));

  view.appendChild(h('div', { class: 'sec-title' }, ['Hiring over time', h('span', { class: 'rule' })]));
  view.appendChild(chartCard('Employees by month',
    null,
    columnChart(months, fmtMonthShort, ym(TODAY)), months, 'Month', fmtMonthShort, true));
}

/* ========================================================== PAGE: SESSIONS */

function renderSessions(view) {
  var sessions = (DATA.sessions || []).slice();
  var attendance = DATA.attendance || [];
  if (!sessions.length) {
    view.appendChild(h('div', { class: 'card' }, [h('div', { class: 'empty' }, [
      h('div', { class: 'big', text: 'No session data' }),
      'Rebuild operations_data.js to include the Mandatory Sessions sheet.'
    ])]));
    return;
  }
  if (state.sessionId) return renderSessionDetail(view, sessions, attendance);

  // Everything below, numbers included, follows the chosen cohort.
  if (state.sessionCohort) {
    sessions = sessions.filter(function (s) { return String(s.Cohort) === state.sessionCohort; });
    var ids = sessions.map(function (s) { return s['Session ID']; });
    attendance = attendance.filter(function (a) { return ids.indexOf(a['Session ID']) !== -1; });
  }
  // Joining dates exist only on the calendar, so the list cannot filter by them.
  if (state.sessionLayout === 'list' && CAL_KINDS[state.sessionReq] && CAL_KINDS[state.sessionReq].one) state.sessionReq = '';
  view.appendChild(cohortPicker());

  var upcoming = sessions.filter(function (s) { return String(s.Date) >= TODAY; });
  var past     = sessions.filter(function (s) { return String(s.Date) < TODAY; });
  var mandatory = sessions.filter(function (s) { return s.Requirement === 'Mandatory'; });
  var attended = attendance.filter(function (a) { return a.Attendance === 'Attended'; }).length;
  var pastSeats = attendance.filter(function (a) {
    var s = sessions.filter(function (x) { return x['Session ID'] === a['Session ID']; })[0];
    return s && String(s.Date) < TODAY && a.Attendance !== 'Not required';
  }).length;

  view.appendChild(h('div', { class: 'kpi-row' }, [
    kpi(sessions.length, 'Sessions scheduled', plural(mandatory.length, 'mandatory session')),
    kpi(upcoming.length, 'Upcoming', 'From ' + fmtDay(TODAY), 'accent'),
    kpi(past.length, 'Delivered', 'Before ' + fmtDay(TODAY)),
    kpi(pastSeats ? Math.round(attended / pastSeats * 100) + '%' : '—', 'Attendance rate',
        pastSeats ? attended + ' of ' + pastSeats + ' seats' : 'No past sessions')
  ]));

  if (state.sessionLayout === 'calendar') {
    if (!state.sessionMonth) state.sessionMonth = ym(TODAY);
    var bar = calendarBar();
    bar.classList.add('below');
    view.appendChild(bar);
    view.appendChild(h('div', { class: 'filters' }, [sessionSearch()]));
    renderCalendar(view, sessionEvents());
    return;
  }

  var tabs = h('div', { class: 'month-bar', style: 'margin-top:18px' }, [
    h('button', {
      class: 'chip-btn' + (state.sessionTab === 'upcoming' ? ' on' : ''), text: 'Upcoming (' + upcoming.length + ')',
      onclick: function () { state.sessionTab = 'upcoming'; render(); }
    }),
    h('button', {
      class: 'chip-btn' + (state.sessionTab === 'past' ? ' on' : ''), text: 'Past (' + past.length + ')',
      onclick: function () { state.sessionTab = 'past'; render(); }
    }),
    h('button', {
      class: 'chip-btn' + (state.sessionTab === 'all' ? ' on' : ''), text: 'All',
      onclick: function () { state.sessionTab = 'all'; render(); }
    }),
    h('div', { class: 'mo-spacer' }),
    layoutToggle()
  ]);
  view.appendChild(tabs);

  // The page is named for mandatory sessions but the catalogue also carries
  // recommended ones; the filter makes which is which an explicit choice.
  view.appendChild(h('div', { class: 'filters' }, [
    h('span', { class: 'fl', text: 'Requirement' }),
    h('select', {
      'aria-label': 'Requirement',
      onchange: function (e) { state.sessionReq = e.target.value; render(); }
    }, [
      h('option', { value: '', text: 'Mandatory + recommended' }),
      h('option', { value: 'Mandatory',   selected: state.sessionReq === 'Mandatory' ? true : null,   text: 'Mandatory only' }),
      h('option', { value: 'Recommended', selected: state.sessionReq === 'Recommended' ? true : null, text: 'Recommended only' })
    ]),
    sessionSearch()
  ]));

  var list = state.sessionTab === 'upcoming' ? upcoming : state.sessionTab === 'past' ? past : sessions;
  list = list.filter(function (s) {
    if (state.sessionReq && s.Requirement !== state.sessionReq) return false;
    return sessionMatches(s);
  });
  list = list.slice().sort(function (a, b) {
    return state.sessionTab === 'past' ? String(b.Date).localeCompare(String(a.Date))
                                       : String(a.Date).localeCompare(String(b.Date));
  });

  var card = h('section', { class: 'card' }, [
    h('div', { class: 'card-h' }, [
      h('h3', { text: 'Sessions' }),
      h('span', { class: 'sub', text: plural(list.length, 'session') })
    ])
  ]);
  var body = h('div', {});
  list.forEach(function (s) {
    var who = audience(s), isPast = who.past;
    body.appendChild(h('button', {
      class: 'sess-row',
      onclick: function () { state.sessionId = s['Session ID']; render(); }
    }, [
      h('div', {}, [h('div', { class: 'sd', text: fmtDay(String(s.Date)) }),
                    h('div', { class: 'st-time', text: String(s.Time || '') })]),
      h('div', {}, [h('div', { class: 'sn', text: String(s['Session Name']) }),
                    h('div', { class: 'sf', text: String(s.Facilitator || '') + ' · ' + String(s['Duration (min)'] || '') + ' min' })]),
      h('div', { class: 's-hide' }, [h('span', { class: 'tag' + (s.Requirement === 'Mandatory' ? ' warn' : ''), text: String(s.Requirement) })]),
      h('div', { class: 's-hide s-cohort muted', style: 'font-size:12px', text: 'Cohort ' + fmtDay(String(s.Cohort)) }),
      h('div', { class: 's-hide muted', style: 'font-size:12px' }, [
        who.done + ' / ' + who.need.length + (isPast ? ' attended' : ' registered'),
        who.skip.length ? h('small', { class: 'sk', text: who.skip.length + ' not required' }) : null,
        who.waiting ? h('small', { class: 'sk', text: who.waiting + ' waiting for email' }) : null]),
      h('div', {}, [statusBadge(isPast ? 'completed' : 'upcoming')])
    ]));
  });
  if (!list.length) body.appendChild(h('div', { class: 'empty', text: 'No sessions in this tab.' }));
  card.appendChild(body);
  view.appendChild(card);
}

function sessionSearch() {
  return h('input', {
    type: 'text', id: 'session-search', value: state.sessionQuery,
    style: 'flex:1;min-width:190px;max-width:320px;padding:6px 10px;border:1px solid var(--border);border-radius:var(--r-sm)',
    placeholder: 'Search session or cohort…', 'aria-label': 'Search sessions',
    oninput: function (e) { state.sessionQuery = e.target.value; state.sessionDay = null; render(); }
  });
}

function renderSessionDetail(view, sessions, attendance) {
  var s = sessions.filter(function (x) { return x['Session ID'] === state.sessionId; })[0];
  if (!s) { state.sessionId = null; return renderSessions(view); }
  var who = audience(s), isPast = who.past;

  view.appendChild(h('button', {
    class: 'chip-btn', style: 'margin-bottom:16px',
    onclick: function () { state.sessionId = null; syncHash(); render(); }
  }, ['‹ Back to sessions']));

  // Need to attend = the three boxes after it, plus anything with no record.
  var bad = who.count(isPast ? 'Absent' : 'Not registered');
  var third = isPast ? who.count('Excused') : who.waiting;
  var other = who.need.length - who.done - bad - third;
  view.appendChild(h('div', { class: 'kpi-row' }, [
    kpi(who.need.length, 'Need to attend', 'Out of ' + plural(who.all.length, 'person', 'people') + ' in this cohort', 'accent'),
    kpi(who.done, isPast ? 'Attended' : 'Registered', fmtLong(String(s.Date))),
    kpi(bad, isPast ? 'Absent' : 'Not registered', bad ? 'Needs follow-up' : 'Nobody to follow up', bad ? 'attention' : null),
    kpi(third, isPast ? 'Excused' : 'Waiting for work email', other ? other + ' with no record'
      : isPast ? 'Approved absence' : third ? 'Cannot be invited yet' : 'Everyone can be invited'),
    kpi(who.skip.length, 'Do not need to attend', who.skip.length ? 'Reasons are listed below' : 'Everyone needs this session')
  ]));
  view.appendChild(h('p', { class: 'muted', style: 'font-size:11.5px;margin:8px 0 0',
    text: String(s.Requirement) + ' · ' + String(s.Facilitator || 'No facilitator recorded') +
          ' · ' + String(s['Duration (min)'] || '?') + ' min' }));

  view.appendChild(h('div', { style: 'display:flex;align-items:center;gap:10px;margin:18px 0 12px;flex-wrap:wrap' }, [
    h('h3', { style: 'font-size:17px;font-weight:660;letter-spacing:-.3px', text: String(s['Session Name']) }),
    statusBadge(isPast ? 'completed' : 'upcoming'),
    safeUrl(s['Join Link']) ? h('a', { href: safeUrl(s['Join Link']), target: '_blank',
                                       rel: 'noopener noreferrer',
                                       style: 'font-size:12px', text: 'Join link ↗' }) : null
  ]));

  function table(title, sub, list, heads, cells) {
    view.appendChild(h('section', { class: 'card', style: 'margin-bottom:16px' }, [
      h('div', { class: 'card-h' }, [h('h3', { text: title }), h('span', { class: 'sub', text: sub })]),
      h('div', { class: 'card-b', style: 'overflow-x:auto' }, [h('table', { class: 'dtable who' }, [
        h('thead', {}, [h('tr', {}, heads.map(function (t) { return h('th', { text: t }); }))]),
        h('tbody', {}, list.map(function (x) { return h('tr', {}, cells(x).map(function (c) { return h('td', {}, [c]); })); }))
      ])])
    ]));
  }
  function person(x) {
    return h('div', {}, [x.name + (x.hire ? '' : ' (not in cohort)'), x.role ? h('small', { class: 'sk', text: x.role }) : null]);
  }
  table('Who needs to attend (' + who.need.length + ')', 'Cohort ' + fmtLong(String(s.Cohort)), who.need,
    ['Person', 'Work email', 'Status'], function (x) {
      var good = x.status === 'Attended' || x.status === 'Registered';
      return [person(x), x.email || 'Not created yet', h('span', { class: 'tag ' + (good ? 'on' : 'warn') }, [
        h('span', { 'aria-hidden': 'true', text: good ? '✓' : '!' }), x.status])];
    });
  if (who.skip.length) table('Who does not need to attend (' + who.skip.length + ')', 'Not counted in the attendance rate', who.skip,
    ['Person', 'Reason'], function (x) { return [person(x), x.reason || 'No reason recorded']; });
}

/* ========================================================= PAGE: Fast-Track */

function renderFastTrack(view) {
  var members = HIRES.filter(function (x) { return x.pilot; });
  if (!members.length) {
    view.appendChild(h('div', { class: 'card' }, [h('div', { class: 'empty' }, [
      h('div', { class: 'big', text: 'No fast-track members' }),
      'No employee in the tracker matched the fast-track membership sheet.'
    ])]));
    return;
  }
  var joined = members.filter(function (x) { return x.startDate && x.startDate <= TODAY; });
  var tracks = tally(members, function (x) { return x.pilotTrack || 'Unassigned'; });
  var coaches = tally(members, function (x) { return x.pilotCoach || 'Unassigned'; });

  view.appendChild(h('div', { style: 'display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;margin-bottom:6px' }, [
    h('h2', { style: 'font-size:22px;font-weight:680;letter-spacing:-.6px', text: 'Fast-Track Programme' }),
    h('span', { class: 'tag pilot', text: 'SEPARATE PROGRAMME' })
  ]));
  view.appendChild(h('p', { class: 'muted', style: 'font-size:12.5px;margin-bottom:18px',
    text: 'Runs alongside standard onboarding.' }));

  view.appendChild(h('div', { class: 'kpi-row' }, [
    kpi(members.length, 'Members'),
    kpi(joined.length, 'Joined', 'On or before ' + fmtDay(TODAY)),
    kpi(members.length - joined.length, 'Upcoming', 'Yet to start'),
    kpi(Object.keys(tracks).length, 'Tracks', Object.keys(tracks).join(' · '))
  ]));

  view.appendChild(h('div', { class: 'sec-title' }, ['Programme shape', h('span', { class: 'rule' })]));
  view.appendChild(h('div', { class: 'chart-grid' }, [
    chartCard('Members by track', null, hbarChart(tracks), tracks, 'Track'),
    chartCard('Members by coach', null, hbarChart(coaches), coaches, 'Coach'),
    chartCard('Members by team / function', null,
      hbarChart(tally(members, function (x) { return x.fn; })),
      tally(members, function (x) { return x.fn; }), 'Team')
  ]));

  view.appendChild(h('div', { class: 'sec-title' }, [
    'Members', h('span', { class: 'rule' }), h('span', { class: 'n', text: String(members.length) })
  ]));
  var ftq = state.ftQuery.trim().toLowerCase();
  var found = members.filter(function (x) { return !ftq || [x.name, x.jobTitle, x.pilotTrack, x.pilotCoach].join(' ').toLowerCase().indexOf(ftq) !== -1; })
    .sort(function (a, b) { return a.startDate.localeCompare(b.startDate) || a.name.localeCompare(b.name); });
  view.appendChild(h('section', { class: 'card' }, [
    h('div', { class: 'ex-top' }, [searchBox('ft-search', 'ftQuery', 'Search a member, role, track or coach')]),
    !found.length ? h('div', { class: 'empty', text: 'Nobody matches that search.' }) :
    h('div', { class: 'card-b' }, [h('div', { class: 'mgr-wrap' }, [
      h('table', { class: 'mgr-table ft' }, [
        h('thead', {}, [h('tr', {}, [h('th', { text: 'Member' }), h('th', { text: 'Role' }),
                                     h('th', { text: 'Track' }), h('th', { text: 'Coach' }),
                                     h('th', { text: 'Started' }), h('th', { text: 'Status' })])]),
        h('tbody', {}, shortList('ft', found, 8).map(function (x) {
          return h('tr', {}, [
            h('td', {}, [h('b', { text: x.name })]),
            h('td', { class: 'names', text: x.jobTitle }),
            h('td', { text: x.pilotTrack || '—' }),
            h('td', { text: x.pilotCoach || '—' }),
            h('td', { text: fmtDay(x.startDate) }),
            h('td', {}, [h('span', { class: 'tag ' + (x.pilotStatus === 'Completed' ? 'on' : ''), text: x.pilotStatus || '—' })])
          ]);
        }))
      ])
    ]), moreButton('ft', found.length, 8, 'members')])
  ]));

  view.appendChild(h('div', { style: 'margin-top:16px' }, [
    h('button', {
      class: 'chip-btn on', text: 'View fast-track members in the cohort view →',
      onclick: function () { state.filters.kind = 'fast-track'; go('cohorts', { month: null }); }
    })
  ]));
}

/* ===================================================== PAGE: First 90 Days
   The hiring manager's tool: agree goals in week 1, then check in at day 30,
   60 and 90. Every goal belongs to one check-in, so a check-in always has
   something concrete to look at. It records progress on goals and never
   scores the person. */

var STOPS = [
  { id: 'goals', day: 7,  label: 'Week 1', name: 'Goals' },
  { id: '30',    day: 30, label: 'Day 30', name: 'First check-in' },
  { id: '60',    day: 60, label: 'Day 60', name: 'Progress' },
  { id: '90',    day: 90, label: 'Day 90', name: 'Results' }
];
// [goal, how you will both know it is done] for day 30, 60 and 90.
var GOAL_GUIDE = {
  'Engineering':       [['Ship a first small change', 'It is live and reviewed'], ['Own one feature', 'Released with tests'], ['Lead a small project', 'Delivered on the agreed date']],
  'GTM':               [['Explain our product to a customer', 'A manager has heard the pitch'], ['Run customer calls alone', 'Five calls with notes'], ['Build an own pipeline', 'Pipeline meets the agreed target']],
  'Product':           [['Learn our users and roadmap', 'Five user calls summarised'], ['Own one product area', 'Priorities agreed with the team'], ['Deliver one improvement', 'Released and measured']],
  'Finance & Legal':   [['Learn our key processes', 'One month-end or review shadowed'], ['Run one process alone', 'Done on time without errors'], ['Improve one process', 'Change agreed and in use']],
  'People & HR':       [['Meet the teams you support', 'Every team lead met'], ['Run one HR process alone', 'Done on time, feedback collected'], ['Improve one employee step', 'Change agreed and in use']],
  'InfoSec / IT':      [['Learn our systems and risks', 'System map explained back'], ['Handle requests alone', 'Answered within the agreed time'], ['Close one known risk', 'Fix tested and recorded']],
  'Marketing':         [['Learn our brand and audience', 'First piece approved'], ['Run one campaign', 'Live on the agreed date'], ['Report what worked', 'Results shared with next steps']]
};
var GOAL_DEFAULT = [['Learn the role and the team', 'Main tasks explained back'], ['Do the main tasks alone', 'Agreed quality, on time'], ['Improve one way of working', 'Change agreed and in use']];
var ASK = {
  goals: ['What does good work look like in this role?', 'What should they decide alone, and what should they check with you?', 'How do they like to receive feedback?'],
  '30':  ['What is clearer now, and what is still confusing?', 'Do you have the tools and people you need?', 'What should I do more of, or less of?'],
  '60':  ['Which work are you proud of so far?', 'Where are you stuck or waiting for someone?', 'Which skill should we build next?'],
  '90':  ['Which goals did you meet, and what helped?', 'What would have made these 90 days easier?', 'What do you want to own next?']
};
var RESULT = { met: ['Met', 'on'], part: ['Partly met', 'warn'], no: ['Not yet', 'crit'] };

var PLAN_KEY = 'onboarding-90-days', planSaved = {};
try { planSaved = JSON.parse(localStorage.getItem(PLAN_KEY) || '{}') || {}; } catch (e) { planSaved = {}; }
function savePlans() { try { localStorage.setItem(PLAN_KEY, JSON.stringify(planSaved)); } catch (e) { /* private mode */ } }

function planNumber(id) {          // a steady number per person, so the demo never shuffles
  var n = 7; String(id).split('').forEach(function (c) { n = (n * 31 + c.charCodeAt(0)) % 100003; }); return n;
}
// Demo history for one person, with anything saved in this browser on top.
function planFor(x) {
  var start = opDate(x), n = planNumber(x.id), mine = planSaved[x.id] || {}, checks = {};
  var goals = (GOAL_GUIDE[x.fn] || GOAL_DEFAULT).map(function (g) { return g.slice(); });
  var set = addDays(start, 7) <= TODAY && n % 6 !== 0;
  if (set) ['30', '60', '90'].forEach(function (k, i) {
    if (addDays(start, +k) <= TODAY && (n >> (i + 2)) % 5 !== 0) {
      var r = (n >> (i + 1)) % 10;
      checks[k] = { r: r < 6 ? 'met' : r < 9 ? 'part' : 'no', well: '', help: r === 9 ? 'More time with the team' : '' };
    }
  });
  Object.keys(mine.checks || {}).forEach(function (k) { checks[k] = mine.checks[k]; });
  return { start: start, goals: mine.goals || goals, set: set || !!mine.goals, checks: checks };
}
function stopState(plan, stop, today) {
  if (stop.id === 'goals' ? plan.set : plan.checks[stop.id]) return 'done';
  var due = addDays(plan.start, stop.day);
  return due < today ? 'late' : addDays(today, 7) >= due ? 'due' : 'next';
}
function planStatus(plan, today) {
  var st = STOPS.map(function (s) { return stopState(plan, s, today); });
  var last = ['90', '60', '30'].filter(function (k) { return plan.checks[k]; })[0];
  if (st.indexOf('late') > -1) return 'late';
  if (last && plan.checks[last].r === 'no') return 'help';
  return st.indexOf('due') > -1 ? 'due' : 'ok';
}
var PLAN_STATUS = { late: ['Overdue', 'crit'], help: ['Needs support', 'warn'], due: ['Due this week', 'pilot'], ok: ['On track', 'on'] };
var STOP_WORD = { done: 'Done', late: 'Overdue', due: 'Due this week', next: 'Upcoming' };

function planPeople() {            // started in the last 90 days (plus a week to close), or joining within 30
  return HIRES.filter(function (x) {
    var s = opDate(x); return s && s >= addDays(TODAY, -97) && s <= addDays(TODAY, 30);
  });
}
function planTrack(plan, open, onPick) {
  return h(onPick ? 'div' : 'span', { class: 'p90-track' + (onPick ? ' big' : ''), role: onPick ? 'group' : null, 'aria-label': onPick ? 'Check-ins' : null }, STOPS.map(function (s) {
    var st = stopState(plan, s, TODAY), kids = [h('i', { 'aria-hidden': 'true', text: st === 'done' ? '✓' : '' }),
      h('b', { text: s.label })];
    if (onPick) kids.push(h('small', { text: fmtDay(addDays(plan.start, s.day)) }), h('small', { class: 'w', text: STOP_WORD[st] }));
    else kids.push(h('span', { class: 'sr', text: ' ' + STOP_WORD[st] }));
    return h(onPick ? 'button' : 'span', { type: onPick ? 'button' : null, id: onPick ? 'p90-' + s.id : null, class: 'stp ' + st + (open === s.id ? ' on' : ''),
      'aria-pressed': onPick ? String(open === s.id) : null, onclick: onPick ? function () { onPick(s.id); } : null }, kids);
  }));
}
function dayText(start) {
  var g = Math.round((d(TODAY) - d(start)) / 864e5);
  return g < 0 ? 'Joins in ' + plural(-g, 'day') : 'Day ' + Math.max(g, 1);
}

function renderFirst90(view) {
  if (state.plan) {
    var one = HIRES.filter(function (x) { return x.id === state.plan; })[0];
    if (one) { renderPlan(view, one); return; }
    state.plan = null;
  }
  var everyone = planPeople(), mgr = state.planMgr;
  var people = everyone.filter(function (x) { return !mgr || x.managerName === mgr; })
    .map(function (x) { var p = planFor(x); return { x: x, p: p, s: planStatus(p, TODAY) }; });
  view.appendChild(h('div', { class: 'p90-hero' }, [
    h('h1', {}, ['The first 90 days, ', h('em', { text: 'made clear.' })]),
    h('p', { text: 'Agree goals in week 1. Check in at day 30, 60 and 90.' })
  ]));
  view.appendChild(h('div', { class: 'pick' }, [
    h('select', { id: 'p90-mgr', 'aria-label': 'Hiring manager', onchange: function (e) { state.planMgr = e.target.value; render(); } },
      [h('option', { value: '', text: 'All hiring managers' })].concat(uniq(everyone.map(function (x) { return x.managerName; }).filter(Boolean)).sort().map(function (m) {
        return h('option', { value: m, selected: m === mgr, text: m });
      }))),
    searchBox('p90-search', 'planQuery', 'Search a new joiner or role')
  ]));

  // What leadership asks for, counted from the same check-ins.
  var due = 0, done = 0, set = 0, setDue = 0, met = 0, results = 0;
  people.forEach(function (o) {
    STOPS.forEach(function (s) {
      var st = stopState(o.p, s, TODAY), past = addDays(o.p.start, s.day) <= TODAY;
      if (s.id === 'goals') { if (past) { setDue++; if (st === 'done') set++; } }
      else { if (past) { due++; if (st === 'done') done++; } var c = o.p.checks[s.id]; if (c) { results++; if (c.r === 'met') met++; } }
    });
  });
  function pc(a, b) { return b ? Math.round(a / b * 100) + '%' : '—'; }
  view.appendChild(h('div', { class: 'kpi-row' }, [
    kpi(people.length, 'People in their first 90 days', 'Including those joining soon'),
    kpi(pc(set, setDue), 'Goals agreed', set + ' of ' + setDue + ' due'),
    kpi(pc(done, due), 'Check-ins done', done + ' of ' + due + ' due'),
    kpi(pc(met, results), 'Goals fully met', met + ' of ' + results + ' reviewed')
  ]));

  var order = ['late', 'help', 'due', 'ok'], f = state.planStatus;
  view.appendChild(h('div', { class: 'cal-chips p90-chips' }, [['', 'Everyone']].concat(order.map(function (k) { return [k, PLAN_STATUS[k][0]]; })).map(function (c) {
    var n = people.filter(function (o) { return !c[0] || o.s === c[0]; }).length;
    return h('button', { type: 'button', id: 'p90-f-' + (c[0] || 'all'), class: 'cal-chip' + (f === c[0] ? ' on' : ''), 'aria-pressed': String(f === c[0]),
      onclick: function () { state.planStatus = c[0]; render(); } }, [c[1], ' ', h('b', { text: String(n) })]);
  })));
  var pq = state.planQuery.trim().toLowerCase();
  var list = people.filter(function (o) { return (!f || o.s === f) && (!pq || nameHit(o.x, pq)); }).sort(function (a, b) {
    return order.indexOf(a.s) - order.indexOf(b.s) || a.p.start.localeCompare(b.p.start) || a.x.name.localeCompare(b.x.name);
  });
  view.appendChild(h('div', { class: 'card p90-list' }, list.length ? shortList('p90', list, 8).map(function (o) {
    return h('button', { type: 'button', class: 'p90-row', onclick: function () { openPlan(o.x.id); } }, [
      h('span', { class: 'avatar', 'aria-hidden': 'true', text: initials(o.x) }),
      h('span', { class: 'nm' }, [h('b', { text: o.x.name }), h('small', { text: o.x.jobTitle || 'Role not recorded' }), h('small', { text: 'Manager: ' + (o.x.managerName || 'Not listed') })]),
      h('span', { class: 'dy', text: dayText(o.p.start) }),
      planTrack(o.p),
      h('span', { class: 'tag ' + PLAN_STATUS[o.s][1], text: PLAN_STATUS[o.s][0] })
    ]);
  }).concat([moreButton('p90', list.length, 8, 'people')]) : [h('p', { class: 'muted', style: 'padding:22px', text: pq ? 'Nobody matches that search.' : 'Nobody has this status right now.' })]));

  view.appendChild(roiCard());
}
function openPlan(id, step) { state.plan = id; state.planStep = step || null; state.planNote = ''; go('manager'); window.scrollTo(0, 0); }

/* Hours and money saved, from the visitor's own numbers. Nothing here is a claim. */
function roiCard() {
  var v = state.roi, out = h('div', { class: 'p90-out', role: 'status' });
  function sum() {
    var hrs = Math.max(0, v.before - v.after) * v.hires;
    clear(out);
    out.appendChild(h('div', {}, [h('b', { text: Math.round(hrs).toLocaleString('en-US') }), h('span', { text: 'hours saved a year' })]));
    out.appendChild(h('div', {}, [h('b', { text: '$' + Math.round(hrs * v.cost).toLocaleString('en-US') }), h('span', { text: 'value of that time' })]));
  }
  sum();
  return h('section', { class: 'card p90-roi' }, [
    h('div', {}, [h('h2', { text: 'Show leadership the return' }), h('p', { text: 'Example numbers. Change them to yours.' }),
      h('div', { class: 'f' }, [['hires', 'New hires a year'], ['before', 'Manual hours per hire, before'], ['after', 'Manual hours per hire, after'], ['cost', 'Cost of one hour ($)']].map(function (k) {
        return h('label', {}, [k[1], h('input', { type: 'number', min: '0', id: 'roi-' + k[0], value: String(v[k[0]]), oninput: function (e) { v[k[0]] = Math.max(0, +e.target.value || 0); sum(); } })]);
      }))]),
    out
  ]);
}

function renderPlan(view, x) {
  var p = planFor(x);
  var step = state.planStep || (STOPS.filter(function (s) { return stopState(p, s, TODAY) !== 'done'; })[0] || STOPS[3]).id;
  var stop = STOPS.filter(function (s) { return s.id === step; })[0], i = STOPS.indexOf(stop) - 1, st = planStatus(p, TODAY);
  function store(fn) { var m = planSaved[x.id] = planSaved[x.id] || {}; fn(m); savePlans(); state.planStep = step; render(); }
  view.appendChild(h('button', { class: 'chip-btn', type: 'button', text: '‹ All new hires', onclick: function () { state.plan = null; go('manager'); } }));
  view.appendChild(h('div', { class: 'p90-who' }, [h('span', { class: 'avatar', 'aria-hidden': 'true', text: initials(x) }),
    h('div', {}, [h('h1', { text: x.name }), h('p', { text: (x.jobTitle || 'Role not recorded') + ' · Manager: ' + (x.managerName || 'Not listed') })]),
    h('b', { text: dayText(p.start) }), h('span', { class: 'tag ' + PLAN_STATUS[st][1], text: PLAN_STATUS[st][0] })]));
  view.appendChild(planTrack(p, step, function (id) { state.planStep = id; state.planNote = ''; render(); }));

  var form;
  if (step === 'goals') {
    form = h('form', { class: 'card p90-form', onsubmit: function (e) {
      e.preventDefault(); var q = e.target.querySelectorAll('input'), g = [0, 1, 2].map(function (n) { return [q[n * 2].value.trim(), q[n * 2 + 1].value.trim()]; });
      state.planNote = 'Goals saved in this browser.'; store(function (m) { m.goals = g; });
    } }, [h('h2', { text: 'Agree three goals' }), h('p', { text: 'One for each check-in. Edit them together with ' + x.first + '.' })].concat(p.goals.map(function (g, n) {
      return h('fieldset', {}, [h('legend', { text: STOPS[n + 1].label }),
        h('label', {}, ['Goal', h('input', { required: true, maxlength: '90', value: g[0] })]),
        h('label', {}, ['How you will know', h('input', { required: true, maxlength: '90', value: g[1] })])]);
    }), [h('div', { class: 'end' }, [h('button', { class: 'cal-open', type: 'submit', text: p.set ? 'Save changes' : 'Agree these goals' }), h('span', { role: 'status', text: state.planNote })])]));
  } else {
    var c = p.checks[step] || {};
    form = h('form', { class: 'card p90-form', onsubmit: function (e) {
      e.preventDefault(); var t = e.target, r = t.querySelector('input:checked'); if (!r) return;
      state.planNote = 'Check-in saved in this browser.';
      store(function (m) { m.checks = m.checks || {}; m.checks[step] = { r: r.value, well: t.querySelector('#p90-well').value.trim(), help: t.querySelector('#p90-help').value.trim() }; });
    } }, [h('h2', { text: stop.label + ': ' + stop.name }),
      h('div', { class: 'goal' }, [h('small', { text: 'Goal' }), h('b', { text: p.goals[i][0] }), h('span', { text: p.goals[i][1] })]),
      h('fieldset', { class: 'res' }, [h('legend', { text: 'Was this goal met?' })].concat(Object.keys(RESULT).map(function (k) {
        return h('label', {}, [h('input', { type: 'radio', name: 'r', value: k, required: true, checked: c.r === k }), h('span', { text: RESULT[k][0] })]);
      }))),
      h('label', {}, ['What went well', h('textarea', { id: 'p90-well', rows: '2', maxlength: '400' }, [c.well || ''])]),
      h('label', {}, ['Support they need from you', h('textarea', { id: 'p90-help', rows: '2', maxlength: '400' }, [c.help || ''])]),
      h('div', { class: 'end' }, [h('button', { class: 'cal-open', type: 'submit', text: c.r ? 'Save changes' : 'Save check-in' }), h('span', { role: 'status', text: state.planNote })])]);
  }
  view.appendChild(h('div', { class: 'p90-two' }, [form, h('div', {}, [
    h('section', { class: 'card p90-ask' }, [h('h2', { text: 'Ask in this conversation' }), h('ol', {}, ASK[step].map(function (q) { return h('li', { text: q }); }))]),
    h('section', { class: 'card p90-ask' }, [h('h2', { text: 'Progress so far' }), h('ul', {}, STOPS.slice(1).map(function (s, n) {
      var k = p.checks[s.id];
      return h('li', {}, [h('span', {}, [h('small', { text: s.label }), p.goals[n][0]]), h('span', { class: 'tag ' + (k ? RESULT[k.r][1] : stopState(p, s, TODAY) === 'late' ? 'crit' : ''), text: k ? RESULT[k.r][0] : STOP_WORD[stopState(p, s, TODAY)] })]);
    }))]),
    h('p', { class: 'muted p90-note', text: 'Demo people. This records goals, never a score for the person. Your changes stay in this browser.' })
  ])]));
}

/* ===================================================== PAGE: SEARCH RESULTS */

function renderSearch(view) {
  var q = state.query.trim();
  var hits = HIRES.filter(function (x) { return searchMatch(x, q); });
  view.appendChild(h('div', { style: 'margin-bottom:14px' }, [
    h('h2', { style: 'font-size:20px;font-weight:670;letter-spacing:-.5px', text: 'Results for “' + q + '”' }),
    h('span', { class: 'muted', style: 'font-size:12.5px', text: plural(hits.length, 'matching employee') })
  ]));
  if (!hits.length) {
    view.appendChild(h('div', { class: 'card' }, [h('div', { class: 'empty' }, [
      h('div', { class: 'big', text: 'Nothing found' }),
      'Search covers employee, manager, recruiter, HRBP, role, department, location and email.'
    ])]));
    return;
  }
  // Also surface which people-fields matched, so a search for a manager reads
  // as "this manager's hires" rather than an unexplained list.
  ['managerName', 'recruiter', 'hrbp'].forEach(function (field) {
    var names = uniq(hits.map(function (x) { return x[field]; }).filter(function (v) {
      return v && v.toLowerCase().indexOf(q.toLowerCase()) !== -1;
    }));
    if (!names.length) return;
    var lbl = field === 'managerName' ? 'Manager' : field === 'recruiter' ? 'Recruiter' : 'HRBP';
    view.appendChild(h('div', { class: 'sec-title' }, [lbl + ' match', h('span', { class: 'rule' })]));
    names.forEach(function (n) {
      var own = HIRES.filter(function (x) { return x[field] === n; });
      var fkey = field === 'managerName' ? 'manager' : field;
      view.appendChild(h('button', {
        class: 'sr-item',
        onclick: function () {
          Object.keys(state.filters).forEach(function (k) { state.filters[k] = ''; });
          state.filters[fkey] = n;
          go('cohorts', { month: null });
        }
      }, [
        h('div', {}, [h('div', { class: 'nm', text: n }), h('div', { class: 'mt', text: lbl })]),
        h('div', { class: 'rt', text: plural(own.length, 'employee') + '  ›' })
      ]));
    });
  });

  view.appendChild(h('div', { class: 'sec-title' }, ['Employees', h('span', { class: 'rule' }),
    h('span', { class: 'n', text: String(hits.length) })]));
  var list = h('div', { class: 'hire-list' });
  hits.slice().sort(function (a, b) { return (a.startDate || '').localeCompare(b.startDate || ''); })
      .forEach(function (x) { list.appendChild(hireCard(x)); });
  view.appendChild(list);
}

/* --------------------------------------------------------------- routing */
// The hash keeps a view shareable and survives a reload. It is written on
// navigation and read on load / back-button, never in the middle of a render.
var muteHash = false;
/* ==================================================== PAGE: Team and Bench
   For a recruitment company: who is learning, who is working for a client, who
   is on the bench and why. Every person here is made up. The bench reason is
   always shown, because "the client has no openings" and "results are below
   target" need different action and must never look the same. */
var TARGET = { calls: 300, resumes: 25, interviews: 4 };      // agreed target for 30 days
var THEORY_DAYS = 15, OJT_DAYS = 30;
var DUTIES = {
  'Trainee Recruiter': ['Finish 15 days of theory', 'Practise calls with a coach', 'Learn how to match a resume to a job'],
  'Sourcer':           ['Find candidates', 'Make the first call', 'Pass good matches to a recruiter'],
  'Recruiter':         ['Call candidates', 'Check skills and fit', 'Submit resumes to the client', 'Arrange interviews', 'Follow up until the joining day'],
  'Senior Recruiter':  ['Look after one client', 'Submit resumes and arrange interviews', 'Follow up on payment', 'Coach new recruiters']
};
var REASONS = {
  openings: { label: 'Client has no openings',  hue: 'sky',   note: 'Not a performance issue', act: 'Move to another client' },
  ended:    { label: 'Client contract ended',   hue: 'violet', note: 'Not a performance issue', act: 'Match to a new client' },
  results:  { label: 'Client stopped: low results', hue: 'red', note: 'The client asked for a change after 2 months', act: 'Check tools, find the issue, coach' }
};
// n = calls, resumes, interviews, placed, paid in the last 30 days
var TEAM = [
  { id: 't1',  name: 'Rhea Malhotra',  role: 'Senior Recruiter', joined: '2026-02-02', theory: 88, ojt: 84, stage: 'client', client: 'Client A', n: [412, 38, 9, 2, 2], money: 14000 },
  { id: 't2',  name: 'Daniel Okoro',   role: 'Recruiter', joined: '2026-03-09', theory: 81, ojt: 79, stage: 'client', client: 'Client B', n: [365, 31, 6, 1, 1], money: 7000 },
  { id: 't3',  name: 'Priyanka Sen',   role: 'Recruiter', joined: '2026-04-06', theory: 90, ojt: 86, stage: 'client', client: 'Client A', n: [388, 34, 7, 1, 1], money: 7000 },
  { id: 't4',  name: 'Luis Herrera',   role: 'Recruiter', joined: '2026-05-04', theory: 77, ojt: 80, stage: 'client', client: 'Client C', n: [440, 27, 4, 1, 0], money: 0 },
  { id: 't5',  name: 'Amara Nwosu',    role: 'Sourcer',   joined: '2026-06-01', theory: 84, ojt: 82, stage: 'client', client: 'Client B', n: [350, 29, 5, 1, 1], money: 6500 },
  { id: 't6',  name: 'Karan Bhatt',    role: 'Recruiter', joined: '2026-05-25', theory: 72, ojt: 61, stage: 'bench', client: 'Client A', n: [140, 6, 1, 0, 0], money: 0, reason: 'results', since: '2026-09-07', next: 'Two weeks of call coaching. Review on Sep 21.' },
  { id: 't7',  name: 'Mei Ling Goh',   role: 'Recruiter', joined: '2026-04-20', theory: 89, ojt: 85, stage: 'bench', client: 'Client C', n: [310, 26, 5, 1, 1], money: 6800, reason: 'openings', since: '2026-08-31', next: 'Ready now. Offer to Client A.' },
  { id: 't8',  name: 'Thomas Reed',    role: 'Sourcer',   joined: '2026-05-18', theory: 80, ojt: 78, stage: 'bench', client: 'Client C', n: [305, 25, 4, 0, 0], money: 0, reason: 'openings', since: '2026-09-04', next: 'Ready now. Offer to Client B.' },
  { id: 't9',  name: 'Farah Siddiqui', role: 'Senior Recruiter', joined: '2026-01-12', theory: 92, ojt: 90, stage: 'bench', client: 'Client D', n: [330, 30, 6, 1, 1], money: 7200, reason: 'ended', since: '2026-09-02', next: 'Lead the next new client.' },
  { id: 't10', name: 'Naveen Rao',     role: 'Trainee Recruiter', joined: '2026-08-17', theory: 83, ojt: 74, stage: 'ojt', n: [96, 5, 1, 0, 0], money: 0 },
  { id: 't11', name: 'Chloe Martin',   role: 'Trainee Recruiter', joined: '2026-08-17', theory: 79, ojt: 68, stage: 'ojt', n: [82, 4, 0, 0, 0], money: 0 },
  { id: 't12', name: 'Ibrahim Yusuf',  role: 'Trainee Recruiter', joined: '2026-09-01', theory: 82, stage: 'theory' },
  { id: 't13', name: 'Ana Pereira',    role: 'Trainee Recruiter', joined: '2026-09-01', theory: 87, stage: 'theory' },
  { id: 't14', name: 'Vikram Joshi',   role: 'Trainee Recruiter', joined: '2026-09-07', theory: 75, stage: 'theory' }
];
// Support check. tools: 2 = every day, 1 = sometimes, 0 = not used, in TOOLS order.
var TOOLS = ['Calling tool', 'Job portal search', 'Candidate tracker', 'LMS lessons'];
var TOOL_USE = { t4: [2, 2, 2, 1], t8: [2, 2, 2, 2], t6: [1, 1, 0, 1], t10: [2, 2, 1, 2], t11: [2, 1, 1, 2] };
var SUPPORT = {
  t6: { why: 'The client stopped after 2 months',
        issues: ['Makes few calls each day', 'Sends resumes that do not match the job', 'Keeps notes on paper, so follow-ups are missed'],
        plan: [['Sep 14', 'Show the candidate tracker, side by side'], ['Sep 16', 'Listen to 5 calls together'], ['Sep 21', 'Review results and decide the next client']] },
  t11: { why: 'OJT score is behind the batch',
        issues: ['Unsure which words to search on the job portal', 'Calls are long, so fewer are made'],
        plan: [['Sep 14', 'Practise job portal searches with a coach'], ['Sep 18', 'Use a short call script'], ['Sep 25', 'Check the OJT score again']] }
};
function batchName(x) { return MONTHS_LONG[+x.joined.slice(5, 7) - 1] + ' batch'; }
// Others who joined in the same month and have work results. The person is left out of the average.
function batchMates(x) { return TEAM.filter(function (y) { return y !== x && y.n && y.joined.slice(0, 7) === x.joined.slice(0, 7); }); }
function supportPanel() {
  var ids = Object.keys(SUPPORT), x = TEAM.filter(function (y) { return y.id === state.tbSupport && SUPPORT[y.id]; })[0];
  function close() { var id = state.tbSupport; state.tbSupport = null; render(); var b = document.getElementById('sp-' + id); if (b) b.focus(); }
  var body = null;
  if (x) {
    var S = SUPPORT[x.id], mates = batchMates(x), use = TOOL_USE[x.id];
    var avg = function (f) { return mates.reduce(function (a, y) { return a + f(y); }, 0) / mates.length; };
    var pairs = [['Calls', function (y) { return y.n[0]; }], ['Resumes sent', function (y) { return y.n[1]; }], ['Interviews', function (y) { return y.n[2]; }], ['OJT score', function (y) { return y.ojt; }, '%']];
    var mine = Math.round(x.n[0] / x.n[1]), theirs = Math.round(avg(function (y) { return y.n[0]; }) / avg(function (y) { return y.n[1]; }));
    var first = x.name.split(' ')[0];
    body = h('div', { class: 'sp-in', id: 'sp-in', role: 'region', 'aria-label': 'Support check for ' + x.name }, [
      h('div', { class: 'dd-top' }, [h('span', { class: 'avatar', 'aria-hidden': 'true', text: x.name.split(' ').map(function (w) { return w[0]; }).join('') }),
        h('div', {}, [h('b', { class: 'dn', text: x.name }), h('small', { text: S.why })]),
        h('button', { type: 'button', id: 'sp-close', class: 'dd-x', 'aria-label': 'Close support check', text: '✕', onclick: close })]),
      h('div', { class: 'sp-cols' }, [
        h('section', {}, [h('h4', { text: '1. Tools they use' }), h('ul', { class: 'sp-tools' }, TOOLS.map(function (t, i) {
          var daily = mates.filter(function (y) { return TOOL_USE[y.id] && TOOL_USE[y.id][i] === 2; }).length;
          return h('li', { class: 'u' + use[i] }, [h('span', {}, [h('b', { text: t }), h('small', { text: daily + ' of ' + mates.length + ' in the batch use it daily' })]),
            h('em', { text: ['✕ Not used', '! Sometimes', '✓ Every day'][use[i]] })]);
        }))]),
        h('section', {}, [h('h4', { text: '2. What is going wrong' }), h('ul', { class: 'sp-issues' }, S.issues.map(function (t) { return h('li', { text: t }); }))]),
        h('section', {}, [h('h4', { text: '3. Compared with the ' + batchName(x) }),
          h('p', { class: 'sp-key' }, [h('span', { text: first }), h('span', { class: 'b', text: mates.length === 1 ? mates[0].name : 'Average of ' + mates.length + ' others' })]),
          h('div', { class: 'sp-cmp' }, pairs.map(function (P) {
            var a = P[1](x), b = Math.round(avg(P[1])), m = Math.max(a, b, 1), u = P[2] || '';
            return h('div', { role: 'img', 'aria-label': P[0] + ': ' + first + ' ' + a + u + ', batch ' + b + u }, [h('span', { text: P[0] }), h('div', {}, [
              h('i', { style: 'width:' + Math.max(2, Math.round(a / m * 100)) + '%' }), h('i', { class: 'b', style: 'width:' + Math.max(2, Math.round(b / m * 100)) + '%' })]),
              h('b', {}, [a + u, h('small', { text: b + u })])]);
          })),
          mine > theirs ? h('p', { class: 'sp-note', text: first + ' makes ' + mine + ' calls for each resume sent. The batch makes ' + theirs + '.' }) : null])
      ]),
      h('h4', { text: '4. Support plan' }),
      h('ol', { class: 'sp-plan' }, S.plan.map(function (q) { return h('li', {}, [h('b', { text: q[0] }), h('span', { text: q[1] })]); }))
    ]);
  }
  return h('section', { class: 'card sp hue-amber', 'aria-label': 'Needs support' }, [
    h('div', { class: 'sp-head' }, [h('h3', { text: 'Needs support' }), h('span', { text: 'Click a name to see tools, issues and batch comparison' })]),
    h('div', { class: 'sp-names' }, ids.map(function (id) {
      var y = TEAM.filter(function (t) { return t.id === id; })[0], on = x === y;
      return h('button', { type: 'button', id: 'sp-' + id, class: on ? 'on' : '', 'aria-expanded': String(on), onclick: function () { state.tbSupport = on ? null : id; render(); } }, [
        h('b', { text: y.name }), h('small', { text: SUPPORT[id].why })]);
    })), body]);
}
var STAGES = [
  { id: 'theory', label: 'Theory training', sub: 'First ' + THEORY_DAYS + ' days', hue: 'violet' },
  { id: 'ojt',    label: 'On-the-job training', sub: 'Next ' + OJT_DAYS + ' days', hue: 'amber' },
  { id: 'client', label: 'Working for a client', sub: 'Bringing in revenue', hue: 'green' },
  { id: 'bench',  label: 'On the bench', sub: 'Waiting for client work', hue: 'orange' }
];
var WORK = ['Calls', 'Resumes sent', 'Interviews', 'Placed', 'Paid'];
function dollars(n) { return '$' + String(n).replace(/\B(?=(\d{3})+$)/g, ','); }
function daysSince(iso) { return Math.max(1, Math.round((d(TODAY) - d(iso)) / 864e5) + 1); }
function teamStatus(x) {
  if (x.stage === 'theory') return ['violet', 'Theory, day ' + daysSince(x.joined)];
  if (x.stage === 'ojt')    return ['amber', 'OJT, day ' + (daysSince(x.joined) - THEORY_DAYS)];
  if (x.stage === 'client') return ['green', x.client];
  return [REASONS[x.reason].hue, 'Bench'];
}
function teamCard(x) {
  var open = !!state.exPeople[x.id], st = teamStatus(x), why = x.reason && REASONS[x.reason], duties = !!state.tbDuties[x.id];
  function step(label, score, on, now) {
    return h('li', { class: on ? 'done' : now ? 'now' : '' }, [h('i', { 'aria-hidden': 'true', text: on ? '✓' : '' }), h('b', { text: label }), h('small', { text: score })]);
  }
  var past = x.stage === 'client' || x.stage === 'bench';
  return h('li', { class: open ? 'open' : '' }, [
    h('button', { type: 'button', id: 'who-' + x.id, 'aria-expanded': String(open), onclick: function () { state.exPeople[x.id] = !open; render(); } }, [
      h('span', { class: 'avatar', 'aria-hidden': 'true', text: x.name.split(' ').map(function (w) { return w[0]; }).slice(0, 2).join('') }),
      h('span', { class: 'nm' }, [h('b', { text: x.name }), h('small', { text: why ? why.label : x.role })]),
      h('span', { class: 'pill hue-' + st[0], text: st[1] })
    ]),
    open ? h('div', { class: 'tb-in' }, [
      why ? h('div', { class: 'tb-why hue-' + why.hue }, [
        h('b', { text: why.label }), h('span', { text: why.note + '. On the bench for ' + plural(daysSince(x.since), 'day') + '.' }),
        h('p', {}, [h('strong', { text: 'Next: ' }), x.next])
      ]) : null,
      h('ol', { class: 'tb-steps', 'aria-label': 'Journey' }, [
        step('Theory', x.theory + '%' + (x.stage === 'theory' ? ' so far' : ''), x.stage !== 'theory', x.stage === 'theory'),
        step('OJT', x.ojt ? x.ojt + '%' + (x.stage === 'ojt' ? ' so far' : '') : 'Not started', past, x.stage === 'ojt'),
        step(x.client || 'Client', x.stage === 'client' ? 'Working now' : x.stage === 'bench' ? 'Last client' : 'Not started', x.stage === 'client', false)
      ]),
      x.n ? h('div', { class: 'tb-work' }, [h('h4', {}, ['Last 30 days', h('small', { text: 'Result / target' })])].concat(WORK.map(function (w, i) {
        var t = [TARGET.calls, TARGET.resumes, TARGET.interviews][i];
        if (x.stage === 'ojt') t = null;                      // no targets while still learning
        return h('div', { class: 'ln' + (t ? (x.n[i] >= t ? ' hit' : ' low') : '') }, [
          h('span', { text: w }),
          h('span', { class: 'bed', 'aria-hidden': 'true' }, [t ? h('i', { style: 'width:' + Math.min(100, Math.round(x.n[i] / t * 100)) + '%' }) : null]),
          h('b', { text: x.n[i] + (t ? ' / ' + t : '') })
        ]);
      })).concat([x.n[3] > x.n[4] ? h('p', { class: 'wait', text: plural(x.n[3] - x.n[4], 'payment') + ' still to come from ' + x.client }) : null,
        x.money ? h('p', { class: 'cash', text: dollars(x.money) + ' paid by ' + x.client }) : null])) : null,
      SUPPORT[x.id] ? h('button', { type: 'button', id: 'sup-' + x.id, class: 'chip-btn', text: 'See support check', onclick: function () {
        state.tbSupport = x.id; render(); document.getElementById('sp-in').scrollIntoView({ block: 'nearest' }); document.getElementById('sp-close').focus({ preventScroll: true }); } }) : null,
      h('button', { type: 'button', id: 'duty-' + x.id, class: 'chip-btn', 'aria-expanded': String(duties), text: duties ? 'Hide responsibilities' : 'Role and responsibilities',
        onclick: function () { state.tbDuties[x.id] = !duties; render(); } }),
      duties ? h('div', { class: 'tb-duty' }, [h('b', { text: x.role }), h('ul', {}, DUTIES[x.role].map(function (t) { return h('li', { text: t }); }))]) : null
    ]) : null
  ]);
}
function renderTeam(view) {
  function pick(stage, reason) { state.tbStage = stage; state.tbReason = reason || ''; state.exPeople = {}; state.all.tb = false; render(); }
  view.appendChild(h('div', { class: 'tb-head' }, [h('h2', { text: 'Who is learning, working and waiting' }), h('span', { class: 'tag', text: 'Sample data' })]));
  view.appendChild(h('div', { class: 'tb-stages', role: 'group', 'aria-label': 'Show people by stage' }, STAGES.map(function (s) {
    var on = state.tbStage === s.id;
    return h('button', { type: 'button', id: 'tb-' + s.id, class: 'tb-stage hue-' + s.hue + (on ? ' on' : ''), 'aria-pressed': String(on), onclick: function () { pick(on ? '' : s.id); } }, [
      h('b', { text: String(TEAM.filter(function (x) { return x.stage === s.id; }).length) }), h('span', { text: s.label }), h('small', { text: s.sub })]);
  })));

  var sum = WORK.map(function (w, i) { return TEAM.reduce(function (a, x) { return a + (x.n ? x.n[i] : 0); }, 0); });
  var money = TEAM.reduce(function (a, x) { return a + (x.money || 0); }, 0);
  var bench = TEAM.filter(function (x) { return x.stage === 'bench'; });
  view.appendChild(h('div', { class: 'tb-two' }, [
    h('section', { class: 'card tb-box' }, [
      h('div', { class: 'tb-t' }, [h('h3', { text: 'From call to payment' }), h('span', { text: 'Last 30 days' })]),
      h('ol', { class: 'tb-flow' }, WORK.map(function (w, i) {
        return h('li', { class: 'hue-' + ['sky', 'blue', 'violet', 'teal', 'green'][i] }, [h('b', { text: String(sum[i]).replace(/\B(?=(\d{3})+$)/g, ',') }), h('span', { text: w })]);
      })),
      h('p', { class: 'tb-money' }, [h('b', { text: dollars(money) }), ' paid by clients', sum[3] > sum[4] ? h('span', { text: plural(sum[3] - sum[4], 'payment') + ' still to come' }) : null])
    ]),
    h('section', { class: 'card tb-box' }, [
      h('div', { class: 'tb-t' }, [h('h3', { text: 'Why people are on the bench' })]),
      h('ul', { class: 'tb-reasons' }, Object.keys(REASONS).map(function (k) {
        var R = REASONS[k], n = bench.filter(function (x) { return x.reason === k; }).length, on = state.tbReason === k;
        return h('li', {}, [h('button', { type: 'button', id: 'tb-r-' + k, class: 'hue-' + R.hue + (on ? ' on' : ''), 'aria-pressed': String(on), onclick: function () { pick(on ? '' : 'bench', on ? '' : k); } }, [
          h('i', { text: String(n) }), h('span', {}, [h('b', { text: R.label }), h('small', { text: R.act })])])]);
      }))
    ])
  ]));

  view.appendChild(supportPanel());

  var q = state.tbQuery.trim().toLowerCase(), order = ['bench', 'client', 'ojt', 'theory'];
  var list = TEAM.filter(function (x) {
    return (!state.tbStage || x.stage === state.tbStage) && (!state.tbReason || x.reason === state.tbReason) &&
      (!q || [x.name, x.role, x.client].join(' ').toLowerCase().indexOf(q) !== -1);
  }).sort(function (a, b) { return order.indexOf(a.stage) - order.indexOf(b.stage) || a.name.localeCompare(b.name); });
  var stage = STAGES.filter(function (s) { return s.id === state.tbStage; })[0];
  var n = peopleCols(), limit = n === 1 ? 6 : n * 3, rows = shortList('tb', list, limit), cols = [], at = 0;
  for (var c = 0; c < n; c++) { var size = Math.ceil((rows.length - at) / (n - c)); if (size > 0) cols.push(rows.slice(at, at + size)); at += size; }
  view.appendChild(h('section', { class: 'card ex tb hue-' + (stage ? stage.hue : 'blue'), 'aria-label': 'People' }, [
    h('div', { class: 'ex-top' }, [h('h3', { text: state.tbReason ? REASONS[state.tbReason].label : stage ? stage.label : 'Everyone' }),
      state.tbStage ? h('button', { type: 'button', id: 'tb-all', class: 'chip-btn', text: 'Show everyone', onclick: function () { pick(''); } }) : null,
      searchBox('tb-search', 'tbQuery', 'Search a person, role or client', function () { state.all.tb = false; })]),
    list.length ? h('div', { class: 'cal-card ex-people' }, [
      h('div', { class: 'ex-cols', style: 'grid-template-columns:repeat(' + n + ',minmax(0,1fr))' }, cols.map(function (col) { return h('ul', { class: 'who' }, col.map(teamCard)); })),
      moreButton('tb', list.length, limit, 'people')
    ]) : h('div', { class: 'empty', text: 'Nobody matches that search.' })
  ]));
}

function syncHash() {
  if (muteHash) return;
  var parts = ['#', state.page];
  if (state.page === 'cohorts' && state.cohort) parts.push(state.cohortKind, state.cohort);
  else if (state.page === 'cohorts') parts.push(state.layout);
  if (state.page === 'sessions' && state.sessionId) parts.push(state.sessionId);
  else if (state.page === 'sessions') parts.push(state.sessionLayout);
  if (state.page === 'manager' && state.plan) parts.push(encodeURIComponent(state.plan));
  var next = parts.join('/').replace('#/', '#');
  if (location.hash !== next) {
    muteHash = true;
    location.hash = next;
    setTimeout(function () { muteHash = false; }, 0);
  }
}
function readHash() {
  var raw = (location.hash || '').replace(/^#\/?/, '');
  if (!raw) {                      // the plain address is the Cohorts page
    state.page = 'cohorts'; state.cohort = null; state.sessionId = null;
    return true;
  }
  var p = raw.split('/').filter(Boolean);
  var page = p[0];
  if (['cohorts', 'analytics', 'sessions', 'manager', 'fast-track', 'team'].indexOf(page) === -1) return false;
  state.page = page;
  state.cohort = null; state.sessionId = null;
  state.plan = page === 'manager' && p[1] ? decodeURIComponent(p[1]) : null; state.planStep = null; state.planNote = '';
  if (page === 'cohorts' && !p[2]) state.layout = p[1] === 'list' || p[1] === 'calendar' ? p[1] : 'batches';
  if (page === 'cohorts' && p[2]) {
    state.cohortKind = p[1] === 'offcycle' ? 'offcycle' : 'main';
    state.cohort = p[2];
    state.month = ym(p[2]);
  }
  if (page === 'sessions' && (!p[1] || p[1] === 'calendar' || p[1] === 'list')) state.sessionLayout = p[1] || 'calendar';
  else if (page === 'sessions') state.sessionId = p[1];
  return true;
}

/* ============================================================ render / init */

function render() {
  // render() rebuilds #view wholesale, which destroys the element the user is
  // typing into. Remember where the caret was and put it back afterwards,
  // otherwise every keystroke in a search box drops focus to <body>.
  var active = document.activeElement;
  var focusId = active && active.id && active.id !== 'global-search' ? active.id : null;
  var caret = null;
  if (focusId) { try { caret = active.selectionStart; } catch (e) { caret = null; } }

  renderNav();
  var view = document.getElementById('view');
  clear(view);

  var titles = { cohorts: 'Cohorts', analytics: 'Analytics', sessions: 'Mandatory Sessions', manager: 'First 90 Days', 'fast-track': 'Fast-Track Programme', team: 'Team and Bench' };
  var crumbs = {
    cohorts: 'Who is joining, and what needs attention',
    analytics: 'Trends across the whole hiring population',
    sessions: 'Scheduled sessions, audiences and attendance',
    manager: 'Goals and check-ins for hiring managers',
    'fast-track': 'A separate fast-track programme',
    team: 'For recruitment companies: training, client work and bench'
  };

  if (state.query.trim()) {
    document.getElementById('page-title').textContent = 'Search';
    document.getElementById('page-crumb').textContent = 'Across every employee in the tracker';
    renderSearch(view);
    return;
  }
  document.getElementById('page-title').textContent =
    state.page === 'cohorts' && state.cohort ? 'Cohort detail' : titles[state.page];
  document.getElementById('page-crumb').textContent =
    state.page === 'cohorts' && state.cohort ? fmtLong(state.cohort) : crumbs[state.page];

  if (state.page === 'cohorts')        state.cohort ? renderCohortDetail(view) : renderCohortsPage(view);
  else if (state.page === 'analytics') renderAnalytics(view);
  else if (state.page === 'sessions')  renderSessions(view);
  else if (state.page === 'manager') renderFirst90(view);
  else if (state.page === 'fast-track') renderFastTrack(view);
  else if (state.page === 'team') renderTeam(view);

  restoreFocus(focusId, caret);
}

function restoreFocus(focusId, caret) {
  if (!focusId) return;
  var n = document.getElementById(focusId);
  if (!n) return;
  n.focus();
  if (caret !== null && n.setSelectionRange) {
    try { n.setSelectionRange(caret, caret); } catch (e) { /* not a text input */ }
  }
}

// The five brand colours can be overridden from demo_config.json, which flows
// through the build into the payload. Only these five are overridable; every
// derived step — hover tints, ink levels, the cyan ramp — stays in the
// stylesheet so a bad override cannot quietly break contrast everywhere.
var THEME_VARS = {
  primary: '--brand-primary', accent: '--brand-accent', deep: '--brand-deep',
  background: '--brand-bg', soft: '--brand-soft'
};
function applyTheme(theme) {
  if (!theme) return;
  var root = document.documentElement;
  Object.keys(THEME_VARS).forEach(function (k) {
    var v = theme[k];
    if (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) {
      root.style.setProperty(THEME_VARS[k], v);
    }
  });
}

/* Nav drawer: closed by default, opens on demand (toggle, or Escape/scrim to
   close) rather than sitting permanently on screen. */
function setDrawer(open) {
  var sidebar = document.getElementById('sidebar');
  var scrim = document.getElementById('scrim');
  var toggle = document.getElementById('nav-toggle');
  sidebar.classList.toggle('open', open);
  scrim.classList.toggle('show', open);
  toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) {
    var first = sidebar.querySelector('.nav-item');
    if (first) first.focus();
  } else {
    toggle.focus();
  }
}
function initDrawer() {
  var toggle = document.getElementById('nav-toggle');
  var scrim = document.getElementById('scrim');
  toggle.addEventListener('click', function () {
    setDrawer(toggle.getAttribute('aria-expanded') !== 'true');
  });
  scrim.addEventListener('click', function () { setDrawer(false); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') setDrawer(false);
  });
}
// The button names the theme it switches to. The choice is kept in this browser.
function initThemeButton() {
  var root = document.documentElement, b = document.getElementById('theme-btn');
  function name() {
    var to = root.getAttribute('data-theme') === 'dark' ? 'Light' : 'Dark';
    b.lastElementChild.textContent = to;
    b.setAttribute('aria-label', 'Switch to ' + to.toLowerCase() + ' theme');
  }
  b.addEventListener('click', function () {
    var to = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', to);
    try { localStorage.setItem('onboarding-theme', to); } catch (e) { /* private mode: lasts until reload */ }
    name();
  });
  name();
}
function init() {
  var fit = peopleCols(), narrow = window.innerWidth > 640;
  window.addEventListener('resize', function () {
    var mid = window.innerWidth > 640;
    if (mid !== narrow) { narrow = mid; if (state.page === 'cohorts' && !state.query) render(); }
    if (peopleCols() !== fit) { fit = peopleCols(); if ((state.page === 'analytics' || state.page === 'team') && !state.query) render(); }
  });
  applyTheme(DATA.theme);
  initThemeButton();
  initDrawer();
  if (!HIRES.length) {
    document.getElementById('view').appendChild(h('div', { class: 'card' }, [h('div', { class: 'empty' }, [
      h('div', { class: 'big', text: 'No data loaded' }),
      'operations_data.js is missing or empty. Run: python3 build_nho_data.py'
    ])]));
    return;
  }
  state.month = currentMonthKey();
  readHash();
  window.addEventListener('hashchange', function () {
    if (muteHash) return;
    if (readHash()) render();
  });
  document.getElementById('foot-ref').textContent = fmtDay(TODAY) + ', ' + TODAY.slice(0, 4);
  document.getElementById('foot-src').textContent = HIRES.length + ' employees · ' + (DATA.sessions || []).length + ' sessions';
  document.getElementById('ref-chip').textContent = 'Reference date · ' + fmtLong(TODAY);

  var gs = document.getElementById('global-search');
  var t;
  gs.addEventListener('input', function (e) {
    clearTimeout(t);
    var v = e.target.value;
    t = setTimeout(function () { state.query = v; render(); }, 140);
  });
  gs.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { e.target.value = ''; state.query = ''; render(); }
  });
  render();
}
document.addEventListener('DOMContentLoaded', init);

// Test hook: the pure rules are exported when this file is required from Node
// (see test_dashboard_logic.js). Browsers have no `module`, so this is inert there.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { addDays, ym, fmtDay, fmtMonthShort, cohortStatus, searchMatch,
                     tally, byCountDesc, readiness, groupReadiness, opDate,
                     trackedFor, hireFlags, attentionFor, ATTENTION_RULES, STEPS,
                     monthGrid, addMonths, fmtTime, thisAndNext, stopState, planStatus, STOPS };
}
})();

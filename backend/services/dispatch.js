// 纯决策：不访问数据库，不调用模型。
// 硬条件淘汰之后，用同一组权重给距离、评分、当前在途数打分。

const DISPATCH_CONFIG = {
  weights: { distance: 0.5, rating: 0.3, load: 0.2 },
  maxActiveOrders: 3,
  maxDistanceKm: 50,
  distanceScaleKm: 30,
  serviceMinutes: {
    daily: 180,
    deep: 360,
    appliance: 120,
    moving: 240,
    nanny: 480,
    elderly: 240,
  },
  travelKmPerHour: 30,
};

const SERVICE_TYPES = ['daily', 'deep', 'appliance', 'moving', 'nanny', 'elderly'];

const SKILL_ALIASES = {
  daily: ['日常', '保洁'],
  deep: ['深度', '开荒'],
  appliance: ['家电'],
  moving: ['搬家'],
  nanny: ['月嫂'],
  elderly: ['养老', '陪护', '老人'],
};

const NOTE_RULES = [
  [/老人|养老|陪护/, 'elderly'],
  [/月嫂|产妇|新生儿/, 'nanny'],
  [/家电|油烟|空调|洗衣机/, 'appliance'],
  [/搬家|收纳/, 'moving'],
  [/深度|开荒/, 'deep'],
];

function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function finiteNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function unique(list) {
  return [...new Set(list.filter(Boolean))];
}

function slotKey(order) {
  const date = (order && (order.date || order.date_str)) || '';
  const time = (order && (order.time || order.time_slot)) || '';
  return `${date}|${time}`;
}

function parseClock(text) {
  const match = String(text || '').match(/(\d{1,2})\s*:\s*(\d{2})/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

function serviceMinutes(order) {
  const type = (order && (order.type || order.type_key)) || 'daily';
  const required = order && order.required ? order.required : requiredSkills(order || {});
  const primary = required.find((tag) => tag !== 'elderly') || required[0] || type;
  return DISPATCH_CONFIG.serviceMinutes[primary] || DISPATCH_CONFIG.serviceMinutes.daily;
}

function orderWindow(order) {
  const date = String((order && (order.date || order.date_str)) || '');
  const start = parseClock(order && (order.time || order.time_slot));
  if (start == null) return null;
  return { date, start, end: start + serviceMinutes(order) };
}

function windowsOverlap(left, right) {
  if (!left || !right || left.date !== right.date) return false;
  return left.start < right.end && right.start < left.end;
}

function nextDate(date) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!match) return null;
  const day = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}

function pointOf(order, latKey, lngKey) {
  const lat = finiteNumber(order && order[latKey]);
  const lng = finiteNumber(order && order[lngKey]);
  if (lat == null || lng == null) return null;
  return { lat, lng };
}

function travelMinutesBetween(from, to) {
  const start = pointOf(from, 'lat', 'lng');
  const end = pointOf(to, 'lat', 'lng');
  let km = null;
  if (start && end) {
    km = haversine(start.lat, start.lng, end.lat, end.lng);
  } else {
    const station = pointOf(from, 'stationLat', 'stationLng') || pointOf(to, 'stationLat', 'stationLng');
    const job = end || start;
    if (station && job) km = haversine(station.lat, station.lng, job.lat, job.lng);
  }
  if (km == null) return 0;
  return (km / DISPATCH_CONFIG.travelKmPerHour) * 60;
}

function intervalsOf(order, extraMinutes) {
  const window = orderWindow(order);
  if (!window) return [];
  const parts = [];
  let date = window.date;
  let start = window.start;
  let end = window.end + Math.max(0, extraMinutes || 0);
  while (end > 1440) {
    parts.push({ date, start, end: 1440 });
    const following = nextDate(date);
    if (!following) {
      parts[parts.length - 1].end = end;
      return parts;
    }
    date = following;
    start = 0;
    end -= 1440;
  }
  parts.push({ date, start, end });
  return parts;
}

function intervalHits(leftParts, rightParts) {
  return leftParts.some((left) => rightParts.some((right) => windowsOverlap(left, right)));
}

function bookingsOverlap(left, right) {
  if (!orderWindow(left) || !orderWindow(right)) return slotKey(left) === slotKey(right);
  const leftTravel = intervalsOf(left, travelMinutesBetween(left, right));
  const rightTravel = intervalsOf(right, travelMinutesBetween(right, left));
  const leftRaw = intervalsOf(left, 0);
  const rightRaw = intervalsOf(right, 0);
  return intervalHits(leftTravel, rightRaw) || intervalHits(rightTravel, leftRaw);
}

function scheduleEndsAt(order) {
  const window = orderWindow(order);
  if (!window) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(window.date);
  if (!match) return null;
  const end = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 0, 0, 0, 0);
  end.setMinutes(window.end);
  return end;
}

function slotLoad(worker, order) {
  if (worker && Array.isArray(worker.bookings)) {
    return worker.bookings.filter((item) => bookingsOverlap(item, order)).length;
  }
  if (worker && worker.slotLoads && typeof worker.slotLoads === 'object') {
    return Number(worker.slotLoads[slotKey(order)]) || 0;
  }
  return Math.max(0, Number(worker && worker.activeOrders) || 0);
}

function extractNoteTags(note) {
  const text = String(note || '');
  if (!text.trim()) return [];
  const tags = [];
  for (const [pattern, tag] of NOTE_RULES) {
    if (pattern.test(text)) tags.push(tag);
  }
  return unique(tags);
}

function requiredSkills(order) {
  const type = order.type || order.type_key || 'daily';
  const fromNote = unique(order.noteTags || []);
  const replacements = fromNote.filter((tag) => SERVICE_TYPES.includes(tag) && tag !== type && tag !== 'elderly');
  if (replacements.length > 0) return replacements;
  return unique([type, ...fromNote]);
}

function covers(skill, required) {
  const text = String(skill || '').trim();
  if (!text) return required.length === 1 && required[0] === 'daily';
  const lower = text.toLowerCase();
  return required.every((key) => {
    const aliases = SKILL_ALIASES[key] || [key];
    return aliases.some((alias) => lower.includes(String(alias).toLowerCase()));
  });
}

function checkWorker(order, station, worker, options = {}) {
  const mode = options.mode || 'auto';
  const required = options.required || requiredSkills(order);
  const hasPoint = finiteNumber(order.lat) != null && finiteNumber(order.lng) != null;

  if (!station || String(station.status || '').toLowerCase() !== 'active') {
    return { ok: false, reason: '站点未营业' };
  }
  if (!worker || (worker.status !== 'available' && worker.status !== 'busy')) {
    return { ok: false, reason: worker && worker.status === 'rest' ? '工人休息中' : '工人不是空闲状态' };
  }
  if (slotLoad(worker, order) >= DISPATCH_CONFIG.maxActiveOrders) {
    return { ok: false, reason: '这段时间已排满' };
  }
  if (!covers(worker.skill, required)) {
    return { ok: false, reason: '技能不覆盖本单' };
  }
  if (!hasPoint) {
    if (mode === 'auto') return { ok: false, reason: '没有服务坐标' };
    return { ok: true, distanceKm: null, required };
  }

  const stationLat = finiteNumber(station.lat);
  const stationLng = finiteNumber(station.lng);
  if (stationLat == null || stationLng == null) {
    return { ok: false, reason: '站点没有坐标' };
  }
  const distanceKm = haversine(Number(order.lat), Number(order.lng), stationLat, stationLng);
  if (distanceKm > DISPATCH_CONFIG.maxDistanceKm) {
    return { ok: false, reason: '超出服务距离' };
  }
  return { ok: true, distanceKm, required };
}

function scoreCandidate(distanceKm, worker, activeOrders) {
  const { weights, distanceScaleKm, maxActiveOrders } = DISPATCH_CONFIG;
  const distanceScore = distanceKm == null
    ? 0
    : Math.max(0, 100 * (1 - distanceKm / distanceScaleKm));
  const rating = Math.max(0, Math.min(5, Number(worker.rating) || 0));
  const ratingScore = (rating / 5) * 100;
  const active = Math.max(0, Number(activeOrders) || 0);
  const loadScore = Math.max(0, 100 * (1 - active / maxActiveOrders));
  const total = weights.distance * distanceScore
    + weights.rating * ratingScore
    + weights.load * loadScore;
  return {
    score: round2(total),
    parts: {
      distance: round1(distanceScore),
      rating: round1(ratingScore),
      load: round1(loadScore),
    },
  };
}

function buildReason(candidate) {
  const distanceText = candidate.distanceKm == null
    ? '无坐标'
    : `距${candidate.distanceKm.toFixed(1)}公里`;
  return `${distanceText}，距离${candidate.parts.distance}分，评分${candidate.parts.rating}分，负荷${candidate.parts.load}分`;
}

function compareCandidates(a, b) {
  if (b.score !== a.score) return b.score - a.score;
  const aKm = a.distanceKm == null ? Infinity : a.distanceKm;
  const bKm = b.distanceKm == null ? Infinity : b.distanceKm;
  if (aKm !== bKm) return aKm - bKm;
  if ((Number(b.rating) || 0) !== (Number(a.rating) || 0)) return (Number(b.rating) || 0) - (Number(a.rating) || 0);
  return String(a.workerId).localeCompare(String(b.workerId));
}

function decideDispatch(order, stations, options = {}) {
  const mode = options.mode || 'auto';
  const required = requiredSkills(order || {});
  const hasPoint = finiteNumber(order && order.lat) != null && finiteNumber(order && order.lng) != null;
  if (mode === 'auto' && !hasPoint) {
    return {
      outcome: 'manual',
      reason: '没有服务坐标，留给站长',
      required,
      candidates: [],
    };
  }

  const candidates = [];
  const rejected = [];
  for (const station of stations || []) {
    for (const worker of station.workers || []) {
      const gate = checkWorker(order, station, worker, { mode, required });
      if (!gate.ok) {
        if (rejected.length < 20) rejected.push({ workerId: worker.id, reason: gate.reason });
        continue;
      }
      const active = slotLoad(worker, order);
      const scored = scoreCandidate(gate.distanceKm, worker, active);
      candidates.push({
        workerId: worker.id,
        workerName: worker.name,
        stationId: station.id,
        stationName: station.name,
        skill: worker.skill || '',
        rating: Number(worker.rating) || 0,
        activeOrders: active,
        distanceKm: gate.distanceKm == null ? null : round1(gate.distanceKm),
        score: scored.score,
        parts: scored.parts,
      });
    }
  }
  candidates.sort(compareCandidates);
  if (candidates.length === 0) {
    return {
      outcome: 'manual',
      reason: hasPoint ? '服务距离内没有符合条件的空闲工人' : '没有符合条件的空闲工人',
      required,
      candidates: [],
      rejected,
    };
  }

  const top = candidates[0];
  const withReasons = candidates.map((item) => ({ ...item, reason: buildReason(item) }));
  return {
    outcome: 'assigned',
    workerId: top.workerId,
    workerName: top.workerName,
    stationId: top.stationId,
    stationName: top.stationName,
    score: top.score,
    parts: top.parts,
    distanceKm: top.distanceKm,
    reason: buildReason(withReasons[0]),
    required,
    candidates: withReasons,
    rejected,
  };
}

module.exports = {
  DISPATCH_CONFIG,
  haversine,
  extractNoteTags,
  requiredSkills,
  covers,
  checkWorker,
  decideDispatch,
  slotKey,
  slotLoad,
  orderWindow,
  windowsOverlap,
  bookingsOverlap,
  serviceMinutes,
  scheduleEndsAt,
  travelMinutesBetween,
};

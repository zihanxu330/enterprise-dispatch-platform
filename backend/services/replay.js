const { decideDispatch, checkWorker, slotKey, DISPATCH_CONFIG, bookingsOverlap } = require('./dispatch');

function hasPoint(order) {
  return Number.isFinite(Number(order.lat)) && Number.isFinite(Number(order.lng));
}

function withBookings(stations, bookMap) {
  return (stations || []).map((station) => ({
    ...station,
    workers: (station.workers || []).map((worker) => ({
      ...worker,
      activeOrders: 0,
      slotLoads: null,
      bookings: bookMap.get(worker.id) || [],
    })),
  }));
}

function pushBooking(bookMap, workerId, order) {
  const list = bookMap.get(workerId) || [];
  list.push({
    date: order.date || order.date_str || '',
    time: order.time || order.time_slot || '',
    type: order.type || order.type_key || 'daily',
    noteTags: order.noteTags || [],
  });
  bookMap.set(workerId, list);
}

function overlapsExisting(list, order) {
  return (list || []).some((item) => bookingsOverlap(item, order));
}

function decideNearest(order, stations) {
  const mode = hasPoint(order) ? 'auto' : 'advise';
  const found = [];
  for (const station of stations || []) {
    for (const worker of station.workers || []) {
      const gate = checkWorker(order, station, { ...worker, activeOrders: 0, slotLoads: null }, { mode });
      if (!gate.ok) continue;
      found.push({
        workerId: worker.id,
        rating: Number(worker.rating) || 0,
        distanceKm: gate.distanceKm == null ? null : gate.distanceKm,
      });
    }
  }
  found.sort((a, b) => {
    const aKm = a.distanceKm == null ? Infinity : a.distanceKm;
    const bKm = b.distanceKm == null ? Infinity : b.distanceKm;
    if (aKm !== bKm) return aKm - bKm;
    if (b.rating !== a.rating) return b.rating - a.rating;
    return String(a.workerId).localeCompare(String(b.workerId));
  });
  return found[0] || null;
}

function emptyStats() {
  return { assigned: 0, manual: 0, conflicts: 0, distanceSum: 0, distanceCount: 0, ratingSum: 0 };
}

function finish(stats) {
  return {
    assigned: stats.assigned,
    manual: stats.manual,
    conflicts: stats.conflicts,
    avgDistanceKm: stats.distanceCount
      ? Math.round((stats.distanceSum / stats.distanceCount) * 10) / 10
      : null,
    avgRating: stats.assigned
      ? Math.round((stats.ratingSum / stats.assigned) * 100) / 100
      : null,
  };
}

function remember(stats, pick, distanceKm) {
  stats.assigned += 1;
  stats.ratingSum += Number(pick.rating) || 0;
  if (distanceKm != null && Number.isFinite(distanceKm)) {
    stats.distanceSum += distanceKm;
    stats.distanceCount += 1;
  }
}

function replay(orders, stations) {
  const sorted = [...(orders || [])].sort((a, b) => {
    const aKey = `${slotKey(a)}|${a.id || ''}`;
    const bKey = `${slotKey(b)}|${b.id || ''}`;
    return aKey.localeCompare(bKey);
  });
  const baselineLoads = new Map();
  const weightedLoads = new Map();
  const baseline = emptyStats();
  const weighted = emptyStats();
  const picks = { baseline: [], weighted: [] };

  for (const order of sorted) {
    const nearest = decideNearest(order, stations);
    if (!nearest) {
      baseline.manual += 1;
      picks.baseline.push({ orderId: order.id, workerId: null });
    } else {
      if (overlapsExisting(baselineLoads.get(nearest.workerId), order)) baseline.conflicts += 1;
      pushBooking(baselineLoads, nearest.workerId, order);
      remember(baseline, nearest, nearest.distanceKm);
      picks.baseline.push({ orderId: order.id, workerId: nearest.workerId });
    }

    const decision = decideDispatch(order, withBookings(stations, weightedLoads), {
      mode: hasPoint(order) ? 'auto' : 'advise',
    });
    if (decision.outcome !== 'assigned') {
      weighted.manual += 1;
      picks.weighted.push({ orderId: order.id, workerId: null });
    } else {
      if ((weightedLoads.get(decision.workerId) || []).filter((item) => bookingsOverlap(item, order)).length
        >= DISPATCH_CONFIG.maxActiveOrders) {
        weighted.conflicts += 1;
      }
      pushBooking(weightedLoads, decision.workerId, order);
      const top = (decision.candidates || [])[0] || {};
      remember(weighted, { rating: top.rating }, decision.distanceKm);
      picks.weighted.push({ orderId: order.id, workerId: decision.workerId });
    }
  }

  return {
    orders: sorted.length,
    baseline: finish(baseline),
    weighted: finish(weighted),
    picks,
  };
}

function compareOverrides(orders, stations) {
  const human = (orders || []).filter((order) => order.workerId && Number(order.auto) !== 1);
  let matchedTop = 0;
  for (const order of human) {
    const decision = decideDispatch(order, stations, { mode: hasPoint(order) ? 'auto' : 'advise' });
    if (decision.workerId === order.workerId) matchedTop += 1;
  }
  return { count: human.length, matchedTop, different: human.length - matchedTop };
}

module.exports = { replay, compareOverrides };

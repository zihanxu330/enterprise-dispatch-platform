async function loadDispatchSnapshot(db) {
  const [stations] = await db.query('SELECT id, name, status, lat, lng FROM stations');
  const [workers] = await db.query(
    'SELECT id, name, status, skill, rating, station_id FROM workers'
  );
  const [loads] = await db.query(
    `SELECT worker_id, date_str, time_slot, type_key, lat, lng
     FROM orders
     WHERE status = 'enroute' AND worker_id <> ''`
  );
  const loadMap = new Map();
  for (const row of loads) {
    if (!loadMap.has(row.worker_id)) loadMap.set(row.worker_id, []);
    loadMap.get(row.worker_id).push({
      date: row.date_str || '',
      time: row.time_slot || '',
      type: row.type_key || 'daily',
      lat: row.lat == null ? null : Number(row.lat),
      lng: row.lng == null ? null : Number(row.lng),
    });
  }

  return stations.map((station) => ({
    id: station.id,
    name: station.name,
    status: station.status,
    lat: station.lat == null ? null : Number(station.lat),
    lng: station.lng == null ? null : Number(station.lng),
    workers: workers
      .filter((worker) => worker.station_id === station.id)
      .map((worker) => ({
        id: worker.id,
        name: worker.name,
        status: worker.status,
        skill: worker.skill,
        rating: Number(worker.rating) || 0,
        activeOrders: 0,
        bookings: (loadMap.get(worker.id) || []).map((item) => ({
          ...item,
          stationLat: station.lat == null ? null : Number(station.lat),
          stationLng: station.lng == null ? null : Number(station.lng),
        })),
      })),
  }));
}

module.exports = { loadDispatchSnapshot };

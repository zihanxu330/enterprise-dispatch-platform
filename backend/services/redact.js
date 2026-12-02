function publicWorker(row, options = {}) {
  if (!row) return null;
  const withPhone = options.withPhone !== false;
  const copy = {
    id: row.id,
    name: row.name,
    station_id: row.station_id,
    status: row.status,
    skill: row.skill,
    rating: row.rating,
    orders: row.orders,
  };
  if (withPhone) copy.phone = row.phone;
  return copy;
}

function publicStation(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    addr: row.addr,
    address: row.address,
    lng: row.lng,
    lat: row.lat,
    status: row.status,
    manager: row.manager,
  };
}

function publicOrder(row) {
  if (!row) return null;
  const copy = { ...row };
  delete copy.view_token;
  return copy;
}

module.exports = { publicWorker, publicStation, publicOrder };

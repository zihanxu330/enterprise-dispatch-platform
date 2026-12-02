const API_BASE = 'http://localhost:3000/api';
const AMAP_KEY = '595046e75e7a5b2d230d98626a7908b0';

let priceMap = {}, typeNames = {}, stations = [], workersAll = [], _nearestStation = null;
let map = null, geocoder = null, marker = null, amapLoaded = false;

// ── API 统一请求封装（全局通用）
async function api(path, opts = {}) {
  const res = await fetch(API_BASE + path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts
  });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e.error || 'HTTP ' + res.status);
  }
  const result = await res.json();
  // 后端统一返回 {code,data,msg}
  if (result.code !== undefined && result.code !== 200) {
    throw new Error(result.msg || '请求失败');
  }
  return result.data || result;
}

// ── Toast 轻提示
function toast(msg, dur) {
  dur = dur || 2600;
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), dur);
}

// ── 页面初始化入口
async function init() {
  try {
    // 加载服务配置（价格、类型）
    const cfg = await api('/config');
    priceMap = cfg.priceMap || {};
    typeNames = cfg.typeNames || {};
    // 默认预约明天
    document.getElementById('svc-date').valueAsDate = new Date(Date.now() + 86400000);
    // 刷新顶部统计
    await refreshBadge();
    // 加载地图
    loadAmap();
    // 加载站点 + 所有工人（适配独立 workers 接口）
    stations = await api('/stations') || [];
    workersAll = await api('/workers') || [];
    // 给每个站点绑定对应工人（页面渲染兼容旧逻辑，不用改HTML）
    stations.forEach(st => {
      st.workers = workersAll.filter(w => w.station_id === st.id);
    });
    // 模拟定位获取就近站点
    simulateLocation();
  } catch (e) {
    toast('后端连接失败，请启动服务器');
    console.error('初始化失败:', e);
  }
}

// ── 高德地图加载
function loadAmap() {
  if (amapLoaded) return;
  amapLoaded = true;
  const s = document.createElement('script');
  s.src = `https://webapi.amap.com/maps?v=2.0&key=${AMAP_KEY}&callback=initMap`;
  s.onerror = () => toast('地图加载失败，请检查网络或Key');
  document.head.appendChild(s);
}

window.initMap = function () {
  map = new AMap.Map('amap', { zoom: 13, center: [106.1706, 38.5026] });
  AMap.plugin(['AMap.Geocoder', 'AMap.Geolocation'], () => {
    geocoder = new AMap.Geocoder({ radius: 1000 });
    map.on('click', (e) => {
      pinLocation(e.lnglat);
      expandForm();
    });
  });
  document.getElementById('map-hint').style.display = 'none';
};

// 标记选点并查询最近站点
function pinLocation(lnglat) {
  if (marker) map.remove(marker);
  marker = new AMap.Marker({ position: lnglat, map: map });
  map.panTo(lnglat);
  map.setZoom(15);
  const lat = lnglat.lat || lnglat[1];
  const lng = lnglat.lng || lnglat[0];
  fetchNearest(lat, lng);
}

// 获取距离用户最近站点（改用统一api封装）
async function fetchNearest(lat, lng) {
  try {
    const data = await api(`/stations/nearest?lat=${lat}&lng=${lng}`);
    _nearestStation = data.station || data;
    document.getElementById('nearest-name').textContent = _nearestStation.name || '未知站点';
    document.getElementById('nearest-meta').textContent = `${data.distanceKm || '?'}km · 预计${data.etaMinutes || '?'}分钟到达`;
    document.getElementById('nearest-avail').textContent = `${data.availableWorkers || 0} 名人员可用`;
  } catch (e) {
    console.error('获取最近站点失败:', e);
    document.getElementById('nearest-name').textContent = '站点获取失败';
  }
}

// 模拟用户定位
function simulateLocation() {
  const lat = 38.5026 + (Math.random() - 0.5) * 0.02;
  const lng = 106.1706 + (Math.random() - 0.5) * 0.02;
  fetchNearest(lat, lng);
}

// 浏览器原生定位
function locateUser() {
  if (!map) {
    loadAmap();
    setTimeout(locateUser, 800);
    return;
  }
  const geo = new AMap.Geolocation({ enableHighAccuracy: true, timeout: 5000 });
  geo.getCurrentPosition((status, result) => {
    if (status === 'complete') pinLocation(result.position);
    else {
      toast('定位失败，使用默认位置');
      simulateLocation();
    }
  });
}

// 地址输入框地理编码
function onAddrInput(v) {
  if (!v || !geocoder) return;
  geocoder.getLocation(v, (status, result) => {
    if (status === 'complete' && result.geocodes.length > 0) {
      pinLocation(result.geocodes[0].location);
    }
  });
}

// 展开下单表单
function expandForm() {
  document.getElementById('order-fields').classList.add('open');
}

// 切换服务类型，更新价格
function onTypeChange() {
  const t = document.getElementById('svc-type').value;
  document.getElementById('price-num').textContent = priceMap[t] || 198;
  document.getElementById('price-type').textContent = typeNames[t] || '';
}

// 标签页切换
const TABS = ['order', 'dispatch', 'track', 'station'];
function switchTab(t) {
  TABS.forEach((n, i) => {
    const btns = document.querySelectorAll('.nav-btn');
    if (btns[i]) btns[i].classList.toggle('active', n === t);
    const panel = document.getElementById(`panel-${n}`);
    if (panel) panel.classList.toggle('active', n === t);
  });
  if (t === 'dispatch') renderDispatch();
  if (t === 'track') renderTrack();
  if (t === 'station') renderStations();
  refreshBadge();
}

// 顶部订单数量统计
async function refreshBadge() {
  try {
    const orders = await api('/orders');
    const pending = orders.filter(o => o.status === 'pending').length;
    const active = orders.filter(o => o.status === 'enroute').length;
    const done = orders.filter(o => o.status === 'done').length;

    const dot = document.getElementById('pending-dot');
    if (dot) dot.classList.toggle('show', pending > 0);
    const sPending = document.getElementById('s-pending');
    const sActive = document.getElementById('s-active');
    const sDone = document.getElementById('s-done');
    if (sPending) sPending.textContent = pending;
    if (sActive) sActive.textContent = active;
    if (sDone) sDone.textContent = done;
  } catch (e) {
    console.error('刷新统计失败:', e);
  }
}

// 提交订单
async function submitOrder() {
  const type = document.getElementById('svc-type').value;
  const addr = document.getElementById('addr-input').value || '银川（定位点）';
  if (!addr || addr === '银川（定位点）') {
    toast('请先输入或定位服务地址');
    return;
  }
  try {
    const o = await api('/orders', {
      method: 'POST',
      body: JSON.stringify({
        type,
        addr,
        phone: document.getElementById('svc-phone').value || '13800001111',
        note: document.getElementById('svc-note').value || '',
        date: document.getElementById('svc-date').value || '今日',
        time: document.getElementById('svc-time').value || '09:00-12:00',
        stationId: _nearestStation ? _nearestStation.id : 'ST01',
      }),
    });
    await refreshBadge();
    toast(`订单 ${o.id} 已提交，AI 正在派单`);
    document.getElementById('order-fields').classList.remove('open');
    document.getElementById('addr-input').value = '';
    setTimeout(() => switchTab('track'), 800);
  } catch (e) {
    toast(`下单失败：${e.message}`);
    console.error(e);
  }
}

// 订单状态标签配置
const SC = {
  pending: { label: '待派单', cls: 'b-pending' },
  enroute: { label: '服务中', cls: 'b-enroute' },
  done: { label: '已完成', cls: 'b-done' },
  cancelled: { label: '已取消', cls: 'b-cancelled' },
};
function badge(s) {
  const c = SC[s] || { label: s, cls: 'b-done' };
  return `<span class="badge ${c.cls}">${c.label}</span>`;
}

// 派单页面渲染
async function renderDispatch() {
  try {
    const orders = await api('/orders');
    stations = await api('/stations') || [];
    workersAll = await api('/workers') || [];
    stations.forEach(st => st.workers = workersAll.filter(w => w.station_id === st.id));

    const pending = orders.filter(o => o.status === 'pending');
    const active = orders.filter(o => o.status === 'enroute');

    const pendingEl = document.getElementById('dispatch-pending');
    if (pending.length === 0) {
      pendingEl.innerHTML = `<div class="empty"><div class="empty-icon">✅</div><div class="empty-txt">暂无待派单订单</div></div>`;
    } else {
      pendingEl.innerHTML = pending.map(o => {
        const st = stations.find(s => s.id === (o.station_id || o.station)) || stations[0];
        const avail = st?.workers ? st.workers.filter(w => w.status === 'available') : [];
        const workersHtml = avail.length === 0
          ? `<div style="font-size:12px;color:var(--ink3);padding:8px 0">暂无可用人员</div>`
          : avail.slice(0, 2).map(w => `
              <hr class="card-divider">
              <div class="worker">
                <div class="w-avatar">${w.name[0]}</div>
                <div>
                  <div class="w-name">${w.name}</div>
                  <div class="w-meta">★${w.rating} · ${w.orders || 0}单</div>
                </div>
                <button class="assign-btn" onclick="doDispatch('${o.id}','${w.id}')">指派</button>
              </div>`).join('');
        return `
          <div class="card" style="cursor:default">
            <div class="card-hd">
              <div>
                <div class="card-title">${o.type_name || o.type}</div>
                <div class="card-sub">${o.addr}</div>
              </div>
              ${badge('pending')}
            </div>
            ${workersHtml}
          </div>`;
      }).join('');
    }

    const activeEl = document.getElementById('dispatch-active');
    if (active.length === 0) {
      activeEl.innerHTML = `<div style="font-size:13px;color:var(--ink3);padding:8px 0">暂无进行中服务</div>`;
    } else {
      activeEl.innerHTML = active.map(o => `
        <div class="card" onclick="showDetail('${o.id}')" style="cursor:pointer">
          <div class="card-hd">
            <div>
              <div class="card-title">${o.type_name || o.type}</div>
              <div class="card-sub">${o.addr}</div>
            </div>
            ${badge('enroute')}
          </div>
          <div class="card-meta">${o.date_str || o.date} ${o.time_slot || o.time} · ¥${o.price}</div>
        </div>`).join('');
    }
  } catch (e) {
    console.error('渲染派单失败:', e);
    document.getElementById('dispatch-pending').innerHTML = `<div class="empty"><div class="empty-txt">加载失败，检查后端连接</div></div>`;
  }
}

// 人工派单
async function doDispatch(orderId, workerId) {
  try {
    const r = await api(`/orders/${orderId}/dispatch`, {
      method: 'PUT',
      body: JSON.stringify({ workerId }),
    });
    toast(`已指派给 ${r.workerName || ''}`);
    await refreshBadge();
    renderDispatch();
  } catch (e) {
    toast(`派单失败：${e.message}`);
  }
}

// 我的订单列表
async function renderTrack() {
  try {
    const orders = await api('/orders');
    const listEl = document.getElementById('track-list');
    if (orders.length === 0) {
      listEl.innerHTML = `<div class="empty"><div class="empty-icon">📋</div><div class="empty-txt">暂无订单记录</div></div>`;
    } else {
      listEl.innerHTML = orders.map(o => {
        const stars = o.rating ? ` · ${'★'.repeat(o.rating)}${'☆'.repeat(5 - o.rating)}` : '';
        return `
          <div class="card" onclick="showDetail('${o.id}')">
            <div class="card-hd">
              <div>
                <div class="card-title">${o.type_name || o.type}</div>
                <div class="card-sub">${o.id}</div>
              </div>
              ${badge(o.status)}
            </div>
            <div class="card-meta">📍 ${o.addr}</div>
            <div class="card-meta">${o.date_str || o.date} ${o.time_slot || o.time} · <strong style="color:var(--ink)">¥${o.price}</strong>${stars}</div>
          </div>`;
      }).join('');
    }
  } catch (e) {
    console.error('渲染订单失败:', e);
    document.getElementById('track-list').innerHTML = `<div class="empty"><div class="empty-txt">加载失败</div></div>`;
  }
}

// 站点页面渲染
async function renderStations() {
  try {
    const sts = await api('/stations');
    workersAll = await api('/workers');
    stations = sts;
    stations.forEach(st => st.workers = workersAll.filter(w => w.station_id === st.id));

    const listEl = document.getElementById('station-list');
    if (!sts || sts.length === 0) {
      listEl.innerHTML = `<div class="empty"><div class="empty-txt">暂无站点</div></div>`;
      return;
    }
    listEl.innerHTML = sts.map(s => {
      const workers = s.workers || [];
      const avail = workers.filter(w => w.status === 'available').length;
      return `
        <div class="station-card">
          <div class="st-hd">
            <div class="st-name">${s.name}</div>
            <span class="badge b-enroute">${avail} 人空闲</span>
          </div>
          <div class="st-addr">${s.address || s.addr || ''}</div>
          ${workers.map(w => `
            <div class="w-item">
              <div class="w-dot ${w.status === 'available' ? 'on' : 'off'}"></div>
              <div class="w-sm-avatar">${w.name[0]}</div>
              <div style="flex:1">
                <div style="font-size:13px;font-weight:500">${w.name}</div>
                <div style="font-size:11px;color:var(--ink3)">${w.skill || '保洁'} · ★${w.rating}</div>
              </div>
              <div style="font-size:11px;color:${w.status === 'available' ? 'var(--green)' : 'var(--ink3)'}">
                ${w.status === 'available' ? '空闲' : '忙碌'}
              </div>
            </div>`).join('')}
        </div>`;
    }).join('');
  } catch (e) {
    console.error('渲染站点失败:', e);
    document.getElementById('station-list').innerHTML = `<div class="empty"><div class="empty-txt">加载失败</div></div>`;
  }
}

// 订单详情弹窗
const stepsCfg = [
  { key: 'pending', label: '下单' },
  { key: 'enroute', label: '服务中' },
  { key: 'done', label: '已完成' },
];
let _selectedRating = 0;

async function showDetail(orderId) {
  try {
    const orders = await api('/orders');
    const sts = await api('/stations');
    workersAll = await api('/workers');
    sts.forEach(st => st.workers = workersAll.filter(w => w.station_id === st.id));

    const o = orders.find(x => x.id === orderId);
    if (!o) {
      toast('订单不存在');
      return;
    }
    const worker = sts.flatMap(s => s.workers || []).find(w => w.id === (o.worker_id || o.worker));
    const stepIdx = stepsCfg.findIndex(s => s.key === o.status);

    const trackHtml = o.status !== 'cancelled'
      ? `<div class="track-steps">${stepsCfg.map((s, i) => `
          <div class="step">
            <div class="step-line ${i < stepIdx ? 'done' : ''}"></div>
            <div class="step-dot ${i < stepIdx ? 'done' : i === stepIdx ? 'active' : ''}"></div>
            <div class="step-label ${i < stepIdx ? 'done' : i === stepIdx ? 'active' : ''}">${s.label}</div>
          </div>`).join('')}</div>`
      : `<div style="margin:12px 0">${badge('cancelled')}</div>`;

    const aiHtml = (o.ai_dispatch && o.ai_reason)
      ? `<div class="ai-banner">
          <div class="ai-banner-title">🤖 AI 智能派单</div>
          <div class="ai-banner-body">${o.ai_reason}</div>
        </div>` : '';

    let reviewHtml = '';
    if (o.status === 'done' && !o.rating) {
      reviewHtml = `
        <div style="margin-top:16px;padding-top:16px;border-top:1px solid var(--border)">
          <div style="font-size:13px;font-weight:600;margin-bottom:10px">为本次服务评分</div>
          <div class="stars" id="star-row">
            ${[1,2,3,4,5].map(n => `<span class="star" onclick="selectStar(${n})">★</span>`).join('')}
          </div>
          <textarea class="form-ctrl" id="review-text" style="margin-top:10px" placeholder="分享本次服务体验（选填）…"></textarea>
          <button class="cta" style="margin-top:10px" onclick="submitReview('${o.id}')">提交评价</button>
        </div>`;
    } else if (o.rating) {
      reviewHtml = `
        <div style="margin-top:16px;padding-top:16px;border-top:1px solid var(--border)">
          <div style="font-size:13px;font-weight:600;margin-bottom:6px">我的评价</div>
          <div style="color:#f59e0b;font-size:20px">${'★'.repeat(o.rating)}${'☆'.repeat(5 - o.rating)}</div>
          ${o.review ? `<div style="font-size:13px;color:var(--ink2);margin-top:6px">${o.review}</div>` : ''}
        </div>`;
    }

    const cancelHtml = o.status === 'pending'
      ? `<button class="cta outline" style="margin-top:10px" onclick="cancelOrder('${o.id}')">取消订单</button>` : '';

    document.getElementById('sheet-body').innerHTML = `
      <div style="margin-top:12px">
        <div class="sheet-title">${o.type_name || o.type}</div>
        <div style="font-size:12px;color:var(--ink3);margin-top:2px">${o.id}</div>
      </div>
      ${trackHtml}
      ${aiHtml}
      <div style="margin-top:4px">
        <div class="info-row"><span class="info-key">服务地址</span><span class="info-val">${o.addr}</span></div>
        <div class="info-row"><span class="info-key">预约时间</span><span class="info-val">${o.date_str || o.date} ${o.time_slot || o.time}</span></div>
        <div class="info-row"><span class="info-key">联系电话</span><span class="info-val">${o.phone || '—'}</span></div>
        <div class="info-row"><span class="info-key">服务费用</span><span class="info-val" style="font-weight:700">¥${o.price}</span></div>
        ${worker ? `<div class="info-row"><span class="info-key">服务人员</span><span class="info-val">${worker.name} ★${worker.rating}</span></div>` : ''}
        ${o.note ? `<div class="info-row"><span class="info-key">备注</span><span class="info-val">${o.note}</span></div>` : ''}
        <div class="info-row"><span class="info-key">派单方式</span><span class="info-val">${o.ai_dispatch ? 'AI 自动派单' : '人工派单'}</span></div>
      </div>
      ${reviewHtml}
      ${cancelHtml}`;
    document.getElementById('overlay').classList.add('show');
  } catch (e) {
    toast(`加载失败: ${e.message}`);
    console.error(e);
  }
}

// 星星评分选中
function selectStar(n) {
  _selectedRating = n;
  const stars = document.querySelectorAll('#star-row .star');
  stars.forEach((el, i) => el.classList.toggle('lit', i < n));
}

// 提交订单评价（后端需要补充接口）
async function submitReview(orderId) {
  if (!_selectedRating) {
    toast('请先选择星级');
    return;
  }
  try {
    const reviewText = document.getElementById('review-text').value;
    await api(`/orders/${orderId}/review`, {
      method: 'POST',
      body: JSON.stringify({ rating: _selectedRating, review: reviewText }),
    });
    toast('感谢您的评价');
    _selectedRating = 0;
    closeSheet();
    renderTrack();
  } catch (e) {
    toast(`提交失败：${e.message}`);
  }
}

// 取消订单
async function cancelOrder(orderId) {
  if (!confirm('确认取消此订单？')) return;
  try {
    await api(`/orders/${orderId}`, {
      method: 'DELETE',
      body: JSON.stringify({ reason: '用户主动取消' }),
    });
    toast('订单已取消');
    closeSheet();
    await refreshBadge();
    renderTrack();
    renderDispatch();
  } catch (e) {
    toast(`取消失败：${e.message}`);
  }
}

// 关闭弹窗
function closeSheet(e) {
  if (e && e.target !== document.getElementById('overlay')) return;
  document.getElementById('overlay').classList.remove('show');
}

// 页面启动
init();
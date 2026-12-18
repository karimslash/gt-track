/* لوحة التحكم: خريطة حية + سياجات + رحلات + تقرير يومي. */
(function () {
  const CAIRO = 'Africa/Cairo';
  const COLORS = ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c'];

  const state = {
    vehicles: [],
    selected: null,
    geofences: [],
    drawing: false,
    drawPoints: [],
    markers: new Map(),
    geofenceLayers: [],
    trailLayer: null,
    drawLayer: null,
  };

  const map = L.map('map', { zoomControl: true }).setView([30.55, 31.25], 9);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© مساهمو OpenStreetMap',
  }).addTo(map);

  // أرقام لاتينية ونظام 24 ساعة: أوضح للقراءة، ويمنع انقلاب الوقت في اتجاه RTL
  const timeFormat = new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    timeZone: CAIRO,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const dateTimeFormat = new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    timeZone: CAIRO,
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const clockFormat = new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    timeZone: CAIRO,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  function today() {
    return new Date().toLocaleDateString('en-CA', { timeZone: CAIRO });
  }

  function ago(ts) {
    if (!ts) return 'لا توجد إشارة';
    const seconds = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (seconds < 10) return 'الآن';
    if (seconds < 60) return `قبل ${seconds} ثانية`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `قبل ${minutes} دقيقة`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `قبل ${hours} ساعة`;
    return dateTimeFormat.format(new Date(ts));
  }

  function api(path, options) {
    return fetch(path, options).then((response) => {
      if (!response.ok) throw new Error('فشل الطلب: ' + path);
      return response.json();
    });
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character];
    });
  }

  function setConnection(ok, text) {
    const element = document.getElementById('connection');
    element.textContent = text;
    element.className = 'chip ' + (ok ? 'chip-online' : 'chip-offline');
  }

  /* ---------- المركبات والخريطة ---------- */

  function vehicleIcon(vehicle, index) {
    const color = COLORS[index % COLORS.length];
    const speed = vehicle.position ? Math.round(vehicle.position.speedKph) : 0;
    const label = vehicle.online ? 'online' : 'offline';
    return L.divIcon({
      className: '',
      html:
        '<div class="vehicle-marker ' +
        label +
        '" style="--marker-color:' +
        color +
        '">' +
        '<span class="car">🚗</span>' +
        '<span class="speed">' +
        speed +
        '</span>' +
        '</div>',
      iconSize: [46, 30],
      iconAnchor: [23, 15],
    });
  }

  function renderVehicles() {
    const list = document.getElementById('vehicle-list');
    document.getElementById('vehicles-count').textContent = String(state.vehicles.length);
    list.innerHTML = state.vehicles
      .map((vehicle, index) => {
        const position = vehicle.position;
        const color = COLORS[index % COLORS.length];
        const speed = position ? Math.round(position.speedKph) : 0;
        const protocol = vehicle.imei.startsWith('86') && vehicle.imei.length === 15 ? '' : '';
        return (
          '<li class="vehicle-card' +
          (state.selected === vehicle.id ? ' selected' : '') +
          '" data-id="' +
          vehicle.id +
          '">' +
          '<div class="vehicle-head">' +
          '<span class="dot" style="background:' +
          color +
          '"></span>' +
          '<strong>' +
          escapeHtml(vehicle.label) +
          '</strong>' +
          '<span class="badge ' +
          (vehicle.online ? 'badge-online' : 'badge-offline') +
          '">' +
          (vehicle.online ? 'متصل' : 'غير متصل') +
          '</span>' +
          '</div>' +
          '<div class="vehicle-meta">' +
          '<span>' +
          (position ? speed + ' كم/س' : 'لا توجد بيانات') +
          '</span>' +
          '<span>' +
          escapeHtml(vehicle.plate || '') +
          '</span>' +
          '</div>' +
          '<div class="vehicle-meta small">' +
          '<span>آخر إشارة: ' +
          ago(vehicle.lastSeenAt) +
          '</span>' +
          '<span>اليوم: ' +
          vehicle.todayDistanceKm +
          ' كم</span>' +
          '</div>' +
          '</li>'
        );
      })
      .join('');

    list.querySelectorAll('.vehicle-card').forEach((element) => {
      element.addEventListener('click', () => selectVehicle(element.dataset.id));
    });
  }

  function renderMarkers() {
    const seen = new Set();
    state.vehicles.forEach((vehicle, index) => {
      if (!vehicle.position) return;
      seen.add(vehicle.id);
      const latlng = [vehicle.position.lat, vehicle.position.lon];
      let marker = state.markers.get(vehicle.id);
      if (!marker) {
        marker = L.marker(latlng, { icon: vehicleIcon(vehicle, index) }).addTo(map);
        marker.on('click', () => selectVehicle(vehicle.id));
        state.markers.set(vehicle.id, marker);
      } else {
        marker.setLatLng(latlng);
        marker.setIcon(vehicleIcon(vehicle, index));
      }
      marker.bindTooltip(
        escapeHtml(vehicle.label) +
          ' · ' +
          Math.round(vehicle.position.speedKph) +
          ' كم/س · ' +
          ago(vehicle.position.ts),
        { direction: 'top' },
      );
    });
    state.markers.forEach((marker, id) => {
      if (!seen.has(id)) {
        map.removeLayer(marker);
        state.markers.delete(id);
      }
    });
  }

  function selectVehicle(id) {
    state.selected = id;
    renderVehicles();
    loadTrack();
  }

  function loadTrack() {
    if (state.trailLayer) {
      map.removeLayer(state.trailLayer);
      state.trailLayer = null;
    }
    if (!state.selected) return;
    api('/api/vehicles/' + state.selected + '/track?date=' + today()).then((data) => {
      const points = data.points.map((point) => [point.lat, point.lon]);
      if (points.length > 1) {
        state.trailLayer = L.polyline(points, {
          color: '#1d4ed8',
          weight: 4,
          opacity: 0.7,
        }).addTo(map);
      }
      if (points.length) {
        const last = points[points.length - 1];
        map.setView(last, Math.max(map.getZoom(), 11), { animate: true });
      }
    });
  }

  /* ---------- السياجات ---------- */

  function renderGeofences() {
    state.geofenceLayers.forEach((layer) => map.removeLayer(layer));
    state.geofenceLayers = [];

    state.geofences.forEach((fence) => {
      const polygon = L.polygon(fence.polygon, {
        color: fence.color || '#2563eb',
        weight: 2,
        fillOpacity: 0.12,
      }).addTo(map);
      polygon.bindTooltip(escapeHtml(fence.name), { sticky: true });
      state.geofenceLayers.push(polygon);
    });

    const list = document.getElementById('geofence-list');
    list.innerHTML = state.geofences
      .map(
        (fence) =>
          '<li><span class="dot" style="background:' +
          (fence.color || '#2563eb') +
          '"></span><span>' +
          escapeHtml(fence.name) +
          '</span><button class="link danger" data-delete="' +
          fence.id +
          '">حذف</button></li>',
      )
      .join('');
    list.querySelectorAll('[data-delete]').forEach((button) => {
      button.addEventListener('click', () => {
        api('/api/geofences/' + button.dataset.delete, { method: 'DELETE' }).then(() => {
          loadGeofences();
          setMapBadge('تم حذف السياج');
        });
      });
    });
  }

  function renderEvents(events) {
    const list = document.getElementById('event-list');
    if (!events || events.length === 0) {
      list.innerHTML = '<li class="empty">لا توجد أحداث بعد. جرّب سياجًا حول نقطة على مسار المركبة.</li>';
      return;
    }
    list.innerHTML = events
      .map((event) => {
        const kind = event.kind === 'enter' ? 'دخول' : 'خروج';
        const klass = event.kind === 'enter' ? 'badge-online' : 'badge-offline';
        return (
          '<li><span class="badge ' +
          klass +
          '">' +
          kind +
          '</span> ' +
          escapeHtml(event.device_label) +
          ' · ' +
          escapeHtml(event.geofence_name) +
          '<div class="small">' +
          dateTimeFormat.format(new Date(event.ts)) +
          '</div></li>'
        );
      })
      .join('');
  }

  function loadGeofences() {
    return api('/api/geofences').then((data) => {
      state.geofences = data.geofences;
      renderGeofences();
      renderEvents(data.events);
    });
  }

  function startDrawing() {
    state.drawing = true;
    state.drawPoints = [];
    document.getElementById('draw-controls').classList.remove('hidden');
    document.getElementById('draw-geofence').classList.add('hidden');
    document.getElementById('geofence-name').value = '';
    setMapBadge('وضع الرسم: اضغط على الخريطة لتحديد نقاط السياج');
    map.getContainer().style.cursor = 'crosshair';
    if (state.drawLayer) map.removeLayer(state.drawLayer);
    state.drawLayer = L.layerGroup().addTo(map);
  }

  function stopDrawing() {
    state.drawing = false;
    state.drawPoints = [];
    document.getElementById('draw-controls').classList.add('hidden');
    document.getElementById('draw-geofence').classList.remove('hidden');
    map.getContainer().style.cursor = '';
    if (state.drawLayer) {
      map.removeLayer(state.drawLayer);
      state.drawLayer = null;
    }
  }

  map.on('click', (event) => {
    if (!state.drawing) return;
    state.drawPoints.push([event.latlng.lat, event.latlng.lng]);
    L.circleMarker(event.latlng, { radius: 5, color: '#1d4ed8', fillColor: '#1d4ed8', fillOpacity: 1 }).addTo(
      state.drawLayer,
    );
    if (state.drawPoints.length > 1) {
      const existing = state.drawLayer.getLayers().find((layer) => layer instanceof L.Polygon);
      if (existing) state.drawLayer.removeLayer(existing);
      L.polygon(state.drawPoints, { color: '#1d4ed8', dashArray: '5,5', fillOpacity: 0.1 }).addTo(state.drawLayer);
    }
    setMapBadge('نقاط السياج: ' + state.drawPoints.length);
  });

  function saveGeofence() {
    const name = document.getElementById('geofence-name').value.trim() || 'سياج بدون اسم';
    if (state.drawPoints.length < 3) {
      setMapBadge('السياج يحتاج 3 نقاط على الأقل');
      return;
    }
    const color = COLORS[state.geofences.length % COLORS.length];
    api('/api/geofences', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: name, polygon: state.drawPoints, color: color }),
    })
      .then(() => {
        stopDrawing();
        return loadGeofences();
      })
      .then(() => setMapBadge('تم حفظ السياج: ' + name))
      .catch(() => setMapBadge('تعذّر حفظ السياج'));
  }

  function setMapBadge(text) {
    document.getElementById('map-badge').textContent = text;
  }

  /* ---------- الرحلات والتقرير ---------- */

  function loadTrips() {
    api('/api/trips?limit=25').then((data) => {
      const rows = document.getElementById('trip-rows');
      if (!data.trips.length) {
        rows.innerHTML = '<tr><td colspan="5" class="empty">لا توجد رحلات بعد. الرحلات تُشتق تلقائيًا من الحركة.</td></tr>';
        return;
      }
      rows.innerHTML = data.trips
        .map((trip) => {
          const open = !trip.closed ? ' <span class="badge badge-online">مفتوحة</span>' : '';
          const duration = trip.movingSeconds >= 3600
            ? Math.floor(trip.movingSeconds / 3600) + ' س ' + Math.round((trip.movingSeconds % 3600) / 60) + ' د'
            : Math.round(trip.movingSeconds / 60) + ' د';
          return (
            '<tr><td>' +
            escapeHtml(trip.deviceLabel.replace(' — ', '<br>')) +
            open +
            '</td><td>' +
            clockFormat.format(new Date(trip.startedAt)) +
            ' — ' +
            clockFormat.format(new Date(trip.endedAt)) +
            '</td><td>' +
            trip.distanceKm.toFixed(1) +
            ' كم</td><td>' +
            duration +
            '</td><td>' +
            trip.avgSpeedKph +
            ' / ' +
            trip.maxSpeedKph +
            '</td></tr>'
          );
        })
        .join('');
    });
  }

  function formatMinutes(seconds) {
    const total = Math.round(seconds / 60);
    if (total >= 60) return Math.floor(total / 60) + ' س ' + (total % 60) + ' د';
    return total + ' د';
  }

  function loadReport() {
    const date = document.getElementById('report-date').value || today();
    api('/api/reports/daily?date=' + date).then((report) => {
      const rows = document.getElementById('report-rows');
      rows.innerHTML =
        report.rows
          .map(
            (row) =>
              '<tr><td>' +
              escapeHtml(row.label) +
              '</td><td>' +
              row.distanceKm.toFixed(1) +
              '</td><td>' +
              row.trips +
              '</td><td>' +
              formatMinutes(row.movingSeconds) +
              '</td><td>' +
              row.maxSpeedKph +
              '</td></tr>',
          )
          .join('') +
        '<tr class="total-row"><td>الإجمالي</td><td>' +
        report.totals.distanceKm.toFixed(1) +
        '</td><td>' +
        report.totals.trips +
        '</td><td>' +
        formatMinutes(report.totals.movingSeconds) +
        '</td><td>—</td></tr>';
      document.getElementById('report-total').textContent =
        'الشركة: ' + document.getElementById('company-name').textContent + ' · اليوم: ' + report.date;
      document.getElementById('report-stamp').textContent = 'أُنشئ التقرير: ' + timeFormat.format(new Date());
      document.getElementById('export-csv').href = '/api/reports/daily.csv?date=' + date;
    });
  }

  /* ---------- التبويبات والتشغيل ---------- */

  function activateTab(name) {
    document.querySelectorAll('.tab').forEach((element) => {
      element.classList.toggle('active', element.dataset.tab === name);
    });
    document.querySelectorAll('.panel').forEach((element) => {
      element.classList.toggle('active', element.id === 'panel-' + name);
    });
    if (name === 'trips') loadTrips();
    if (name === 'report') loadReport();
    if (name === 'geofences') loadGeofences();
  }

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => activateTab(tab.dataset.tab));
  });

  document.getElementById('draw-geofence').addEventListener('click', startDrawing);
  document.getElementById('cancel-geofence').addEventListener('click', stopDrawing);
  document.getElementById('save-geofence').addEventListener('click', saveGeofence);
  document.getElementById('refresh-trips').addEventListener('click', loadTrips);
  document.getElementById('print-report').addEventListener('click', () => window.print());
  document.getElementById('report-date').addEventListener('change', () => {
    document.getElementById('report-date').dataset.touched = '1';
    loadReport();
  });

  document.getElementById('report-date').value = today();

  const initialTab = new URLSearchParams(location.search).get('tab');
  if (initialTab) activateTab(initialTab);

  function pollVehicles() {
    api('/api/vehicles')
      .then((data) => {
        state.vehicles = data.vehicles;
        const withData = data.vehicles.filter((vehicle) => vehicle.position).length;
        setConnection(
          true,
          withData ? withData + ' مركبة ترسل الآن' : 'متصل — في انتظار الأجهزة',
        );
        renderVehicles();
        renderMarkers();
        if (withData) {
          const newest = data.vehicles
            .filter((vehicle) => vehicle.position)
            .sort((a, b) => b.position.ts - a.position.ts)[0];
          if (newest) {
            setMapBadge(
              'آخر إشارة: ' +
                newest.label +
                ' · ' +
                timeFormat.format(new Date(newest.position.ts)) +
                ' · ' +
                Math.round(newest.position.speedKph) +
                ' كم/س',
            );
          }
        }
      })
      .catch(() => setConnection(false, 'انقطع الاتصال بالسيرفر'));
  }

  api('/api/health')
    .then((health) => {
      document.getElementById('company-name').textContent =
        (health.companies && health.companies[0] && health.companies[0].name) || health.company;
      document.getElementById('ingest-info').textContent = 'منفذ الأجهزة: ' + health.ingest.port;
      if (health.latestDataDate && !document.getElementById('report-date').dataset.touched) {
        document.getElementById('report-date').value = health.latestDataDate;
        loadReport();
      }
    })
    .catch(() => {});

  pollVehicles();
  loadGeofences();
  loadTrips();
  loadReport();
  setInterval(pollVehicles, 3000);
  setInterval(loadGeofences, 15000);
  setInterval(() => {
    if (document.getElementById('panel-trips').classList.contains('active')) loadTrips();
  }, 15000);
  setInterval(() => {
    if (state.selected) loadTrack();
  }, 30000);
})();

// 학생 확장 화면 (22단계 기능 계약 유지). 모든 서버 값은 DOM textContent로만 표시합니다.
const STATUS_STYLE = '/student/monitoring.css';
const STATUS_LIMIT = 12;
const PC_STATUS_PATH = '/api/pc/status';
const PC_HISTORY_LIMIT = 20;
const statusHistory = [];
let lastStatusSignature = '';
const pcReadHistory = [];
const pcSamples = [];
let pcApi = null;
let pcOnChange = null;
let pcStatus = { status: 'idle', data: null, checkedAt: null, errorCode: null };

const make = (tag, text = '', className = '') => {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null && text !== '') node.textContent = String(text);
  if (className) node.className = className;
  return node;
};
const listOf = value => Array.isArray(value) ? value : [];
const safeTime = value => {
  if (typeof value !== 'string') return '시각 확인 불가';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('ko-KR');
};
const stateName = value => ({ normal: '정상', ok: '정상', warning: '주의', alert: '주의', error: '오류', unknown: '확인 불가', unavailable: '확인 불가', loading: '조회 중' }[value] || '확인 불가');
const stateTone = value => ['normal', 'ok', 'active', 'compliant', 'allow', 'connected'].includes(value) ? 'normal'
  : ['warning', 'alert', 'error', 'noncompliant', 'expired', 'revoked', 'deny'].includes(value) ? 'warning' : 'unknown';
function section(title, className = 'monitor-panel') {
  const panel = make('section', '', className);
  panel.append(make('h4', title));
  return panel;
}
function appendNotice(parent, text, state = 'unknown') {
  const p = make('p', text, 'monitor-status-note');
  p.dataset.state = state;
  p.setAttribute('role', 'status');
  parent.append(p);
  return p;
}
function modeText(mode) {
  return ({ connected: '연결됨', demo: '예제 데이터 · 실제 연결 아님', disconnected: '연결 없음', unknown: '연결 상태 확인 불가' })[mode] || '연결 상태 확인 불가';
}
function ensureDarkStylesheet() {
  if (typeof document === 'undefined' || document.querySelector('link[data-student-monitoring-theme]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = STATUS_STYLE;
  link.dataset.studentMonitoringTheme = 'true';
  document.head.append(link);
}

const validNumber = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const validCount = value => Number.isSafeInteger(value) && value >= 0;
const withinPercent = value => validNumber(value) && value <= 100;
const formatGiB = bytes => `${(bytes / (1024 ** 3)).toFixed(1)} GB`;
function metricUnavailableNote(metric) {
  const reason = metric?.reason;
  if (reason === 'permission_denied') return '권한이 부족해 읽지 못했습니다. 관리자 권한으로 바꾸지 말고 담당자에게 확인하세요.';
  if (reason === 'unsupported') return '이 운영체제에서는 이 항목을 조회하지 않습니다.';
  if (reason === 'timeout') return '조회 시간이 초과됐습니다. 앱 상태를 확인한 뒤 다시 조회해 주세요.';
  return '이번 조회에서 값을 확인하지 못했습니다. 이전 값은 현재 값으로 표시하지 않습니다.';
}
function readMetricData(raw) {
  const measuredMs = typeof raw?.measuredAt === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(raw.measuredAt) ? Date.parse(raw.measuredAt) : NaN;
  if (raw?.schema !== 'aleph.on.pc-status.v1' || raw.source !== 'local-pc' || !Number.isFinite(measuredMs)
    || Math.abs(Date.now() - measuredMs) > 60000 || !raw.metrics || typeof raw.metrics !== 'object' || Array.isArray(raw.metrics)) return null;

  const metrics = raw.metrics;
  const cpu = metrics.cpu?.state === 'ok' && withinPercent(metrics.cpu.usagePercent)
    ? { value: metrics.cpu.usagePercent, sampleMs: validCount(metrics.cpu.sampleMs) ? metrics.cpu.sampleMs : null }
    : { unavailable: true, raw: metrics.cpu };
  const memory = metrics.memory?.state === 'ok' && validNumber(metrics.memory.usedBytes) && validNumber(metrics.memory.totalBytes)
    && metrics.memory.totalBytes > 0 && metrics.memory.usedBytes <= metrics.memory.totalBytes
    ? { usedBytes: metrics.memory.usedBytes, totalBytes: metrics.memory.totalBytes, percent: metrics.memory.usedBytes / metrics.memory.totalBytes * 100 }
    : { unavailable: true, raw: metrics.memory };
  const disk = metrics.disk?.state === 'ok' && validNumber(metrics.disk.freeBytes) && validNumber(metrics.disk.totalBytes)
    && metrics.disk.totalBytes > 0 && metrics.disk.freeBytes <= metrics.disk.totalBytes
    ? { freeBytes: metrics.disk.freeBytes, totalBytes: metrics.disk.totalBytes, percent: (metrics.disk.totalBytes - metrics.disk.freeBytes) / metrics.disk.totalBytes * 100 }
    : { unavailable: true, raw: metrics.disk };
  let firewall = { unavailable: true, raw: metrics.firewall };
  if (metrics.firewall?.state === 'ok' && Array.isArray(metrics.firewall.profiles) && metrics.firewall.profiles.length === 3
    && ['Domain', 'Private', 'Public'].every(name => metrics.firewall.profiles.some(profile => profile?.name === name && typeof profile.enabled === 'boolean'))) {
    firewall = { profiles: ['Domain', 'Private', 'Public'].map(name => {
      const profile = metrics.firewall.profiles.find(item => item.name === name);
      return { name, enabled: profile.enabled };
    }) };
  }
  const network = metrics.network?.state === 'ok' && validCount(metrics.network.interfaceCount) && validCount(metrics.network.ipv4Count)
    ? { interfaceCount: metrics.network.interfaceCount, ipv4Count: metrics.network.ipv4Count }
    : { unavailable: true, raw: metrics.network };
  const events = metrics.events?.state === 'ok' && validCount(metrics.events.warningCount) && validCount(metrics.events.errorCount)
    && metrics.events.warningCount + metrics.events.errorCount <= 5000 && metrics.events.sampleLimit === 5000 && typeof metrics.events.truncated === 'boolean'
    ? { warningCount: metrics.events.warningCount, errorCount: metrics.events.errorCount, truncated: metrics.events.truncated }
    : { unavailable: true, raw: metrics.events };
  return { measuredAt: raw.measuredAt, measuredMs, cpu, memory, disk, firewall, network, events };
}
function recordPcAttempt(entry) {
  pcReadHistory.unshift(entry);
  if (pcReadHistory.length > PC_HISTORY_LIMIT) pcReadHistory.length = PC_HISTORY_LIMIT;
}
async function refreshLocalPc() {
  if (pcStatus.status === 'loading') return;
  pcStatus = { status: 'loading', data: null, checkedAt: null, errorCode: null };
  pcOnChange?.();
  if (!pcApi || typeof pcApi.get !== 'function') {
    const at = new Date().toISOString();
    pcStatus = { status: 'error', data: null, checkedAt: at, errorCode: 'API_UNAVAILABLE' };
    recordPcAttempt({ at, ok: false, note: '허용된 PC 상태 조회 경로를 사용할 수 없습니다.' });
    pcOnChange?.();
    return;
  }
  let result;
  try { result = await pcApi.get(PC_STATUS_PATH); }
  catch { result = null; }
  const data = result?.ok === true ? readMetricData(result.data) : null;
  if (data) {
    const sample = { at: data.measuredAt, cpu: data.cpu.value ?? null, memory: data.memory.percent ?? null, disk: data.disk.percent ?? null };
    pcStatus = { status: 'ok', data, checkedAt: data.measuredAt, errorCode: null };
    if ([sample.cpu, sample.memory, sample.disk].some(value => value !== null)) {
      pcSamples.unshift(sample);
      if (pcSamples.length > PC_HISTORY_LIMIT) pcSamples.length = PC_HISTORY_LIMIT;
    }
    recordPcAttempt({ at: data.measuredAt, ok: true, sample });
  } else {
    const at = new Date().toISOString();
    const code = typeof result?.error?.code === 'string' ? result.error.code : 'PC_STATUS_UNAVAILABLE';
    pcStatus = { status: 'error', data: null, checkedAt: at, errorCode: code };
    recordPcAttempt({ at, ok: false, note: code === 'permission_denied' ? '권한 부족으로 확인 불가' : '조회 실패 · 확인 불가' });
  }
  pcOnChange?.();
}
function svgNode(name, attributes = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}
function addGauge(parent, label, value, color) {
  const gauge = svgNode('svg', { viewBox: '0 0 120 10', role: 'progressbar', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': Math.round(value) });
  gauge.classList.add('monitor-gauge');
  gauge.append(svgNode('rect', { x: 0, y: 1, width: 120, height: 8, rx: 4, fill: '#344457' }));
  gauge.append(svgNode('rect', { x: 0, y: 1, width: Math.max(0, Math.min(120, value * 1.2)), height: 8, rx: 4, fill: color }));
  parent.append(gauge);
}
function metricCard({ label, value, detail, tone, badge, gauge, note }) {
  const card = make('article', '', 'monitor-kpi');
  card.dataset.state = tone;
  card.append(make('p', label, 'monitor-kpi-label'));
  card.append(make('p', value, 'monitor-kpi-value'));
  card.append(make('p', badge, 'monitor-kpi-label'));
  if (gauge) addGauge(card, `${label} 사용 비율 ${Math.round(gauge.value)}%`, gauge.value, gauge.color);
  card.append(make('p', detail, 'monitor-chart-caption'));
  card.append(make('p', note, 'monitor-chart-caption'));
  return card;
}
function statusBadge(tone) {
  return tone === 'normal' ? '● 정상' : tone === 'warning' ? '▲ 주의' : '? 확인 불가';
}
function pcCards(data) {
  const loading = pcStatus.status === 'loading';
  const before = pcStatus.status === 'idle';
  const unavailable = pcStatus.status === 'error';
  const empty = label => ({ label, value: loading ? '조회 중…' : before ? '확인 전' : '확인 불가', detail: loading ? '이 PC에서 읽는 중입니다.' : before ? '「다시 조회」를 눌러 실측을 시작하세요.' : metricUnavailableNote(null), tone: 'unknown', badge: loading ? '… 조회 중' : before ? '? 확인 전' : '? 확인 불가', note: '실측되지 않은 항목은 정상으로 간주하지 않습니다.' });
  const cpu = data?.cpu && !data.cpu.unavailable ? (() => {
    const tone = data.cpu.value >= 85 ? 'warning' : 'normal';
    return { label: 'CPU', value: `${data.cpu.value.toFixed(1)}%`, detail: data.cpu.sampleMs ? `사용률 · ${data.cpu.sampleMs}ms 표본` : '짧은 구간의 사용률 표본', tone, badge: statusBadge(tone), gauge: { value: data.cpu.value, color: tone === 'warning' ? '#ffca63' : '#61d9e8' }, note: '간단한 사용량 안내이며 시스템 안전 판정은 아닙니다.' };
  })() : null;
  const memory = data?.memory && !data.memory.unavailable ? (() => {
    const tone = data.memory.percent >= 85 ? 'warning' : 'normal';
    return { label: '메모리', value: `${data.memory.percent.toFixed(1)}%`, detail: `${formatGiB(data.memory.usedBytes)} 사용 / ${formatGiB(data.memory.totalBytes)}`, tone, badge: statusBadge(tone), gauge: { value: data.memory.percent, color: tone === 'warning' ? '#ffca63' : '#8ddd79' }, note: '사용 중인 용량 비율입니다. 임계값은 참고용입니다.' };
  })() : null;
  const disk = data?.disk && !data.disk.unavailable ? (() => {
    const tone = data.disk.percent >= 90 ? 'warning' : 'normal';
    return { label: '디스크', value: `${data.disk.percent.toFixed(1)}% 사용`, detail: `${formatGiB(data.disk.freeBytes)} 여유 / ${formatGiB(data.disk.totalBytes)} 전체`, tone, badge: statusBadge(tone), gauge: { value: data.disk.percent, color: tone === 'warning' ? '#ffca63' : '#b9a1ff' }, note: '이 앱이 있는 디스크의 실측값입니다.' };
  })() : null;
  let firewall = null;
  if (data?.firewall && !data.firewall.unavailable) {
    const enabled = data.firewall.profiles.filter(profile => profile.enabled).length;
    const tone = enabled === 3 ? 'normal' : 'warning';
    firewall = { label: 'Windows 방화벽', value: `${enabled}/3 켜짐`, detail: data.firewall.profiles.map(profile => `${profile.name} ${profile.enabled ? '켜짐' : '꺼짐'}`).join(' · '), tone, badge: statusBadge(tone), gauge: { value: enabled / 3 * 100, color: tone === 'warning' ? '#ffca63' : '#8ddd79' }, note: '프로필 설정 조회이며 보호 전체나 안전 여부를 판정하지 않습니다.' };
  }
  return [cpu || empty('CPU'), memory || empty('메모리'), disk || empty('디스크'), firewall || empty('Windows 방화벽')];
}
function renderTrendChart(panel) {
  const samples = [...pcSamples].reverse();
  const chart = svgNode('svg', { viewBox: '0 0 560 190', role: 'img', 'aria-labelledby': 'local-pc-chart-title local-pc-chart-desc', class: 'monitor-chart' });
  const title = svgNode('title'); title.id = 'local-pc-chart-title'; title.textContent = '실제 PC 조회 추이';
  const desc = svgNode('desc'); desc.id = 'local-pc-chart-desc'; desc.textContent = '다시 조회할 때 받은 CPU, 메모리 사용률, 디스크 사용률 표본입니다. 각 표본의 실측 시각은 아래 목록에 표시합니다.';
  chart.append(title, desc);
  [0, 50, 100].forEach((percent, index) => {
    const y = 160 - percent * 1.3;
    chart.append(svgNode('line', { x1: 48, x2: 548, y1: y, y2: y, class: 'chart-grid' }));
    const label = svgNode('text', { x: 8, y: y + 4 }); label.textContent = `${percent}%`; chart.append(label);
  });
  const series = [
    { key: 'cpu', label: 'CPU', color: '#61d9e8', marker: 'circle' },
    { key: 'memory', label: '메모리', color: '#8ddd79', marker: 'square' },
    { key: 'disk', label: '디스크', color: '#ffca63', marker: 'triangle' },
  ];
  for (const item of series) {
    const points = samples.map((sample, index) => sample[item.key] === null ? null : {
      x: samples.length === 1 ? 298 : 48 + index * (500 / (samples.length - 1)),
      y: 160 - sample[item.key] * 1.3,
      sample,
    }).filter(Boolean);
    if (!points.length) continue;
    if (points.length > 1) {
      const line = svgNode('polyline', { points: points.map(point => `${point.x},${point.y}`).join(' '), class: 'monitor-trend-line', fill: 'none', stroke: item.color, 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      chart.append(line);
    }
    points.forEach(point => {
      let marker;
      if (item.marker === 'circle') marker = svgNode('circle', { cx: point.x, cy: point.y, r: 4, fill: item.color, stroke: '#111923', 'stroke-width': 1.5 });
      else if (item.marker === 'square') marker = svgNode('rect', { x: point.x - 4, y: point.y - 4, width: 8, height: 8, rx: 1, fill: item.color, stroke: '#111923', 'stroke-width': 1.5 });
      else marker = svgNode('path', { d: `M ${point.x} ${point.y - 5} L ${point.x + 5} ${point.y + 4} L ${point.x - 5} ${point.y + 4} Z`, fill: item.color, stroke: '#111923', 'stroke-width': 1.5 });
      const tip = svgNode('title'); tip.textContent = `${safeTime(point.sample.at)} · ${item.label} ${point.sample[item.key].toFixed(1)}%`;
      marker.append(tip); chart.append(marker);
    });
  }
  panel.append(chart);
  panel.append(make('p', '● CPU　■ 메모리　▲ 디스크 · 사용률(%) · 값이 없는 항목은 선을 그리지 않습니다.', 'monitor-chart-caption'));
  if (!samples.length) panel.append(make('p', '아직 실측 표본이 없습니다. 「다시 조회」를 눌러 실제 표본을 추가하세요.', 'monitor-muted'));
  else {
    const list = make('ol', '', 'monitor-timeline');
    [...pcSamples].slice(0, 8).forEach(sample => {
      const values = [`CPU ${sample.cpu === null ? '확인 불가' : `${sample.cpu.toFixed(1)}%`}`, `메모리 ${sample.memory === null ? '확인 불가' : `${sample.memory.toFixed(1)}%`}`, `디스크 ${sample.disk === null ? '확인 불가' : `${sample.disk.toFixed(1)}%`}`];
      const item = make('li'); item.append(make('time', `${safeTime(sample.at)} · PC 실측 시각`), make('p', values.join(' · '))); list.append(item);
    });
    panel.append(list);
  }
}
function renderReadTimeline(panel) {
  const list = make('ol', '', 'monitor-timeline');
  if (!pcReadHistory.length) list.append(make('li', '아직 이 대시보드에서 PC 상태를 조회하지 않았습니다.'));
  pcReadHistory.slice(0, 8).forEach(entry => {
    const item = make('li');
    item.dataset.state = entry.ok ? 'normal' : 'unknown';
    item.append(make('time', `${safeTime(entry.at)} · ${entry.ok ? '실측 시각' : '조회 시각'}`));
    if (entry.ok) {
      const sample = entry.sample;
      item.append(make('p', `PC 상태 조회 완료 · CPU ${sample.cpu === null ? '확인 불가' : `${sample.cpu.toFixed(1)}%`} · 메모리 ${sample.memory === null ? '확인 불가' : `${sample.memory.toFixed(1)}%`} · 디스크 ${sample.disk === null ? '확인 불가' : `${sample.disk.toFixed(1)}%`}`));
    } else item.append(make('p', `${entry.note} · 이전 실측값은 현재값으로 사용하지 않음`));
    list.append(item);
  });
  panel.append(list);
  panel.append(make('p', '이 이력은 이 화면에서 직접 요청한 PC 상태 조회입니다. 서버의 보안 기록이나 침해 판정이 아닙니다.', 'monitor-scope-note'));
}
function renderLocalSecuritySummary(panel, mode) {
  const data = pcStatus.status === 'ok' ? pcStatus.data : null;
  const summary = document.createElement('dl'); summary.className = 'monitor-record-summary';
  const recordEntries = [];
  if (!data) {
    const status = pcStatus.status === 'idle' ? '확인 전' : pcStatus.status === 'loading' ? '조회 중' : '확인 불가';
    recordEntries.push(['Windows 기록 (최근 24시간)', status], ['네트워크 요약', status]);
  } else {
    const events = data.events;
    recordEntries.push(['Windows 기록 (최근 24시간)', events.unavailable ? '확인 불가' : `경고 ${events.warningCount}건 · 오류 ${events.errorCount}건${events.truncated ? ' · 일부 집계' : ''}`]);
    const network = data.network;
    recordEntries.push(['네트워크 요약', network.unavailable ? '확인 불가' : `인터페이스 ${network.interfaceCount}개 · IPv4 구성 ${network.ipv4Count}개`]);
  }
  recordEntries.push(['서버 연결 상태', modeText(mode)]);
  recordEntries.push(['PC 실측 시각', data ? safeTime(data.measuredAt) : pcStatus.checkedAt ? safeTime(pcStatus.checkedAt) : '미조회']);
  recordEntries.forEach(([term, value]) => {
    const row = make('div'); row.append(make('dt', term), make('dd', value)); summary.append(row);
  });
  panel.append(summary);
  const scope = make('ul', '', 'monitor-alert-list');
  const eventMetric = data?.events;
  const networkMetric = data?.network;
  const eventNote = !data ? pcStatus.status === 'error' ? 'Windows 기록을 조회하지 못했습니다. 권한 부족 또는 일시적 조회 실패일 수 있어 원인을 임의로 단정하지 않습니다.' : 'PC 상태를 조회하면 로컬 Windows 기록의 집계가 표시됩니다.'
    : eventMetric.unavailable ? metricUnavailableNote(eventMetric.raw) : `출처: 이 PC의 Windows System·Application 기록, 최근 24시간 최대 5,000건 표본${eventMetric.truncated ? ' (일부 집계)' : ''}. 오류 건수는 침해 판정이 아닙니다.`;
  const networkNote = !data ? pcStatus.status === 'error' ? '네트워크 구성을 확인하지 못했습니다. 이번 조회의 확인 불가로 표시합니다.' : 'PC 상태를 조회하면 이 PC의 네트워크 구성 요약이 표시됩니다.'
    : networkMetric.unavailable ? metricUnavailableNote(networkMetric.raw) : '출처: 이 PC의 로컬 네트워크 인터페이스 구성. 인터넷 접속, 통신 정상 여부 또는 ZTNA 허용을 확인한 결과가 아닙니다.';
  scope.append(make('li', eventNote), make('li', networkNote));
  panel.append(scope);
  panel.append(make('p', data ? '이 값은 로컬 PC에서 읽은 자료입니다. 오류 건수는 침해 판정이 아니며 보안 서버에 자동 전송되지 않습니다.' : '보안 서버 연결 오류는 보안 알림 건수에 합산하지 않습니다. PC 실측은 「다시 조회」로 별도로 요청하세요.', 'monitor-scope-note'));
}
function renderStatusDashboard({ devices, sessions, notifications, diagnostics, mode } = {}) {
  ensureDarkStylesheet();
  const host = make('div', '', 'student-control-dashboard');
  host.setAttribute('aria-label', '로컬 관제 대시보드');
  const serverMode = mode || devices?.mode || sessions?.mode || diagnostics?.mode || 'unknown';
  const header = make('header', '', 'monitor-dashboard-head');
  const heading = make('div');
  heading.append(make('h3', '로컬 관제 대시보드'));
  heading.append(make('p', `PC 로컬 실측 · 서버 연결 상태: ${modeText(serverMode)}`));
  header.append(heading);
  const refresh = make('button', '다시 조회', 'monitor-refresh');
  refresh.type = 'button';
  refresh.setAttribute('aria-label', '다시 조회: 이 PC의 CPU, 메모리, 디스크, Windows 방화벽, Windows 기록과 네트워크 구성을 실측합니다');
  refresh.title = '이 PC 상태를 새로 읽습니다. Tab으로 이동한 뒤 Enter 또는 Space를 누르세요.';
  refresh.disabled = pcStatus.status === 'loading';
  refresh.addEventListener('click', () => { void refreshLocalPc(); });
  header.append(refresh);
  host.append(header);

  let noticeText = 'PC 상태는 아직 조회하지 않았습니다. 「다시 조회」를 누르면 이 PC에서 읽은 실측값만 표시합니다.';
  let noticeState = 'unknown';
  if (pcStatus.status === 'loading') noticeText = '이 PC에서 상태를 읽는 중입니다. 잠시 기다려 주세요.';
  else if (pcStatus.status === 'error') noticeText = '이번 PC 상태 조회를 확인하지 못했습니다. 권한이 부족하거나 일시적으로 읽지 못했을 수 있습니다. 권한을 임의로 높이지 말고 담당자에게 확인한 뒤 다시 조회해 주세요.';
  else if (pcStatus.status === 'ok') { noticeText = `PC 실측 완료 · ${safeTime(pcStatus.data.measuredAt)}. 항목별 확인 불가 값은 정상으로 간주하지 않습니다.`; noticeState = 'unknown'; }
  const statusNote = appendNotice(host, noticeText, noticeState);
  statusNote.setAttribute('aria-live', 'polite');

  const cards = make('section', '', 'monitor-kpi-grid');
  cards.setAttribute('aria-label', '실측 상태: CPU, 메모리, 디스크, Windows 방화벽');
  pcCards(pcStatus.status === 'ok' ? pcStatus.data : null).forEach(card => cards.append(metricCard(card)));
  host.append(cards);
  host.append(make('p', '배지와 사용량 임계값은 읽은 값의 간단한 상태 안내입니다. 종합적인 보호·안전·침해 여부를 판정하지 않습니다.', 'monitor-scope-note'));

  const trend = section('조회 추이');
  renderTrendChart(trend);
  host.append(trend);

  const lower = make('div', '', 'monitor-panels');
  const historyPanel = section('조회 이력 타임라인');
  renderReadTimeline(historyPanel);
  lower.append(historyPanel);
  const recordPanel = section('로컬 보안 기록 요약');
  renderLocalSecuritySummary(recordPanel, serverMode);
  lower.append(recordPanel);
  host.append(lower);

  // `notifications`는 원격 서버의 보안 자료이며 PC의 로컬 실측이 아니다. 서버 오류를 알림 건수로 바꾸지 않는다.
  void notifications;
  return host;
}

function simpleError(container, title, error, guidance) {
  const box = make('section', '', 'student-control-dashboard');
  box.append(make('h3', title));
  appendNotice(box, `${title}을(를) 확인하지 못했습니다. ${error?.message || '오류 상세가 제공되지 않았습니다.'}`, 'error');
  box.append(make('p', guidance || '권한이 부족하면 담당자에게 확인하세요. 앱이 실행 중인지 확인한 뒤 필요한 경우 직접 다시 조회해 주세요. 이전 결과를 현재 상태로 간주하지 마세요.', 'monitor-muted'));
  container.append(box);
  return container;
}

export function createStudentView({ api, onChange } = {}) {
  pcApi = api || null;
  pcOnChange = typeof onChange === 'function' ? onChange : null;
  return {
    renderIdentity({ me, devices, sessions } = {}) {
      const container = make('div');
      const values = [
        ['사용자', me?.data?.user?.label || me?.data?.user?.id],
        ['기기', me?.data?.device?.label || me?.data?.device?.id],
        ['기기 상태', me?.data?.device?.status],
        ['등록 기기 수', Array.isArray(devices?.data) ? String(devices.data.length) : null],
        ['세션', me?.data?.session?.status || sessions?.data?.status],
      ];
      const ul = make('ul');
      values.forEach(([label, value]) => { const li = make('li', `${label}: ${value || '확인 불가'}`); ul.append(li); });
      container.append(ul);
      if (me?.status === 'error' || devices?.status === 'error' || sessions?.status === 'error') {
        appendNotice(container, '계정·기기·세션 자료를 일부 확인하지 못했습니다. 권한이 부족하면 담당자에게 문의하세요.', 'warning');
      }
      return container;
    },
    renderDecision({ status, mode, data, error, appId } = {}) {
      const container = make('div');
      container.append(make('p', `연결 상태: ${modeText(mode)}`));
      if (status === 'loading') appendNotice(container, '접속 판정을 요청 중입니다.', 'unknown');
      else if (status === 'error') appendNotice(container, `요청 실패: ${error?.message || '상세 오류 없음'}. 이는 접근 거부 판정이 아닙니다.`, 'warning');
      else if (status === 'idle') appendNotice(container, '업무 앱을 선택해 접속을 요청하세요.', 'unknown');
      else {
        const labels = { allow: '접근 허용', deny: '접근 거부', challenge: '추가 확인 필요', unknown: '확인 불가' };
        appendNotice(container, `대상 앱 ${data?.appId || appId || '확인 불가'} · 판정 ${labels[data?.decision] || '확인 불가'} · ${data?.reason || '판정 이유 없음'} · ${safeTime(data?.checkedAt)}`, stateTone(data?.decision));
      }
      return container;
    },
    renderEvents({ status, mode, data, error } = {}) {
      const container = make('div');
      container.append(make('p', `기록 출처: ${modeText(mode)} · 제공된 본인 범위의 자료만 표시합니다.`));
      if (status === 'loading') { appendNotice(container, '보안 기록을 불러오는 중입니다.', 'unknown'); return container; }
      if (status === 'error') return simpleError(container, '보안 기록', error, '권한이 부족하거나 연결이 끊긴 경우 기록을 확인할 수 없습니다. 확인되지 않은 상태를 안전으로 보지 마세요.');
      const events = listOf(data);
      if (!events.length) { appendNotice(container, '표시할 기록이 없습니다. 기록이 없다는 사실만으로 안전하다고 판단하지 않습니다.', 'unknown'); return container; }
      const list = make('ol', '', 'monitor-timeline');
      [...events].sort((a, b) => Date.parse(b.at || 0) - Date.parse(a.at || 0)).forEach(event => {
        const item = make('li'); item.dataset.state = stateTone(event.state?.access);
        item.append(make('time', safeTime(event.at)));
        item.append(make('p', `${event.kind || '기록'} · ${event.appId || '업무 앱 확인 불가'} · ${event.summary || '요약 없음'}`));
        const details = document.createElement('details');
        const summary = make('summary', '근거와 상태 자세히 보기');
        details.append(summary);
        const info = make('ul');
        [['접근', event.state?.access], ['세션', event.state?.session], ['기기', event.state?.device]].forEach(([name, value]) => info.append(make('li', `${name}: ${value || '확인 불가'}`)));
        listOf(event.evidence).forEach(row => info.append(make('li', `근거 ${row.id || '확인 불가'}: ${row.text || '설명 없음'}`)));
        listOf(event.rules).forEach(row => info.append(make('li', `규칙 ${row.id || '확인 불가'}: ${row.text || '설명 없음'}`)));
        if (listOf(event.supportedActions).length) info.append(make('li', '조치 제안이 있어도 이 화면은 자동 실행하지 않습니다.'));
        details.append(info); item.append(details); list.append(item);
      });
      container.append(list);
      return container;
    },
    renderStatus(args = {}) { return renderStatusDashboard(args); },
    renderVulnerabilities({ status, mode, data, error } = {}) {
      const container = make('div');
      container.append(make('p', `조회 출처: ${modeText(mode)} · 미조회나 오류는 취약점 없음이 아닙니다.`));
      if (status === 'idle') appendNotice(container, '아직 설치 패키지를 조회하지 않았습니다.', 'unknown');
      else if (status === 'loading') appendNotice(container, '설치 패키지와 공개 취약점 정보를 조회 중입니다.', 'unknown');
      else if (status === 'error') simpleError(container, '취약점 조회', error, '조회 실패는 취약점이 없다는 뜻이 아닙니다. 네트워크와 조회 권한을 확인하고 필요하면 직접 다시 조회하세요.');
      else {
        appendNotice(container, `조회 상태: ${data?.status || '확인 불가'} · 조회 시각 ${safeTime(data?.checkedAt)}`, data?.status === 'complete' ? 'normal' : 'unknown');
        const rows = listOf(data?.packages);
        const list = make('ul');
        rows.forEach(pkg => list.append(make('li', `${pkg.name || '패키지명 확인 불가'} ${pkg.version || '버전 확인 불가'} · ${pkg.status || '확인 불가'} · ${listOf(pkg.vulnerabilities).map(v => v.id || '항목 ID 확인 불가').join(', ') || '조회된 항목 없음'}`)));
        container.append(list);
      }
      return container;
    },
    renderAiConnection({ status, mode, data, error, checkedAt } = {}) {
      const container = make('div'); container.append(make('p', `AI 자료: ${modeText(mode)}`));
      if (status === 'idle') appendNotice(container, 'AI 연결 점검 전입니다.', 'unknown');
      else if (status === 'loading') appendNotice(container, 'AI 연결을 확인 중입니다.', 'unknown');
      else if (status === 'error') simpleError(container, 'AI 연결', error, '계정 연결과 앱 권한을 확인하세요. 모르는 오류는 임의로 원인을 단정하지 말고 담당자에게 문의하세요.');
      else appendNotice(container, `권한 확인: ${data?.audienceAuthorization || '확인 불가'} · 모델 수: ${data?.modelCount ?? '확인 불가'} · 점검 시각: ${checkedAt || data?.checkedAt || '확인 불가'}`, 'normal');
      return container;
    },
    renderExplanation({ event, explanation, checkedAt } = {}) {
      const container = make('div');
      if (!event) { appendNotice(container, '보안 기록에서 사건을 먼저 선택하세요.', 'unknown'); return container; }
      if (!explanation || explanation.status === 'idle') { appendNotice(container, `사건 ${event.id || '확인 불가'}의 설명을 아직 요청하지 않았습니다.`, 'unknown'); return container; }
      if (explanation.status === 'loading') { appendNotice(container, '사건 설명을 요청 중입니다.', 'unknown'); return container; }
      if (explanation.status === 'error') return simpleError(container, 'AI 사건 설명', explanation.error, '오류 상태의 설명은 사용하지 마세요. 기존 기록과 근거는 그대로 유지됩니다.');
      const result = explanation.data || {};
      container.append(make('h3', 'AI 설명 · 참고용'));
      container.append(make('p', result.summary || '요약 없음'));
      container.append(make('p', `사건: ${event.id || '확인 불가'} · 확인 시각: ${checkedAt || '확인 불가'}`));
      const citations = make('ul');
      listOf(result.evidenceIds).forEach(id => {
        const evidence = listOf(event.evidence).find(row => row.id === id);
        citations.append(make('li', `${id}: ${evidence?.text || '사건 근거에서 확인 불가'}`));
      });
      container.append(citations);
      container.append(make('p', '조치 제안은 자동 실행되지 않으며 사람의 확인이 필요합니다.'));
      return container;
    },
    renderAction({ status, event, actionId, target, receipt, observation, message, confirmationExpiresAt, error } = {}) {
      const container = make('div');
      container.append(make('h3', `조치 상태: ${status || '확인 불가'}`));
      const copy = {
        idle: '아직 조치를 실행하지 않았습니다.', loading: '조치 상태를 확인 중입니다.', prepared: '준비됨 · 아직 실행되지 않았습니다.',
        executing: '요청을 전달 중입니다. 결과를 확인하기 전에는 완료로 볼 수 없습니다.', pending: '접수 후 처리 중입니다. 접수는 효과 확인이 아닙니다.',
        succeeded: observation?.effectApplied === true ? '원천에서 효과가 관측되었습니다.' : '효과를 확인하지 못해 완료로 단정할 수 없습니다.',
        denied: `요청이 거절되었습니다: ${message || '이유 확인 불가'}`, failed: `요청 실패: ${message || error?.message || '상세 사유 확인 불가'}`,
        unknown: '결과를 확인할 수 없습니다. 성공이나 실패로 단정하지 말고 원천 결과를 다시 조회하세요.', expired: '확인 기한이 지났습니다. 다시 준비해야 합니다.', error: `오류: ${error?.message || '상세 오류 없음'}`,
      };
      appendNotice(container, copy[status] || `조치 결과 확인 불가 (${status || '상태 없음'}).`, status === 'succeeded' && observation?.effectApplied === true ? 'normal' : status === 'failed' || status === 'denied' || status === 'error' ? 'warning' : 'unknown');
      const list = make('ul');
      [['사건', event?.id], ['조치', actionId], ['대상', target?.id], ['요청 번호', receipt?.requestId], ['접수 번호', receipt?.receiptId], ['관측 시각', observation?.observedAt], ['확인 기한', confirmationExpiresAt]].forEach(([label, value]) => { if (value) list.append(make('li', `${label}: ${value}`)); });
      if (status === 'succeeded' && observation?.effectApplied !== true) list.append(make('li', '원천 효과 관측이 없어 성공으로 표시하지 않습니다.'));
      container.append(list);
      return container;
    },
  };
}

export default { createStudentView };

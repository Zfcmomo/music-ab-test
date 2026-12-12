/* Result transport for 3-track approval + best blind listening site.
 * Reads PAGE, BUILD, and resultData() from index.html.
 *
 * Backend configured in submission-config.json:
 *   {"mode": "obs", "bucket_url": "https://<bucket>.obs.../ab"}
 *       -> PUT JSON to ${bucket_url}/${BUILD}/${safeName(listener)}-${submission_id}.json
 */
(() => {
  const VALID_SLOTS = ['X', 'Y', 'Z'];

  const button = document.getElementById('submit-results');
  const status = document.getElementById('submit-status');
  const receiptBox = document.getElementById('submit-receipt');
  const listener = document.getElementById('listener');
  const storageKey = PAGE + ':submission:' + BUILD + ':' + location.pathname;

  let saved = null;
  let transport = null;
  let sending = false;

  try {
    saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
  } catch (e) {
    saved = null;
  }
  if (saved && saved.payload && typeof saved.payload.listener === 'string' && !listener.value) {
    listener.value = saved.payload.listener;
  }

  function remember() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(saved));
    } catch (e) {}
  }

  function makeUuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
      return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' +
        hex.slice(16, 20) + '-' + hex.slice(20);
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
      const r = (Math.random() * 16) | 0;
      return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  function transportId() {
    if (!transport) return '';
    return 'obs:' + transport.bucket_url;
  }

  function safeName(value) {
    return (value || 'anon').replace(/[^0-9A-Za-z\u4e00-\u9fa5_-]/g, '_').slice(0, 32) || 'anon';
  }

  function isGoodValid(row) {
    if (!row || !Array.isArray(row.good) || typeof row.good_none !== 'boolean') return false;
    const seen = new Set();
    for (const s of row.good) {
      if (!VALID_SLOTS.includes(s) || seen.has(s)) return false;
      seen.add(s);
    }
    if (row.good_none) {
      return row.good.length === 0;
    }
    return row.good.length > 0;
  }

  function isTrialValid(row) {
    return Boolean(
      row &&
      isGoodValid(row) &&
      VALID_SLOTS.includes(row.best)
    );
  }

  function isPayloadComplete(payload) {
    return Boolean(
      payload &&
      Array.isArray(payload.trials) &&
      payload.trials.length > 0 &&
      payload.trials.every(isTrialValid)
    );
  }

  function lockEditing(locked) {
    listener.disabled = locked;
    document.body.classList.toggle('is-submitted', locked);
    document.querySelectorAll('.choice-pill').forEach(btn => {
      btn.disabled = locked;
    });
  }

  function refresh() {
    if (saved && saved.status === 'submitted' && transport && saved.target && saved.target !== transportId()) {
      saved.status = 'pending';
      delete saved.receipt;
      remember();
    }
    const payload = resultData();
    const rows = payload.trials || [];
    const complete = isPayloadComplete(payload);
    const isSubmitted = Boolean(saved && saved.status === 'submitted');

    button.disabled = !complete || !transport || sending || isSubmitted;
    lockEditing(isSubmitted);

    if (isSubmitted) {
      const sid = (saved.receipt && saved.receipt.submission_id) ||
        (saved.payload && saved.payload.submission_id) || '';
      button.textContent = '已提交';
      status.textContent = '提交成功，感谢参与盲听测评！组织者已可收到你的结果。';
      if (receiptBox) {
        receiptBox.hidden = false;
        receiptBox.innerHTML = '提交回执编号：<code>' + sid.slice(0, 8) + '</code>' +
          ' <span class="muted">（完整 ID：' + sid + '）</span>';
        // 提交后揭晓每题的真实对应关系（由 index.html 提供）
        if (typeof window.bwsReveal === 'function') window.bwsReveal(sid);
      }
    } else {
      if (receiptBox) receiptBox.hidden = true;
      if (sending) {
        button.textContent = '正在提交…';
      } else if (!complete) {
        const doneCount = rows.filter(isTrialValid).length;
        button.textContent = '提交结果';
        status.textContent = '请先完成全部 ' + rows.length + ' 题的两项选择（当前已完成 ' +
          doneCount + ' / ' + rows.length + ' 题）。';
      } else if (!transport) {
        button.textContent = '提交结果';
      } else {
        button.textContent = saved && saved.payload ? '重试提交' : '提交结果';
        status.textContent = saved && saved.payload
          ? '上次提交尚未确认，点击「重试提交」即可补发（不会重复计数）。'
          : '全部 ' + rows.length + ' 题已完成，点击「提交结果」即可发送给组织者。';
      }
    }
  }

  document.addEventListener('click', () => { if (!sending) refresh(); });
  document.addEventListener('bws-change', () => { if (!sending) refresh(); });
  listener.addEventListener('input', () => { if (!sending) refresh(); });

  async function send(payload) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const objectUrl = transport.bucket_url + '/' + BUILD + '/' + safeName(payload.listener) +
        '-' + payload.submission_id + '.json';
      const response = await fetch(objectUrl, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload),
        signal: controller.signal,
        credentials: 'omit',
      });
      if (!response.ok) throw Error('http_' + response.status);
      return {ok: true, submission_id: payload.submission_id, object: objectUrl};
    } finally {
      clearTimeout(timer);
    }
  }

  button.addEventListener('click', async () => {
    if (sending || !transport || (saved && saved.status === 'submitted')) return;
    const current = resultData();
    if (!isPayloadComplete(current)) {
      refresh();
      return;
    }
    const submissionId = (saved && saved.payload && saved.payload.submission_id) || makeUuid();
    saved = {
      status: 'pending',
      payload: Object.assign({}, current, {
        submission_id: submissionId,
        submitted_at: new Date().toISOString(),
      }),
    };
    remember();

    sending = true;
    refresh();
    status.textContent = '正在提交，请稍候…';
    try {
      saved.receipt = await send(saved.payload);
      saved.status = 'submitted';
      saved.target = transportId();
      sending = false;
      remember();
      refresh();
    } catch (error) {
      sending = false;
      remember();
      refresh();
      status.textContent = '尚未确认提交成功（' + (error.message || 'network') +
        '）。你的选择已自动保存在当前浏览器，可换网络后点击「重试提交」，或使用下方「导出本地 JSON（备用）」发给组织者。';
    }
  });

  refresh();
  fetch('./submission-config.json', {cache: 'no-store'})
    .then(response => {
      if (!response.ok) throw Error('config_unavailable');
      return response.json();
    })
    .then(config => {
      if (config.mode === 'obs') {
        const url = new URL(config.bucket_url);
        const local = url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
        if (url.protocol !== 'https:' && !local) throw Error('invalid_endpoint');
        transport = {mode: 'obs', bucket_url: url.href.replace(/\/$/, '')};
      } else {
        throw Error('unsupported_mode');
      }
      refresh();
    })
    .catch(() => {
      status.textContent = '在线提交服务暂未就绪或网络受限。答案会自动保留在浏览器，可稍后刷新重试，或直接点击「导出本地 JSON（备用）」。';
    });
})();

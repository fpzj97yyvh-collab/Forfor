import { fetchPricesBatch, fetchTimeSeriesBatch, testApiKey } from './api.js';
import { analyzeSymbol, enrichCrossMarket } from './analyzer.js';
import { SIGNAL_LABELS, SYMBOLS } from './symbols.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];

const els = {
  scanBtn: $('#scanBtn'), stopBtn: $('#stopBtn'), settingsBtn: $('#settingsBtn'), emptySettingsBtn: $('#emptySettingsBtn'),
  settingsDialog: $('#settingsDialog'), settingsForm: $('#settingsForm'), apiKeyInput: $('#apiKeyInput'), toggleKeyBtn: $('#toggleKeyBtn'),
  planSelect: $('#planSelect'), batchSizeInput: $('#batchSizeInput'), newsRiskToggle: $('#newsRiskToggle'), testApiBtn: $('#testApiBtn'),
  settingsMessage: $('#settingsMessage'), apiStatus: $('#apiStatus'), progressPanel: $('#progressPanel'), progressTitle: $('#progressTitle'),
  progressText: $('#progressText'), progressPercent: $('#progressPercent'), progressBar: $('#progressBar'), quotaHint: $('#quotaHint'),
  cardsGrid: $('#cardsGrid'), emptyState: $('#emptyState'), searchInput: $('#searchInput'), sortSelect: $('#sortSelect'),
  buyCount: $('#buyCount'), waitCount: $('#waitCount'), sellCount: $('#sellCount'), marketScore: $('#marketScore'), analyzedCount: $('#analyzedCount'),
  bestSetup: $('#bestSetup'), avgConfidence: $('#avgConfidence'), lastUpdate: $('#lastUpdate'), detailDialog: $('#detailDialog'),
  detailBadge: $('#detailBadge'), detailTitle: $('#detailTitle'), detailBody: $('#detailBody'), closeDetailBtn: $('#closeDetailBtn'), toast: $('#toast')
};

const state = {
  results: [], filter: 'all', query: '', sort: 'confidence', scanning: false, controller: null,
  settings: loadSettings()
};

function loadSettings() {
  try {
    return {
      apiKey: localStorage.getItem('fxi_api_key') || '',
      creditsPerMinute: Number(localStorage.getItem('fxi_credits')) || 8,
      batchSize: Number(localStorage.getItem('fxi_batch_size')) || 8,
      newsRisk: localStorage.getItem('fxi_news_risk') === 'true'
    };
  } catch {
    return { apiKey: '', creditsPerMinute: 8, batchSize: 8, newsRisk: false };
  }
}

function saveSettings() {
  const credits = Number(els.planSelect.value) || 8;
  const batch = Math.max(1, Math.min(Number(els.batchSizeInput.value) || 8, credits || 8, 100));
  state.settings = {
    apiKey: els.apiKeyInput.value.trim(), creditsPerMinute: Math.max(1, credits || 8), batchSize: batch,
    newsRisk: els.newsRiskToggle.checked
  };
  localStorage.setItem('fxi_api_key', state.settings.apiKey);
  localStorage.setItem('fxi_credits', String(state.settings.creditsPerMinute));
  localStorage.setItem('fxi_batch_size', String(state.settings.batchSize));
  localStorage.setItem('fxi_news_risk', String(state.settings.newsRisk));
  syncSettingsUI();
}

function syncSettingsUI() {
  els.apiKeyInput.value = state.settings.apiKey;
  const standard = ['8', '55', '610', '1597'].includes(String(state.settings.creditsPerMinute));
  els.planSelect.value = standard ? String(state.settings.creditsPerMinute) : '8';
  els.batchSizeInput.value = String(state.settings.batchSize);
  els.newsRiskToggle.checked = state.settings.newsRisk;
  els.apiStatus.className = `status-pill ${state.settings.apiKey ? 'status-online' : 'status-offline'}`;
  els.apiStatus.innerHTML = `<i></i> ${state.settings.apiKey ? 'المفتاح محفوظ محليًا' : 'المفتاح غير مضبوط'}`;
}

function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => els.toast.classList.remove('show'), 2800);
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const id = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(id); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
  });
}

function chunks(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function updateProgress(completed, total, text) {
  const percent = Math.round(completed / total * 100);
  els.progressText.textContent = text;
  els.progressPercent.textContent = `${percent}%`;
  els.progressBar.style.width = `${percent}%`;
}

async function scanMarket() {
  if (state.scanning) return;
  if (!state.settings.apiKey) {
    openSettings();
    els.settingsMessage.textContent = 'أدخل مفتاح API ثم احفظ الإعدادات.';
    els.settingsMessage.className = 'form-message error';
    return;
  }

  state.scanning = true;
  state.controller = new AbortController();
  state.results = [];
  els.cardsGrid.innerHTML = '';
  els.emptyState.classList.add('hidden');
  els.progressPanel.classList.remove('hidden');
  els.scanBtn.disabled = true;
  els.stopBtn.classList.remove('hidden');
  els.progressTitle.textContent = 'جاري تحليل السوق…';

  const maxSymbolsPerMinute = Math.max(1, Math.floor(state.settings.creditsPerMinute / 2));
  const batchSize = Math.max(1, Math.min(state.settings.batchSize, maxSymbolsPerMinute));
  const batches = chunks(SYMBOLS, batchSize);
  els.quotaHint.textContent = `الخطة المضبوطة: ${state.settings.creditsPerMinute} رصيد/دقيقة — كل رمز يستهلك طلبًا للتاريخ وطلبًا للسعر الحالي — ${batches.length} دفعات.`;

  try {
    let completed = 0;
    for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
      const batch = batches[batchIndex];
      updateProgress(completed, SYMBOLS.length, `تحميل ${batch.map(x => x.symbol).join('، ')}`);
      const symbols = batch.map(item => item.symbol);
      let response;
      try {
        response = await fetchTimeSeriesBatch(symbols, state.settings.apiKey, { outputsize: 5000, interval: '1h', signal: state.controller.signal });
      } catch (error) {
        if (/حد أرصدة/.test(error.message) && batchIndex > 0) {
          updateProgress(completed, SYMBOLS.length, 'انتهت أرصدة الدقيقة؛ سيتم الاستئناف تلقائيًا…');
          await sleep(61_000, state.controller.signal);
          batchIndex -= 1;
          continue;
        }
        throw error;
      }

      updateProgress(completed, SYMBOLS.length, `جلب الأسعار الحالية لـ ${symbols.join('، ')}`);
      let livePrices = { data: new Map() };
      try {
        livePrices = await fetchPricesBatch(symbols, state.settings.apiKey, { signal: state.controller.signal });
      } catch (error) {
        if (/حد أرصدة/.test(error.message)) {
          updateProgress(completed, SYMBOLS.length, 'انتظار تجدد الرصيد قبل جلب السعر الحالي…');
          await sleep(61_000, state.controller.signal);
          livePrices = await fetchPricesBatch(symbols, state.settings.apiKey, { signal: state.controller.signal });
        } else {
          showToast('تعذر جلب بعض الأسعار الحالية؛ سيُستخدم آخر إغلاق 1H.');
        }
      }

      for (const info of batch) {
        const item = response.data.get(info.symbol);
        if (!item || item.error) {
          state.results.push({ ...info, error: item?.error || 'لا توجد بيانات.' });
        } else {
          try {
            const live = livePrices.data.get(info.symbol);
            state.results.push(analyzeSymbol(info, item.candles, {
              newsRisk: state.settings.newsRisk,
              currentPrice: live && !live.error ? live.price : null
            }));
          } catch (error) {
            state.results.push({ ...info, error: error.message });
          }
        }
        completed += 1;
        updateProgress(completed, SYMBOLS.length, `اكتمل تحليل ${info.symbol}`);
        render();
      }

      const more = batchIndex < batches.length - 1;
      if (more) {
        for (let remaining = 60; remaining > 0; remaining -= 1) {
          updateProgress(completed, SYMBOLS.length, `انتظار تجدد الرصيد… ${remaining} ثانية`);
          await sleep(1000, state.controller.signal);
        }
      }
    }

    state.results = enrichCrossMarket(state.results);
    render();
    els.progressTitle.textContent = 'اكتمل تحليل السوق';
    updateProgress(SYMBOLS.length, SYMBOLS.length, 'تم حساب قوة العملات والارتباطات والتوافق النهائي.');
    els.lastUpdate.textContent = new Intl.DateTimeFormat('ar-OM', { hour: '2-digit', minute: '2-digit' }).format(new Date());
    showToast('اكتمل تحليل السوق بنجاح');
  } catch (error) {
    if (error.name === 'AbortError') {
      els.progressTitle.textContent = 'تم إيقاف المسح';
      els.progressText.textContent = 'يمكنك استئنافه من البداية في أي وقت.';
    } else {
      els.progressTitle.textContent = 'تعذر إكمال التحليل';
      els.progressText.textContent = error.message;
      showToast(error.message);
      if (!state.results.length) els.emptyState.classList.remove('hidden');
    }
  } finally {
    state.scanning = false;
    els.scanBtn.disabled = false;
    els.stopBtn.classList.add('hidden');
  }
}

function signalClass(signal) { return signal === 'BUY' ? 'buy' : signal === 'SELL' ? 'sell' : 'wait'; }

function decimals(symbol, price) {
  if (symbol.startsWith('XAU')) return 2;
  if (symbol.includes('JPY')) return 3;
  if (price >= 100) return 3;
  return 5;
}

function fmtPrice(symbol, value) {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', { minimumFractionDigits: decimals(symbol, value), maximumFractionDigits: decimals(symbol, value) });
}

function filteredResults() {
  let items = [...state.results];
  if (state.filter !== 'all') items = items.filter(item => item.signal === state.filter);
  if (state.query) items = items.filter(item => `${item.symbol} ${item.name}`.toLowerCase().includes(state.query.toLowerCase()));
  if (state.sort === 'confidence') items.sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
  if (state.sort === 'symbol') items.sort((a, b) => a.symbol.localeCompare(b.symbol));
  if (state.sort === 'signal') items.sort((a, b) => (a.signal || 'ZZZ').localeCompare(b.signal || 'ZZZ'));
  return items;
}

function render() {
  const items = filteredResults();
  els.cardsGrid.innerHTML = items.map(cardTemplate).join('');
  els.emptyState.classList.toggle('hidden', state.results.length > 0 || state.scanning);
  updateStats();
  $$('.detail-btn').forEach(button => button.addEventListener('click', () => openDetail(button.dataset.symbol)));
}

function cardTemplate(item) {
  if (item.error) {
    return `<article class="asset-card error-card"><div class="card-head"><div class="symbol-group"><span class="asset-icon">!</span><div><strong>${item.symbol}</strong><small>${item.name}</small></div></div><span class="signal-badge wait">خطأ</span></div><p class="card-summary">${escapeHtml(item.error)}</p></article>`;
  }
  const cls = signalClass(item.signal);
  const trade = item.trade;
  return `<article class="asset-card ${cls}">
    <div class="card-head">
      <div class="symbol-group"><span class="asset-icon">${item.type === 'metal' ? 'Au' : item.symbol.slice(0,2)}</span><div><strong>${item.symbol}</strong><small>${item.name}</small></div></div>
      <span class="signal-badge ${cls}">${SIGNAL_LABELS[item.signal]}</span>
    </div>
    <div class="price-row"><div><strong>${fmtPrice(item.symbol, item.price)}</strong><span>السعر الحالي من Twelve Data</span></div><div class="confidence"><b>${item.confidence}%</b><small>الثقة</small></div></div>
    <div class="score-track"><span style="width:${item.confidence}%"></span></div>
    <p class="card-summary">${escapeHtml(item.summary)}</p>
    <div class="tags">${(item.tags.length ? item.tags : ['توافق محدود']).map(tag => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>
    <div class="levels">
      <div><small>الدخول</small><b>${fmtPrice(item.symbol, trade.entry)}</b></div>
      <div><small>وقف الخسارة</small><b>${fmtPrice(item.symbol, trade.stop)}</b></div>
      <div><small>الهدف 2</small><b>${fmtPrice(item.symbol, trade.target2)}</b></div>
    </div>
    <div class="card-foot"><small>${escapeHtml(item.datetime || '')} UTC</small><button class="detail-btn" data-symbol="${item.symbol}" type="button">عرض التحليل ←</button></div>
  </article>`;
}

function updateStats() {
  const valid = state.results.filter(x => !x.error);
  const buys = valid.filter(x => x.signal === 'BUY').length;
  const sells = valid.filter(x => x.signal === 'SELL').length;
  const waits = valid.filter(x => x.signal === 'WAIT').length;
  els.buyCount.textContent = buys;
  els.sellCount.textContent = sells;
  els.waitCount.textContent = waits;
  els.analyzedCount.textContent = valid.length;
  const best = [...valid].sort((a,b) => b.confidence - a.confidence)[0];
  els.bestSetup.textContent = best ? best.symbol : '—';
  els.avgConfidence.textContent = valid.length ? `${Math.round(valid.reduce((s,x) => s + x.confidence, 0) / valid.length)}%` : '—';
  const directional = valid.filter(x => x.signal !== 'WAIT');
  const marketScore = directional.length ? Math.round(directional.reduce((s,x) => s + (x.signal === 'BUY' ? x.confidence : -x.confidence), 0) / directional.length) : 0;
  els.marketScore.textContent = valid.length ? (marketScore > 8 ? `+${marketScore}` : String(marketScore)) : '—';
}

function openSettings() {
  syncSettingsUI();
  els.settingsMessage.textContent = '';
  els.settingsDialog.showModal();
}

function openDetail(symbol) {
  const item = state.results.find(x => x.symbol === symbol && !x.error);
  if (!item) return;
  const cls = signalClass(item.signal);
  els.detailBadge.className = `signal-badge ${cls}`;
  els.detailBadge.textContent = SIGNAL_LABELS[item.signal];
  els.detailTitle.textContent = `${item.symbol} — ${item.name}`;
  els.detailBody.innerHTML = detailTemplate(item);
  els.detailDialog.showModal();
}

function chartSvg(item) {
  const frame = item.frames.h1;
  const candles = frame.candles.slice(-110);
  const values = candles.flatMap(c => [c.high, c.low]);
  const min = Math.min(...values), max = Math.max(...values), range = max - min || 1;
  const width = 720, height = 220, pad = 12;
  const x = i => pad + i * (width - pad * 2) / Math.max(1, candles.length - 1);
  const y = v => height - pad - (v - min) / range * (height - pad * 2);
  const closePath = candles.map((c,i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(c.close).toFixed(1)}`).join(' ');
  const emaValues = frame.ema20.slice(-candles.length);
  const emaPath = emaValues.map((v,i) => Number.isFinite(v) ? `${i && Number.isFinite(emaValues[i-1]) ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}` : '').join(' ');
  return `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="رسم السعر آخر 110 ساعات">
    <defs><linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#5aa7ff" stop-opacity=".22"/><stop offset="1" stop-color="#5aa7ff" stop-opacity="0"/></linearGradient></defs>
    <path d="${closePath} L${x(candles.length-1)},${height-pad} L${x(0)},${height-pad} Z" fill="url(#area)"/>
    <path d="${closePath}" fill="none" stroke="#5aa7ff" stroke-width="2" vector-effect="non-scaling-stroke"/>
    <path d="${emaPath}" fill="none" stroke="#48e5c2" stroke-width="1.5" vector-effect="non-scaling-stroke" opacity=".9"/>
  </svg>`;
}

function detailTemplate(item) {
  const h1 = item.frames.h1, h4 = item.frames.h4, d1 = item.frames.d1;
  const correlations = item.correlations?.length ? item.correlations.map(c => `${c.symbol}: ${c.value.toFixed(2)}`).join('، ') : 'لا توجد بيانات كافية';
  const strength = item.currencyStrength ? `الأساس ${item.currencyStrength.base.toFixed(2)} / المقابل ${item.currencyStrength.quote.toFixed(2)}` : 'غير مطبق على الذهب';
  return `<div class="detail-hero">
    <div class="chart-wrap">${chartSvg(item)}</div>
    <div class="detail-price"><small>آخر سعر</small><strong>${fmtPrice(item.symbol, item.price)}</strong><div class="detail-score"><b>${item.confidence}%</b><span>ثقة التوافق<br>النقاط ${Number(item.score).toFixed(0)}</span></div></div>
  </div>
  <div class="detail-grid">
    <section class="analysis-box"><h3>اتجاه متعدد الأطر</h3><div class="metric-list">
      ${metric('1H', trendLabel(h1.ema.trend))}${metric('4H', trendLabel(h4.ema.trend))}${metric('1D', trendLabel(d1.ema.trend))}
    </div></section>
    <section class="analysis-box"><h3>هيكل السوق</h3><div class="metric-list">
      ${metric('هيكل 1H', structureLabel(h1.structure))}${metric('الكسر', h1.breakEvent.type === 'NONE' ? 'لا يوجد' : `${h1.breakEvent.type} ${directionLabel(h1.breakEvent.direction)}`)}${metric('إعادة الاختبار', h1.retest ? 'قريب من مستوى الكسر' : 'غير مؤكد')}
    </div></section>
    <section class="analysis-box"><h3>السيولة والمناطق</h3><div class="metric-list">
      ${metric('سحب السيولة', directionLabel(h1.sweep))}${metric('FVG', h1.fvg ? directionLabel(h1.fvg.direction) : 'لا توجد حديثة')}${metric('Order Block', h1.orderBlock ? directionLabel(h1.orderBlock.direction) : 'غير واضح')}
    </div></section>
    <section class="analysis-box"><h3>خطة الصفقة الحسابية</h3><div class="metric-list">
      ${metric('الدخول', fmtPrice(item.symbol, item.trade.entry))}${metric('وقف الخسارة', fmtPrice(item.symbol, item.trade.stop))}${metric('الهدف 1', fmtPrice(item.symbol, item.trade.target1))}${metric('الهدف 2', fmtPrice(item.symbol, item.trade.target2))}${metric('R:R', item.trade.rr ? `1:${item.trade.rr}` : 'لا توجد صفقة')}
    </div></section>
    <section class="analysis-box"><h3>مؤشرات السعر</h3><div class="metric-list">
      ${metric('EMA 20', fmtPrice(item.symbol, h1.ema.e20))}${metric('EMA 50', fmtPrice(item.symbol, h1.ema.e50))}${metric('EMA 200', fmtPrice(item.symbol, h1.ema.e200))}${metric('RSI 14', Number.isFinite(h1.rsi) ? h1.rsi.toFixed(1) : '—')}${metric('ATR %', `${h1.volatilityPct.toFixed(3)}%`)}
    </div></section>
    <section class="analysis-box"><h3>قوة العملات والارتباط</h3><p>${escapeHtml(strength)}</p><p style="margin-top:9px">الأعلى ارتباطًا: ${escapeHtml(correlations)}</p></section>
    <section class="analysis-box"><h3>حجم التداول</h3><p>${escapeHtml(item.volumeStatus)}. عند غياب الحجم الحقيقي لا يحسب الموقع Volume Profile مزيفًا، ويعتمد فقط على السعر والتذبذب.</p></section>
    <section class="analysis-box"><h3>تأكيد الشمعة</h3><p>${escapeHtml(h1.candlePattern.name)}</p></section>
    <section class="analysis-box"><h3>أسباب الإشارة</h3><ul class="reasons-list">${item.reasons.slice(0,7).map(r => `<li>${escapeHtml(r.label)} <b style="float:left">${r.points > 0 ? '+' : ''}${r.points}</b></li>`).join('')}</ul></section>
  </div>
  <div class="warning-box">تنبيه: مستويات الدخول والوقف والأهداف تقديرات حسابية مبنية على ATR والمناطق الفنية، وليست توصية مالية أو ضمانًا للربح. تجنّب الدخول وقت الأخبار القوية ما لم تكن قد قيّمت المخاطر.</div>`;
}

function metric(label, value) { return `<div class="metric-row"><span>${label}</span><b>${value}</b></div>`; }
function trendLabel(value) { return value === 'BULLISH' ? 'صاعد' : value === 'BEARISH' ? 'هابط' : 'مختلط'; }
function structureLabel(value) { return value === 'BULLISH' ? 'HH / HL صاعد' : value === 'BEARISH' ? 'LH / LL هابط' : 'تذبذب / نطاق'; }
function directionLabel(value) { return value === 'BULLISH' ? 'شرائي' : value === 'BEARISH' ? 'بيعي' : 'لا يوجد'; }
function escapeHtml(value) { return String(value ?? '').replace(/[&<>'"]/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char])); }

els.scanBtn.addEventListener('click', scanMarket);
els.stopBtn.addEventListener('click', () => state.controller?.abort());
els.settingsBtn.addEventListener('click', openSettings);
els.emptySettingsBtn.addEventListener('click', openSettings);
els.closeDetailBtn.addEventListener('click', () => els.detailDialog.close());
els.toggleKeyBtn.addEventListener('click', () => {
  const visible = els.apiKeyInput.type === 'text';
  els.apiKeyInput.type = visible ? 'password' : 'text';
  els.toggleKeyBtn.textContent = visible ? 'إظهار' : 'إخفاء';
});
els.planSelect.addEventListener('change', () => {
  els.batchSizeInput.value = String(Math.min(Number(els.planSelect.value) || 8, 100));
});
els.settingsForm.addEventListener('submit', event => {
  if (event.submitter?.value === 'cancel') return;
  event.preventDefault();
  saveSettings();
  els.settingsDialog.close();
  showToast('تم حفظ الإعدادات داخل هذا المتصفح');
});
els.testApiBtn.addEventListener('click', async () => {
  const key = els.apiKeyInput.value.trim();
  if (!key) { els.settingsMessage.textContent = 'أدخل المفتاح أولًا.'; els.settingsMessage.className = 'form-message error'; return; }
  els.testApiBtn.disabled = true;
  els.settingsMessage.textContent = 'جاري اختبار الاتصال…';
  els.settingsMessage.className = 'form-message';
  try {
    await testApiKey(key);
    els.settingsMessage.textContent = 'الاتصال ناجح ووصلت بيانات EUR/USD.';
    els.settingsMessage.className = 'form-message success';
  } catch (error) {
    els.settingsMessage.textContent = error.message;
    els.settingsMessage.className = 'form-message error';
  } finally { els.testApiBtn.disabled = false; }
});
$$('.tab').forEach(tab => tab.addEventListener('click', () => {
  $$('.tab').forEach(t => t.classList.remove('active')); tab.classList.add('active'); state.filter = tab.dataset.filter; render();
}));
els.searchInput.addEventListener('input', event => { state.query = event.target.value.trim(); render(); });
els.sortSelect.addEventListener('change', event => { state.sort = event.target.value; render(); });

syncSettingsUI();
render();
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));

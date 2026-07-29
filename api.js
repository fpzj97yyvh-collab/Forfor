const API_BASE = 'https://api.twelvedata.com';

function encodeSymbols(symbols) {
  return symbols.map(symbol => symbol.replace('/', '/')).join(',');
}

function normalizeCandle(row) {
  return {
    datetime: row.datetime,
    timestamp: new Date(`${row.datetime.replace(' ', 'T')}Z`).getTime(),
    open: Number(row.open),
    high: Number(row.high),
    low: Number(row.low),
    close: Number(row.close),
    volume: row.volume == null ? null : Number(row.volume)
  };
}

function parseSeries(payload, requestedSymbols) {
  const output = new Map();
  const isBatch = requestedSymbols.length > 1;
  for (const symbol of requestedSymbols) {
    const data = isBatch ? payload[symbol] : payload;
    if (!data || data.status === 'error' || !Array.isArray(data.values)) {
      output.set(symbol, { error: data?.message || payload?.message || 'لم تصل بيانات صالحة لهذا الرمز.' });
      continue;
    }
    const candles = data.values.map(normalizeCandle).filter(c => [c.open,c.high,c.low,c.close].every(Number.isFinite)).reverse();
    output.set(symbol, { meta: data.meta || {}, candles });
  }
  return output;
}

export async function fetchTimeSeriesBatch(symbols, apiKey, { interval = '1h', outputsize = 5000, signal, allowFallback = true } = {}) {
  if (!apiKey) throw new Error('أدخل مفتاح Twelve Data أولًا.');
  const params = new URLSearchParams({
    symbol: encodeSymbols(symbols),
    interval,
    outputsize: String(outputsize),
    timezone: 'UTC',
    format: 'JSON',
    apikey: apiKey
  });

  try {
    const response = await fetch(`${API_BASE}/time_series?${params.toString()}`, { signal, cache: 'no-store' });
    if (!response.ok) {
      if (response.status === 429) throw new Error('تم الوصول إلى حد أرصدة Twelve Data لهذه الدقيقة.');
      throw new Error(`فشل الاتصال بمزود البيانات (${response.status}).`);
    }
    const payload = await response.json();
    if (payload?.status === 'error') throw new Error(payload.message || 'رفض مزود البيانات الطلب.');
    return {
      data: parseSeries(payload, symbols),
      creditsUsed: Number(response.headers.get('api-credits-used')) || null,
      creditsLeft: Number(response.headers.get('api-credits-left')) || null
    };
  } catch (error) {
    if (error?.name === 'AbortError' || symbols.length === 1 || !allowFallback || /حد أرصدة/.test(error.message)) throw error;
    const combined = new Map();
    let used = 0;
    let left = null;
    const responses = await Promise.all(symbols.map(symbol => fetchTimeSeriesBatch([symbol], apiKey, {
      interval, outputsize, signal, allowFallback: false
    })));
    responses.forEach((response, index) => {
      combined.set(symbols[index], response.data.get(symbols[index]));
      used += response.creditsUsed || 0;
      if (response.creditsLeft != null) left = response.creditsLeft;
    });
    return { data: combined, creditsUsed: used || null, creditsLeft: left };
  }
}


function parsePrices(payload, requestedSymbols) {
  const output = new Map();
  const isBatch = requestedSymbols.length > 1;
  for (const symbol of requestedSymbols) {
    const data = isBatch ? payload[symbol] : payload;
    const value = Number(data?.price ?? data?.close ?? data);
    if (!Number.isFinite(value)) output.set(symbol, { error: data?.message || payload?.message || 'لم يصل سعر لحظي صالح.' });
    else output.set(symbol, { price: value });
  }
  return output;
}

export async function fetchPricesBatch(symbols, apiKey, { signal, allowFallback = true } = {}) {
  if (!apiKey) throw new Error('أدخل مفتاح Twelve Data أولًا.');
  const params = new URLSearchParams({ symbol: encodeSymbols(symbols), apikey: apiKey });
  try {
    const response = await fetch(`${API_BASE}/price?${params.toString()}`, { signal, cache: 'no-store' });
    if (!response.ok) {
      if (response.status === 429) throw new Error('تم الوصول إلى حد أرصدة Twelve Data لهذه الدقيقة.');
      throw new Error(`فشل جلب السعر الحالي (${response.status}).`);
    }
    const payload = await response.json();
    if (payload?.status === 'error') throw new Error(payload.message || 'رفض مزود البيانات طلب السعر.');
    return {
      data: parsePrices(payload, symbols),
      creditsUsed: Number(response.headers.get('api-credits-used')) || null,
      creditsLeft: Number(response.headers.get('api-credits-left')) || null
    };
  } catch (error) {
    if (error?.name === 'AbortError' || symbols.length === 1 || !allowFallback || /حد أرصدة/.test(error.message)) throw error;
    const combined = new Map();
    const responses = await Promise.all(symbols.map(symbol => fetchPricesBatch([symbol], apiKey, { signal, allowFallback: false })));
    responses.forEach((response, index) => combined.set(symbols[index], response.data.get(symbols[index])));
    return { data: combined, creditsUsed: null, creditsLeft: null };
  }
}

export async function testApiKey(apiKey, signal) {
  const result = await fetchTimeSeriesBatch(['EUR/USD'], apiKey, { interval: '1h', outputsize: 5, signal });
  const item = result.data.get('EUR/USD');
  if (!item || item.error || !item.candles?.length) throw new Error(item?.error || 'لم تُرجع الواجهة بيانات.');
  return item;
}

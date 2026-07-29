import { atr, clamp, ema, pearson, percentChange, rsi } from './indicators.js';

const TF_LABEL = { h1: '1H', h4: '4H', d1: '1D' };

export function aggregateCandles(candles, mode) {
  const groups = new Map();
  for (const candle of candles) {
    const d = new Date(candle.timestamp);
    let key;
    if (mode === '4h') {
      const block = Math.floor(d.getUTCHours() / 4) * 4;
      key = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}-${block}`;
    } else if (mode === '1day') {
      key = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
    } else {
      throw new Error('Unsupported aggregation mode');
    }
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, { ...candle });
    } else {
      existing.high = Math.max(existing.high, candle.high);
      existing.low = Math.min(existing.low, candle.low);
      existing.close = candle.close;
      existing.datetime = candle.datetime;
      existing.timestamp = candle.timestamp;
      if (Number.isFinite(candle.volume)) existing.volume = (existing.volume || 0) + candle.volume;
    }
  }
  return [...groups.values()].sort((a, b) => a.timestamp - b.timestamp);
}

function lastValid(values, offset = 0) {
  let seen = 0;
  for (let i = values.length - 1; i >= 0; i -= 1) {
    if (values[i] != null && Number.isFinite(values[i])) {
      if (seen === offset) return values[i];
      seen += 1;
    }
  }
  return null;
}

function detectSwings(candles, window = 3) {
  const highs = [];
  const lows = [];
  for (let i = window; i < candles.length - window; i += 1) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - window; j <= i + window; j += 1) {
      if (j === i) continue;
      if (candles[j].high >= candles[i].high) isHigh = false;
      if (candles[j].low <= candles[i].low) isLow = false;
    }
    if (isHigh) highs.push({ index: i, price: candles[i].high, timestamp: candles[i].timestamp });
    if (isLow) lows.push({ index: i, price: candles[i].low, timestamp: candles[i].timestamp });
  }
  return { highs, lows };
}

function structureFromSwings(swings) {
  const highs = swings.highs.slice(-3);
  const lows = swings.lows.slice(-3);
  const higherHighs = highs.length >= 2 && highs.at(-1).price > highs.at(-2).price;
  const higherLows = lows.length >= 2 && lows.at(-1).price > lows.at(-2).price;
  const lowerHighs = highs.length >= 2 && highs.at(-1).price < highs.at(-2).price;
  const lowerLows = lows.length >= 2 && lows.at(-1).price < lows.at(-2).price;
  if (higherHighs && higherLows) return 'BULLISH';
  if (lowerHighs && lowerLows) return 'BEARISH';
  return 'RANGE';
}

function detectBreak(candles, swings, structure) {
  const close = candles.at(-1)?.close;
  const priorHigh = swings.highs.filter(x => x.index < candles.length - 2).at(-1);
  const priorLow = swings.lows.filter(x => x.index < candles.length - 2).at(-1);
  const bullishBreak = priorHigh && close > priorHigh.price;
  const bearishBreak = priorLow && close < priorLow.price;
  if (bullishBreak) return { direction: 'BULLISH', type: structure === 'BEARISH' ? 'CHOCH' : 'BOS', level: priorHigh.price };
  if (bearishBreak) return { direction: 'BEARISH', type: structure === 'BULLISH' ? 'CHOCH' : 'BOS', level: priorLow.price };
  return { direction: 'NONE', type: 'NONE', level: null };
}

function nearestLevels(price, swings) {
  const levels = [...swings.highs, ...swings.lows].map(x => x.price).filter(Number.isFinite);
  const below = levels.filter(level => level < price).sort((a, b) => b - a)[0] ?? null;
  const above = levels.filter(level => level > price).sort((a, b) => a - b)[0] ?? null;
  return { support: below, resistance: above };
}

function detectEqualLiquidity(swings, currentAtr) {
  const tolerance = Math.max((currentAtr || 0) * 0.22, Number.EPSILON);
  const findEqual = list => {
    const recent = list.slice(-8);
    for (let i = recent.length - 1; i > 0; i -= 1) {
      for (let j = i - 1; j >= 0; j -= 1) {
        if (Math.abs(recent[i].price - recent[j].price) <= tolerance) {
          return (recent[i].price + recent[j].price) / 2;
        }
      }
    }
    return null;
  };
  return { equalHigh: findEqual(swings.highs), equalLow: findEqual(swings.lows) };
}

function detectLiquiditySweep(candles, liquidity) {
  const last = candles.at(-1);
  if (!last) return 'NONE';
  if (liquidity.equalHigh && last.high > liquidity.equalHigh && last.close < liquidity.equalHigh) return 'BEARISH';
  if (liquidity.equalLow && last.low < liquidity.equalLow && last.close > liquidity.equalLow) return 'BULLISH';
  return 'NONE';
}

function detectFVG(candles, currentAtr) {
  const minGap = (currentAtr || 0) * 0.08;
  for (let i = candles.length - 1; i >= Math.max(2, candles.length - 45); i -= 1) {
    const first = candles[i - 2];
    const third = candles[i];
    if (third.low - first.high > minGap) return { direction: 'BULLISH', low: first.high, high: third.low, index: i };
    if (first.low - third.high > minGap) return { direction: 'BEARISH', low: third.high, high: first.low, index: i };
  }
  return null;
}

function detectOrderBlock(candles, atrValues) {
  const start = Math.max(2, candles.length - 60);
  for (let i = candles.length - 2; i >= start; i -= 1) {
    const candle = candles[i];
    const next = candles[i + 1];
    const a = atrValues[i] || atrValues.at(-1) || 0;
    const nextBody = Math.abs(next.close - next.open);
    if (nextBody < a * 1.15) continue;
    if (candle.close < candle.open && next.close > next.open && next.close > candle.high) {
      return { direction: 'BULLISH', low: candle.low, high: candle.open, index: i };
    }
    if (candle.close > candle.open && next.close < next.open && next.close < candle.low) {
      return { direction: 'BEARISH', low: candle.open, high: candle.high, index: i };
    }
  }
  return null;
}

function detectSupplyDemand(candles, atrValues) {
  const lookback = candles.slice(-120);
  const offset = candles.length - lookback.length;
  let demand = null;
  let supply = null;
  for (let i = 1; i < lookback.length - 2; i += 1) {
    const c = lookback[i];
    const nextMove = lookback[i + 2].close - c.close;
    const a = atrValues[i + offset] || atrValues.at(-1) || 0;
    if (c.close < c.open && nextMove > a * 1.7) demand = { low: c.low, high: Math.max(c.open, c.close), index: i + offset };
    if (c.close > c.open && nextMove < -a * 1.7) supply = { low: Math.min(c.open, c.close), high: c.high, index: i + offset };
  }
  return { demand, supply };
}

function detectCandlePattern(candles) {
  if (candles.length < 3) return { name: 'لا يوجد', direction: 'NONE' };
  const a = candles.at(-2);
  const b = candles.at(-1);
  const bodyA = Math.abs(a.close - a.open);
  const bodyB = Math.abs(b.close - b.open);
  const rangeB = b.high - b.low || 1;
  const upperWick = b.high - Math.max(b.open, b.close);
  const lowerWick = Math.min(b.open, b.close) - b.low;
  if (a.close < a.open && b.close > b.open && b.open <= a.close && b.close >= a.open) return { name: 'ابتلاع شرائي', direction: 'BULLISH' };
  if (a.close > a.open && b.close < b.open && b.open >= a.close && b.close <= a.open) return { name: 'ابتلاع بيعي', direction: 'BEARISH' };
  if (lowerWick > bodyB * 2.4 && upperWick < bodyB && b.close > b.open) return { name: 'Pin Bar شرائي', direction: 'BULLISH' };
  if (upperWick > bodyB * 2.4 && lowerWick < bodyB && b.close < b.open) return { name: 'Pin Bar بيعي', direction: 'BEARISH' };
  if (bodyB / rangeB < 0.12) return { name: 'Doji / تردد', direction: 'NONE' };
  if (bodyB > bodyA * 1.8) return { name: b.close > b.open ? 'شمعة زخم شرائية' : 'شمعة زخم بيعية', direction: b.close > b.open ? 'BULLISH' : 'BEARISH' };
  return { name: 'بدون تأكيد قوي', direction: 'NONE' };
}

function analyzeTimeframe(candles) {
  const closes = candles.map(c => c.close);
  const ema20 = ema(closes, 20);
  const ema50 = ema(closes, 50);
  const ema200 = ema(closes, 200);
  const atr14 = atr(candles, 14);
  const rsi14 = rsi(closes, 14);
  const last = candles.at(-1);
  const e20 = lastValid(ema20);
  const e50 = lastValid(ema50);
  const e200 = lastValid(ema200);
  const e20Prev = lastValid(ema20, 5);
  const currentAtr = lastValid(atr14) || (last.high - last.low);
  const swings = detectSwings(candles, 3);
  const structure = structureFromSwings(swings);
  const breakEvent = detectBreak(candles, swings, structure);
  const levels = nearestLevels(last.close, swings);
  const liquidity = detectEqualLiquidity(swings, currentAtr);
  const sweep = detectLiquiditySweep(candles, liquidity);
  const fvg = detectFVG(candles, currentAtr);
  const orderBlock = detectOrderBlock(candles, atr14);
  const zones = detectSupplyDemand(candles, atr14);
  const candlePattern = detectCandlePattern(candles);
  const volatilityPct = currentAtr / last.close * 100;
  const emaTrend = e20 && e50 && e200
    ? (last.close > e20 && e20 > e50 && e50 > e200 ? 'BULLISH'
      : last.close < e20 && e20 < e50 && e50 < e200 ? 'BEARISH' : 'MIXED')
    : 'MIXED';
  const slope = e20 && e20Prev ? e20 - e20Prev : 0;
  const retest = breakEvent.level && Math.abs(last.close - breakEvent.level) <= currentAtr * 0.35;
  const returns = candles.slice(-90).map((c, i, arr) => i ? (c.close - arr[i - 1].close) / arr[i - 1].close : 0).slice(1);
  const volumeAvailable = candles.some(c => Number.isFinite(c.volume) && c.volume > 0);
  return {
    candles, closes, ema20, ema50, ema200, atr14, rsi14,
    price: last.close, datetime: last.datetime, currentAtr, volatilityPct,
    ema: { e20, e50, e200, trend: emaTrend, slope },
    structure, swings, breakEvent, levels, liquidity, sweep, fvg, orderBlock, zones,
    candlePattern, retest, rsi: lastValid(rsi14), returns, volumeAvailable
  };
}

function addScore(bucket, points, label, direction = 'neutral') {
  bucket.score += points;
  bucket.reasons.push({ points, label, direction });
}

function buildSignal(frames, newsRisk) {
  const result = { score: 0, reasons: [] };
  const weights = { d1: 18, h4: 15, h1: 10 };
  for (const [key, frame] of Object.entries(frames)) {
    const weight = weights[key];
    if (frame.ema.trend === 'BULLISH') addScore(result, weight, `${TF_LABEL[key]}: ترتيب EMA صاعد`, 'bullish');
    if (frame.ema.trend === 'BEARISH') addScore(result, -weight, `${TF_LABEL[key]}: ترتيب EMA هابط`, 'bearish');
    if (frame.structure === 'BULLISH') addScore(result, Math.round(weight * .65), `${TF_LABEL[key]}: قمم وقيعان صاعدة`, 'bullish');
    if (frame.structure === 'BEARISH') addScore(result, -Math.round(weight * .65), `${TF_LABEL[key]}: قمم وقيعان هابطة`, 'bearish');
  }

  const h1 = frames.h1;
  const h4 = frames.h4;
  if (h1.breakEvent.direction === 'BULLISH') addScore(result, h1.breakEvent.type === 'CHOCH' ? 14 : 10, `${h1.breakEvent.type} شرائي على 1H`, 'bullish');
  if (h1.breakEvent.direction === 'BEARISH') addScore(result, h1.breakEvent.type === 'CHOCH' ? -14 : -10, `${h1.breakEvent.type} بيعي على 1H`, 'bearish');
  if (h4.breakEvent.direction === 'BULLISH') addScore(result, 14, `${h4.breakEvent.type} شرائي على 4H`, 'bullish');
  if (h4.breakEvent.direction === 'BEARISH') addScore(result, -14, `${h4.breakEvent.type} بيعي على 4H`, 'bearish');
  if (h1.sweep === 'BULLISH') addScore(result, 9, 'سحب سيولة أسفل القيعان', 'bullish');
  if (h1.sweep === 'BEARISH') addScore(result, -9, 'سحب سيولة أعلى القمم', 'bearish');
  if (h1.candlePattern.direction === 'BULLISH') addScore(result, 7, h1.candlePattern.name, 'bullish');
  if (h1.candlePattern.direction === 'BEARISH') addScore(result, -7, h1.candlePattern.name, 'bearish');
  if (h1.fvg?.direction === 'BULLISH') addScore(result, 4, 'FVG شرائية حديثة', 'bullish');
  if (h1.fvg?.direction === 'BEARISH') addScore(result, -4, 'FVG بيعية حديثة', 'bearish');
  if (h1.orderBlock?.direction === 'BULLISH') addScore(result, 5, 'كتلة أوامر شرائية', 'bullish');
  if (h1.orderBlock?.direction === 'BEARISH') addScore(result, -5, 'كتلة أوامر بيعية', 'bearish');
  if (h1.retest && h1.breakEvent.direction === 'BULLISH') addScore(result, 7, 'إعادة اختبار كسر شرائي', 'bullish');
  if (h1.retest && h1.breakEvent.direction === 'BEARISH') addScore(result, -7, 'إعادة اختبار كسر بيعي', 'bearish');
  if (h1.rsi > 72) addScore(result, -4, 'RSI متشبع شرائيًا', 'bearish');
  if (h1.rsi < 28) addScore(result, 4, 'RSI متشبع بيعيًا', 'bullish');

  const rawScore = clamp(result.score, -100, 100);
  let signal = rawScore >= 28 ? 'BUY' : rawScore <= -28 ? 'SELL' : 'WAIT';
  let confidence = Math.round(clamp(Math.abs(rawScore) * .82 + 18, 22, 96));
  if (signal === 'WAIT') confidence = Math.round(clamp(55 - Math.abs(rawScore) * .6, 28, 58));
  if (newsRisk) {
    confidence = Math.max(20, confidence - 18);
    if (Math.abs(rawScore) < 48) signal = 'WAIT';
    result.reasons.unshift({ points: 0, label: 'فترة أخبار عالية التأثير مفعلة يدويًا', direction: 'neutral' });
  }
  return { signal, confidence, score: rawScore, reasons: result.reasons.sort((a, b) => Math.abs(b.points) - Math.abs(a.points)) };
}

function planTrade(signal, h1, livePrice = null) {
  const price = Number.isFinite(livePrice) ? livePrice : h1.price;
  const atrValue = h1.currentAtr || price * .002;
  if (signal === 'WAIT') return { entry: price, stop: null, target1: null, target2: null, rr: null };
  if (signal === 'BUY') {
    const zoneStop = h1.zones.demand?.low || h1.orderBlock?.low || h1.levels.support;
    const stop = Math.min(price - atrValue * 1.1, zoneStop ? zoneStop - atrValue * .15 : Infinity);
    const risk = Math.max(price - stop, atrValue * .7);
    return { entry: price, stop, target1: price + risk * 1.5, target2: price + risk * 2.2, rr: 2.2 };
  }
  const zoneStop = h1.zones.supply?.high || h1.orderBlock?.high || h1.levels.resistance;
  const stop = Math.max(price + atrValue * 1.1, zoneStop ? zoneStop + atrValue * .15 : -Infinity);
  const risk = Math.max(stop - price, atrValue * .7);
  return { entry: price, stop, target1: price - risk * 1.5, target2: price - risk * 2.2, rr: 2.2 };
}

function buildSummary(signal, frames) {
  const d1 = frames.d1;
  const h4 = frames.h4;
  const h1 = frames.h1;
  if (signal === 'BUY') {
    return `الميل العام صاعد؛ ${d1.structure === 'BULLISH' ? 'الهيكل اليومي داعم' : 'اليومي غير مكتمل'} و${h4.ema.trend === 'BULLISH' ? 'زخم 4H إيجابي' : '4H يحتاج تأكيدًا'}${h1.breakEvent.direction === 'BULLISH' ? ' مع كسر شرائي حديث.' : '.'}`;
  }
  if (signal === 'SELL') {
    return `الميل العام هابط؛ ${d1.structure === 'BEARISH' ? 'الهيكل اليومي داعم' : 'اليومي غير مكتمل'} و${h4.ema.trend === 'BEARISH' ? 'زخم 4H سلبي' : '4H يحتاج تأكيدًا'}${h1.breakEvent.direction === 'BEARISH' ? ' مع كسر بيعي حديث.' : '.'}`;
  }
  return `التوافق غير كافٍ حاليًا؛ الاتجاه ${d1.ema.trend === 'MIXED' ? 'مختلط' : d1.ema.trend === 'BULLISH' ? 'صاعد' : 'هابط'} بينما الهيكل أو تأكيد الدخول على 1H غير واضح.`;
}

export function analyzeSymbol(symbolInfo, h1Candles, { newsRisk = false, currentPrice = null } = {}) {
  if (!Array.isArray(h1Candles) || h1Candles.length < 250) throw new Error('البيانات التاريخية غير كافية للتحليل متعدد الأطر.');
  const frames = {
    h1: analyzeTimeframe(h1Candles),
    h4: analyzeTimeframe(aggregateCandles(h1Candles, '4h')),
    d1: analyzeTimeframe(aggregateCandles(h1Candles, '1day'))
  };
  const signalData = buildSignal(frames, newsRisk);
  const livePrice = Number.isFinite(currentPrice) ? currentPrice : frames.h1.price;
  const trade = planTrade(signalData.signal, frames.h1, livePrice);
  return {
    ...symbolInfo,
    ...signalData,
    price: livePrice,
    datetime: frames.h1.datetime,
    frames,
    trade,
    summary: buildSummary(signalData.signal, frames),
    tags: buildTags(frames),
    volumeStatus: frames.h1.volumeAvailable ? 'متاح' : 'غير متاح للفوركس من المزود',
    correlations: [],
    currencyStrength: null
  };
}

function buildTags(frames) {
  const tags = [];
  const h1 = frames.h1;
  if (h1.breakEvent.type !== 'NONE') tags.push(h1.breakEvent.type);
  if (h1.fvg) tags.push('FVG');
  if (h1.orderBlock) tags.push('Order Block');
  if (h1.sweep !== 'NONE') tags.push('Liquidity Sweep');
  if (h1.retest) tags.push('Retest');
  if (h1.candlePattern.direction !== 'NONE') tags.push(h1.candlePattern.name);
  return tags.slice(0, 5);
}

function dailyReturnMap(result) {
  const candles = result.frames.d1.candles.slice(-60);
  const map = new Map();
  for (let i = 1; i < candles.length; i += 1) {
    map.set(candles[i].datetime.slice(0, 10), (candles[i].close - candles[i - 1].close) / candles[i - 1].close);
  }
  return map;
}

function alignedReturns(a, b) {
  const ma = dailyReturnMap(a);
  const mb = dailyReturnMap(b);
  const dates = [...ma.keys()].filter(date => mb.has(date)).slice(-45);
  return [dates.map(date => ma.get(date)), dates.map(date => mb.get(date))];
}

export function enrichCrossMarket(results) {
  const valid = results.filter(r => !r.error && r.frames);
  const strengths = new Map();
  const counts = new Map();
  for (const result of valid.filter(r => r.type === 'forex')) {
    const [base, quote] = result.symbol.split('/');
    const d = result.frames.d1.candles;
    const h = result.frames.h4.candles;
    const dayMove = d.length > 6 ? percentChange(d.at(-6).close, d.at(-1).close) : 0;
    const h4Move = h.length > 7 ? percentChange(h.at(-7).close, h.at(-1).close) : 0;
    const move = dayMove * .65 + h4Move * .35;
    strengths.set(base, (strengths.get(base) || 0) + move);
    strengths.set(quote, (strengths.get(quote) || 0) - move);
    counts.set(base, (counts.get(base) || 0) + 1);
    counts.set(quote, (counts.get(quote) || 0) + 1);
  }
  for (const [currency, value] of strengths) strengths.set(currency, value / (counts.get(currency) || 1));

  for (const result of valid) {
    if (result.type === 'forex') {
      const [base, quote] = result.symbol.split('/');
      result.currencyStrength = {
        base: strengths.get(base) || 0,
        quote: strengths.get(quote) || 0,
        spread: (strengths.get(base) || 0) - (strengths.get(quote) || 0)
      };
      const strengthBoost = clamp(result.currencyStrength.spread * 2.2, -8, 8);
      result.score = clamp(result.score + strengthBoost, -100, 100);
      if (result.signal !== 'WAIT') result.confidence = Math.round(clamp(result.confidence + Math.abs(strengthBoost) * .45, 20, 97));
    }

    const correlations = [];
    for (const other of valid) {
      if (other.symbol === result.symbol) continue;
      const [a, b] = alignedReturns(result, other);
      if (a.length < 15) continue;
      correlations.push({ symbol: other.symbol, value: pearson(a, b) });
    }
    result.correlations = correlations.sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, 4);
  }
  return results;
}

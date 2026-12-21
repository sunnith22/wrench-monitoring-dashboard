
function calculateWrenchAnalytics(records, thresholdMax, thresholdMin = 4) {
  if (!records || records.length === 0) {
    return {
      totalCount: 0,
      averagePulse: 0,
      minPulse: 0,
      maxPulse: 0,
      lastPulse: 0,
      averageTorque: 0,
      averageDuration: 0,
      okCount: 0,
      ngCount: 0,
      okPercentage: 100,
      ngPercentage: 0,
      thresholdMax,
      thresholdMin,
      chartData: [],
      dailyAverages: [],
      breachCount: 0,
      status: 'NORMAL'
    };
  }

  const totalCount = records.length;
  let sumPulse = 0;
  let minPulse = Infinity;
  let maxPulse = -Infinity;
  let sumTorque = 0;
  let sumDuration = 0;
  let okCount = 0;
  let breachCount = 0;
  const dailyBuckets = {};
  const chartData = new Array(totalCount);

  for (let idx = 0; idx < totalCount; idx++) {
    const rec = records[idx];
    const pulse = rec.pulse_count || 0;
    const torque = rec.torque || 0;
    const duration = rec.tightening_time || 0;

    sumPulse += pulse;
    if (pulse < minPulse) minPulse = pulse;
    if (pulse > maxPulse) maxPulse = pulse;
    sumTorque += torque;
    sumDuration += duration;
    if (rec.judgement === 'OK') okCount++;

    const isBreach = pulse > thresholdMax || pulse < thresholdMin;
    if (isBreach) breachCount++;

    const ts = String(rec.timestamp || '');
    const [datePart, timePart] = ts.includes(' ') ? ts.split(' ') : ['', ts];
    const dateTimeLabel = datePart ? `${datePart.slice(5)} ${timePart}` : timePart;

    chartData[idx] = {
      index: idx + 1,
      timestamp: ts,
      date: datePart,
      time: timePart,
      date_time_label: dateTimeLabel,
      engine_number: rec.engine_number,
      pulse_count: pulse,
      torque,
      angle: rec.angle,
      tightening_time: duration,
      judgement: rec.judgement,
      is_breach: isBreach
    };

    const dateKey = datePart || 'Today';
    let b = dailyBuckets[dateKey];
    if (!b) {
      b = { date: dateKey, totalPulses: 0, count: 0, okCount: 0, ngCount: 0 };
      dailyBuckets[dateKey] = b;
    }
    b.totalPulses += pulse;
    b.count += 1;
    if (rec.judgement === 'OK') b.okCount += 1;
    else b.ngCount += 1;
  }

  const averagePulse = Number((sumPulse / totalCount).toFixed(1));
  const lastPulse = records[totalCount - 1].pulse_count || 0;
  const averageTorque = Number((sumTorque / totalCount).toFixed(2));
  const averageDuration = Number((sumDuration / totalCount).toFixed(2));
  const ngCount = totalCount - okCount;
  const okPercentage = Number(((okCount / totalCount) * 100).toFixed(1));
  const ngPercentage = Number(((ngCount / totalCount) * 100).toFixed(1));

  const dailyAverages = Object.values(dailyBuckets).map(b => ({
    date: b.date,
    average_pulse: Number((b.totalPulses / b.count).toFixed(1)),
    operations_count: b.count,
    ok_count: b.okCount,
    ng_count: b.ngCount
  }));

  let status = 'NORMAL';
  if (breachCount > 0 || lastPulse > thresholdMax || lastPulse < thresholdMin) {
    status = 'CRITICAL';
  } else if (lastPulse >= thresholdMax - 2) {
    status = 'WARNING';
  }

  return {
    totalCount,
    averagePulse,
    minPulse,
    maxPulse,
    lastPulse,
    averageTorque,
    averageDuration,
    okCount,
    ngCount,
    okPercentage,
    ngPercentage,
    thresholdMax,
    thresholdMin,
    warningThreshold: Math.max(1, thresholdMax - 3),
    chartData,
    dailyAverages,
    breachCount,
    status
  };
}

module.exports = {
  calculateWrenchAnalytics
};

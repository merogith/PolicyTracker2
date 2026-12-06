export function indexedSeries(values, years, baselineYear) {
  const baseline = values[years.indexOf(baselineYear)];
  return values.map((value, i) => baseline > 0 && years[i] >= baselineYear && Number.isFinite(value)
    ? value / baseline * 100 : null);
}

export function regionalSeries(series, aggregation) {
  const complete = series.filter((values) => values.length && values.every(Number.isFinite));
  const values = (series[0] ?? []).map((_, i) => {
    if (!complete.length) return null;
    const total = complete.reduce((sum, row) => sum + row[i], 0);
    return aggregation === "mean" ? total / complete.length : total;
  });
  return { values, coverage: complete.length };
}

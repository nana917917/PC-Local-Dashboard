'use strict';

const { aggregatedExpression, hasTable, periodSecondsExpression, tableColumns, wattsExpression } = require('./db');
const { adjustedWattsExpression } = require('./aggregate');

function oneSecondStatistics(db, bounds, config, { lowLoadOnly = false } = {}) {
  const empty = { samples: 0, medianWatts: null, p95Watts: null, p10Watts: null };
  if (!hasTable(db, 'timestamp') || !hasTable(db, 'total_data')) return empty;
  const watts = wattsExpression(db, 'total_data');
  if (!watts) return empty;
  let joins = '';
  if (lowLoadOnly) {
    for (const table of ['cpu_data', 'gpu_data']) {
      if (!tableColumns(db, table).has('usage_percent')) return empty;
      joins += ` JOIN (SELECT DISTINCT m.timestamp_id FROM timestamp s JOIN ${table} m ON m.timestamp_id=s.id
        WHERE s.timestamp >= $start AND s.timestamp < $end AND m.usage_percent BETWEEN 0 AND 15) ${table}
        ON ${table}.timestamp_id=t.id`;
    }
  }
  const adjusted = adjustedWattsExpression(watts, config, bounds);
  const row = db.prepare(`WITH values_w AS (
    SELECT ${adjusted} AS watts
    FROM timestamp t JOIN total_data d ON d.timestamp_id=t.id ${joins}
    WHERE t.timestamp >= $start AND t.timestamp < $end AND ${watts} IS NOT NULL
      AND ${periodSecondsExpression(db)} = 1 AND NOT (${aggregatedExpression(db)}) ${lowLoadOnly ? `AND ${watts} > 0` : ''}
  ), ranked AS (
    SELECT watts, ROW_NUMBER() OVER (ORDER BY watts) AS rank, COUNT(*) OVER () AS n FROM values_w
  )
  SELECT COUNT(*) AS samples,
    MIN(CASE WHEN rank >= n * 0.10 THEN watts END) AS p10Watts,
    MIN(CASE WHEN rank >= n * 0.50 THEN watts END) AS medianWatts,
    MIN(CASE WHEN rank >= n * 0.95 THEN watts END) AS p95Watts
  FROM ranked`).get({ $start: bounds.start, $end: bounds.end });
  return { ...row };
}

function idleReference(db, config, end = Date.now()) {
  const bounds = { start: end - 86400000, end };
  const result = oneSecondStatistics(db, bounds, config, { lowLoadOnly: true });
  if (result.samples < 1800) return { ...bounds, samples: result.samples, referenceWatts: null, suggestedWatts: null };
  const referenceWatts = result.p10Watts;
  const suggested = Math.max(10, Math.ceil((referenceWatts + Math.max(5, referenceWatts * .1)) / 5) * 5);
  return { ...bounds, samples: result.samples, referenceWatts, suggestedWatts: suggested <= 300 ? suggested : null };
}

module.exports = { oneSecondStatistics, idleReference };

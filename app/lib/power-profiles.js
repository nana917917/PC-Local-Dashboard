'use strict';

const HOUR_MS = 3600000;
const FIELDS = ['electricityRate', 'sensorFactor', 'wallCalibration', 'baseWatts', 'monitorWatts', 'offPeakFrom', 'offPeakTo', 'offPeakRate'];

function terms(config) {
  return Object.fromEntries(FIELDS.map((key) => [key, config[key] ?? null]));
}

function advanceProfiles(current, next, now = Date.now()) {
  const profiles = current.powerProfiles || [];
  if (FIELDS.every((key) => (current[key] ?? null) === (next[key] ?? null))) return profiles;
  const effectiveAt = Math.floor(now / HOUR_MS) * HOUR_MS + HOUR_MS;
  const applied = profiles.length ? profiles.filter((profile) => profile.effectiveAt < effectiveAt) : [{ effectiveAt: 0, ...terms(current) }];
  return [...applied, { effectiveAt, offsetMinutes: -new Date(effectiveAt).getTimezoneOffset(), ...terms(next) }];
}

function profileAt(config, timestamp) {
  return config.powerProfiles?.findLast((profile) => profile.effectiveAt <= timestamp) || config;
}

function hasOffPeak(profile) {
  return Number.isInteger(profile.offPeakFrom) && Number.isInteger(profile.offPeakTo)
    && profile.offPeakFrom !== profile.offPeakTo && Number.isFinite(profile.offPeakRate);
}

function rateAt(config, timestamp) {
  const profile = profileAt(config, timestamp);
  const hour = Number.isInteger(profile.offsetMinutes)
    ? new Date(timestamp + profile.offsetMinutes * 60000).getUTCHours() : new Date(timestamp).getHours();
  const { offPeakFrom: from, offPeakTo: to } = profile;
  return hasOffPeak(profile) && (from < to ? hour >= from && hour < to : hour >= from || hour < to)
    ? profile.offPeakRate : profile.electricityRate;
}

function sqlPowerTerms(config, { start = 0, end = Infinity } = {}) {
  const initial = profileAt(config, start);
  const changes = (config.powerProfiles || []).filter(({ effectiveAt }) => effectiveAt > start && effectiveAt <= end);
  const expression = (calculate) => {
    const fallback = calculate(initial);
    if (!changes.length) return String(fallback);
    return `(CASE ${changes.slice().reverse().map((profile) => `WHEN t.timestamp >= ${profile.effectiveAt} THEN ${calculate(profile)}`).join(' ')} ELSE ${fallback} END)`;
  };
  return {
    scale: expression((p) => (Number(p.sensorFactor) || 1) * (Number(p.wallCalibration) || 1)),
    base: expression((p) => Number(p.baseWatts) || 0),
    monitor: expression((p) => Number(p.monitorWatts) || 0),
    rate: expression((p) => {
      const standard = Number(p.electricityRate) || 0;
      if (!hasOffPeak(p)) return standard;
      const { offPeakFrom: from, offPeakTo: to } = p;
      const localHour = Number.isInteger(p.offsetMinutes)
        ? `CAST(strftime('%H', t.timestamp / 1000 + ${p.offsetMinutes * 60}, 'unixepoch') AS INTEGER)`
        : "CAST(strftime('%H', t.timestamp / 1000, 'unixepoch', 'localtime') AS INTEGER)";
      return `(CASE WHEN (${localHour} >= ${from} ${from < to ? 'AND' : 'OR'} ${localHour} < ${to}) THEN ${p.offPeakRate} ELSE ${standard} END)`;
    }),
  };
}

module.exports = { HOUR_MS, terms, advanceProfiles, profileAt, rateAt, sqlPowerTerms };

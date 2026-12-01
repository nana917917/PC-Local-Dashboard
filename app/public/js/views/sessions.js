// セッション画面: 起動していた区間ごとに、時間・電力・料金・主なアプリを確認する。

import { getJson } from '../api.js';
import { dateTime, duration, energy, escapeHtml, integer, money, watts } from '../format.js';

const byId = (id) => document.getElementById(id);

export function createSessionsView(state) {
  const reference = byId('idleReferenceButton');
  reference.addEventListener('click', async () => {
    const host = byId('idleReferenceResult');
    reference.disabled = true;
    host.textContent = '集計中…';
    try {
      const data = await getJson('/api/idle-reference');
      host.textContent = data.suggestedWatts == null
        ? `基準を推定できません。直近24時間に低負荷のCPU・GPU記録が30分以上必要です（該当 ${duration(data.samples)}）。`
        : `低負荷の基準候補 ${watts(data.referenceWatts)} W · しきい値の目安 ${data.suggestedWatts} W。設定で変更できます。`;
    } catch (error) {
      host.textContent = error.name === 'AbortError' ? '' : error.message;
    } finally { reference.disabled = false; }
  });
  let applications = [];
  const search = byId('activitySearch');
  search.addEventListener('input', renderApplications);

  async function load() {
    if (!state.sessions) {
      byId('sessionNote').textContent = 'セッションを読み込んでいます…';
      byId('sessionRows').innerHTML = '<tr><td colspan="11" class="muted">読み込み中…</td></tr>';
    }
    const days = state.sessionDays;
    const data = await getJson('/api/sessions', { days });
    if (state.view !== 'sessions' || state.sessionDays !== days) return;
    state.sessions = data;
    render(state.sessions);
  }

  function render(data) {
    const sessions = data.sessions || [];
    byId('sessionNote').textContent = [data.note, data.resolutionNote].filter(Boolean).join(' ');
    byId('sessionTableSummary').textContent = `${integer(sessions.length)}件（直近${data.days}日）`;

    byId('sessionRows').innerHTML = sessions.length ? sessions.map((session) => '<tr>'
      + `<td>${dateTime(session.start)}</td>`
      + `<td>${dateTime(session.end)}</td>`
      + `<td>${duration(session.durationSeconds)}</td>`
      + `<td>${duration(session.activeSeconds)}</td>`
      + `<td>${watts(session.averageWatts)} W</td>`
      + `<td>${watts(session.maxWatts)} W</td>`
      + `<td>${Number(session.kwh || 0).toFixed(4)}</td>`
      + `<td>${money(session.cost)}円</td>`
      + `<td class="app-name" title="${escapeHtml(session.topApp || '')}">${session.topApp ? escapeHtml(session.topApp) : '未分類'}</td>`
      + `<td>${duration(session.idleSeconds)}</td>`
      + `<td>${session.status === 'recording' ? '記録中' : '終了'}</td>`
      + '</tr>').join('') : '<tr><td colspan="11" class="muted">この期間にセッションを特定できる1秒記録がありません。</td></tr>';
  }

  function renderApplications() {
    const labels = { game: 'ゲーム', browser: 'ブラウザー', dev: '開発', work: '作業', video: '動画・音楽', system: '常駐・ランチャー', file: 'ファイル', communication: '連絡', other: 'その他' };
    const query = search.value.trim().toLowerCase();
    byId('activityApps').innerHTML = applications.filter((app) => app.name.toLowerCase().includes(query))
      .map((app) => `<tr><td><span class="activity-app-name" title="${escapeHtml(app.name)}">${escapeHtml(app.name)}</span></td><td>${labels[app.category] || 'その他'}</td><td>${duration(app.seconds)}</td><td>${watts(app.averageWatts)} W</td><td>${watts(app.maxWatts)} W</td><td>${Number(app.kwh || 0).toFixed(3)}</td><td>${money(app.cost)}円</td></tr>`)
      .join('') || '<tr><td colspan="7">該当するアプリ記録がありません。</td></tr>';
  }

  function renderActivity(data) {
    const today = data.today || {};
    const month = data.month || {};
    const selected = data.summary || {};
    byId('activitySummary').innerHTML = [
      ['今日の記録時間', today.seconds ? duration(today.seconds) : '記録なし'],
      [`今日の低負荷（${watts(data.idleThresholdWatts)} W以下）`, today.seconds ? duration(today.idleSeconds) : '—'],
      ['今日の最低電力', today.minWatts == null ? '—' : `${watts(today.minWatts)} W`],
      ['今月の低負荷', month.seconds ? `${duration(month.idleSeconds)} / 約${money(month.idleCost)}円` : '—'],
      ['選択期間の低負荷電力量', selected.seconds ? energy(selected.idleKwh) : '—'],
      ['通常 / 低負荷の平均', `${watts(selected.normalAverageWatts)} / ${watts(selected.idleAverageWatts)} W`],
    ].map(([label, value]) => `<div><span>${label}</span><strong>${value}</strong></div>`).join('');
    byId('idleSavings').textContent = month.idleAverageWatts != null
      ? `低負荷の時間を毎日1時間、30日減らした場合の試算は約${money(month.idleAverageWatts / 1000 * 30 * (state.config?.electricityRate || 0))}円です。`
      : '低負荷のしきい値は設定画面で変更できます。';
    byId('activityNote').textContent = data.privacyHidden ? 'アプリ名はPC側のプライバシー設定により非表示です。' : data.note || '';
    applications = data.applications || [];
    search.disabled = Boolean(data.privacyHidden);
    renderApplications();
    byId('gameSessions').innerHTML = (data.games || []).map((game) => `<tr><td class="app-name">${escapeHtml(game.name)}</td><td>${dateTime(game.start, { short: true })}</td><td>${dateTime(game.end, { short: true })}</td><td>${duration(game.seconds)}</td><td>${watts(game.averageWatts)} W</td><td>約${money(game.cost)}円</td></tr>`)
      .join('') || `<tr><td colspan="6">${data.privacyHidden ? '閲覧時のアプリ名は非表示です。' : '該当するゲーム履歴がありません。'}</td></tr>`;
    const names = { gap: '記録なし', idle: '低負荷（推定）', high: '高負荷（200W以上）', recording: '電力記録あり' };
    byId('activityTimeline').innerHTML = (data.timeline || []).map((item) => `<div class="timeline-row ${item.kind}"><time>${dateTime(item.start, { short: true })}</time><strong>${names[item.kind]}</strong><span>〜${dateTime(item.end, { timeOnly: true })} · ${duration(item.seconds)}</span></div>`).join('') || '<p class="muted">細かな時間記録がありません。1時間平均からイベントは生成しません。</p>';
  }

  return { load, render, renderActivity };
}

// セッション画面: 起動していた区間ごとに、時間・電力・料金・主なアプリを確認する。

import { getJson } from '../api.js';
import { dateTime, duration, energy, escapeHtml, integer, money, percent, watts } from '../format.js';

const byId = (id) => document.getElementById(id);

export function createSessionsView(state) {
  async function load() {
    if (!state.sessions) {
      byId('sessionNote').textContent = 'セッションを読み込んでいます…';
      byId('sessionRows').innerHTML = '<tr><td colspan="10" class="muted">読み込み中…</td></tr>';
    }
    state.sessions = await getJson('/api/sessions', { days: state.sessionDays });
    render(state.sessions);
  }

  function render(data) {
    const sessions = data.sessions || [];
    byId('sessionNote').textContent = [data.note, data.resolutionNote].filter(Boolean).join(' ');
    byId('sessionTableSummary').textContent = `${integer(sessions.length)}件（直近${data.days}日）`;

    byId('sessionCards').innerHTML = sessions.slice(0, 6).map((session) => {
      const apps = (session.topApps || []).slice(0, 3);
      return '<article class="session-card">'
        + `<h3>${dateTime(session.start, { short: true })} 〜 ${dateTime(session.end, { timeOnly: true })}</h3>`
        + `<p class="session-meta">${duration(session.durationSeconds)}・${session.status === 'recording' ? '記録中' : '終了'}</p>`
        + '<dl>'
        + `<div><dt>平均 / 最大</dt><dd>${watts(session.averageWatts)} / ${watts(session.maxWatts)} W</dd></div>`
        + `<div><dt>推定料金</dt><dd>約${money(session.cost)}円</dd></div>`
        + `<div><dt>電力量</dt><dd>${energy(session.kwh)}</dd></div>`
        + `<div><dt>アイドル時間</dt><dd>${duration(session.idleSeconds)}（${percent(session.activeRatio, 0)}が記録時間）</dd></div>`
        + `<div><dt>主なアプリ（推定）</dt><dd>${apps.length ? escapeHtml(apps.map((app) => app.name).join(', ')) : '未分類'}</dd></div>`
        + '</dl></article>';
    }).join('') || '<p class="muted">この期間に1秒記録から復元できるセッションはありません。</p>';

    byId('sessionRows').innerHTML = sessions.length ? sessions.map((session) => '<tr>'
      + `<td>${dateTime(session.start)}</td>`
      + `<td>${dateTime(session.end)}</td>`
      + `<td>${duration(session.durationSeconds)}</td>`
      + `<td>${watts(session.averageWatts)} W</td>`
      + `<td>${watts(session.maxWatts)} W</td>`
      + `<td>${Number(session.kwh || 0).toFixed(4)}</td>`
      + `<td>${money(session.cost)}円</td>`
      + `<td class="app-name" title="${escapeHtml(session.topApp || '')}">${session.topApp ? escapeHtml(session.topApp) : '未分類'}</td>`
      + `<td>${duration(session.idleSeconds)}</td>`
      + `<td>${session.status === 'recording' ? '記録中' : '終了'}</td>`
      + '</tr>').join('') : '<tr><td colspan="10" class="muted">セッションが見つかりません。1時間平均しかない期間は表示できません。</td></tr>';
  }

  function renderActivity(data) {
    const today = data.today || {};
    const month = data.month || {};
    const selected = data.summary || {};
    byId('activitySummary').innerHTML = [
      ['今日の記録時間', duration(today.seconds || 0)],
      ['今日の低負荷', duration(today.idleSeconds || 0)],
      ['低負荷中の推定料金', `約${money(today.idleCost || 0)}円`],
      ['今月の低負荷', `${duration(month.idleSeconds || 0)} / 約${money(month.idleCost || 0)}円`],
      ['選択期間の低負荷', energy(selected.idleKwh || 0)],
      ['通常 / 低負荷の平均', `${watts(selected.normalAverageWatts)} / ${watts(selected.idleAverageWatts)} W`],
    ].map(([label, value]) => `<div><span>${label}</span><strong>${value}</strong></div>`).join('');
    byId('idleSavings').textContent = month.idleAverageWatts != null
      ? `試算: 低負荷時の平均 ${watts(month.idleAverageWatts)} Wで、1日1時間を30日減らすと約${money(month.idleAverageWatts / 1000 * 30 * (state.config?.electricityRate || 0))}円。スリープや入力なしの時間を検出した結果ではありません。`
      : '低負荷の記録が増えると節約の目安を試算できます。';
    byId('activityNote').textContent = data.privacyHidden ? 'アプリ名はPC側のプライバシー設定により非表示です。' : data.note || '';
    const labels = { game: 'ゲーム', browser: 'ブラウザー', dev: '開発', work: '作業', video: '動画・音楽', system: 'Windows', file: 'ファイル', communication: '連絡', other: 'その他' };
    byId('activityApps').innerHTML = (data.applications || []).map((app) => `<tr><td><span class="activity-app-name" title="${escapeHtml(app.name)}">${escapeHtml(app.name)}</span></td><td>${labels[app.category] || 'その他'}</td><td>${duration(app.seconds)}</td><td>${watts(app.averageWatts)} W</td><td>${watts(app.maxWatts)} W</td><td>${Number(app.kwh || 0).toFixed(3)}</td><td>${money(app.cost)}円</td></tr>`).join('') || '<tr><td colspan="7">表示できるアプリ記録がありません。</td></tr>';
    byId('gameSessions').innerHTML = (data.games || []).slice(0, 6).map((game) => `<article class="session-card"><h3>${escapeHtml(game.name)}</h3><p class="session-meta">${dateTime(game.start, { short: true })} 〜 ${dateTime(game.end, { timeOnly: true })}</p><dl><div><dt>確認時間</dt><dd>${duration(game.seconds)}</dd></div><div><dt>平均 / 最大PC電力</dt><dd>${watts(game.averageWatts)} / ${watts(game.maxWatts)} W</dd></div><div><dt>PC全体の推定料金</dt><dd>約${money(game.cost)}円</dd></div></dl><p class="chart-note">プロセス記録に基づく区間。ランチャー・バックグラウンド動作を含む場合があります。</p></article>`).join('') || '<p class="muted">ゲームに分類されたプロセス記録はありません。アプリ名を非表示にしている場合も表示されません。</p>';
    const names = { gap: '記録なし', idle: '低負荷（推定）', high: '高負荷（200W以上）', recording: '電力記録あり' };
    byId('activityTimeline').innerHTML = (data.timeline || []).map((item) => `<div class="timeline-row ${item.kind}"><time>${dateTime(item.start, { short: true })}</time><strong>${names[item.kind]}</strong><span>〜${dateTime(item.end, { timeOnly: true })} · ${duration(item.seconds)}</span></div>`).join('') || '<p class="muted">細かな時間記録がありません。1時間平均からイベントは生成しません。</p>';
  }

  return { load, render, renderActivity };
}

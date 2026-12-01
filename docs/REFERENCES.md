# 参考にした情報源と、採用しなかった点

## v0.14.0-rc.3

- セッション単位の入力時刻とロック状態を使用し、前面の実行ファイル名を短い区間にまとめる。WattSealの動作履歴、操作状態、電力による低負荷を別の指標として表示する。 [Windows GetLastInputInfo](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getlastinputinfo) ・ [WTSのセッション情報](https://learn.microsoft.com/en-us/windows/win32/api/wtsapi32/ne-wtsapi32-wts_info_class)
- 時系列の状態を帯で表示し、従来の電力・CPU・GPUグラフと同じ時刻へ移動できるようにした。 [Grafana State timeline](https://grafana.com/docs/grafana/latest/visualizations/panels-visualizations/visualizations/state-timeline/)
- WindowsのWi-Fi情報にはOSの権限制約がある。Windowsが返す接続品質だけを採用し、取得不能な場所では欠損とする。 [Windows WLAN APIの権限制約](https://learn.microsoft.com/en-us/windows/win32/api/wlanapi/nf-wlanapi-wlanqueryinterface)

## v0.14.0-rc.2

- Windowsの画面幅に応じたナビゲーションと、Grafanaの分析画面内の期間指定を参考に、デスクトップは左ナビ、スマホは下ナビとした。分析の期間とカーソルは分析画面の中に配置した。 [Windows NavigationView](https://learn.microsoft.com/en-us/windows/apps/develop/ui/controls/navigationview) ・ [Grafanaの期間指定](https://grafana.com/docs/grafana/latest/visualizations/dashboards/use-dashboards/)
- 物理ドライブの信頼性指標にはWindows標準のカウンターを使う。返る項目は接続方式とドライバーに依存するため、補完せず表示する。 [Get-StorageReliabilityCounter](https://learn.microsoft.com/en-us/powershell/module/storage/get-storagereliabilitycounter?view=windowsserver2025-ps)
- 前面・離席の次工程では、対話セッションに限定される `GetLastInputInfo` とセッションのロック通知を別々に扱う。WattSealのプロセス記録・電力ベースの低負荷と混同せず、設定で許可したPCだけで取得する。 [GetLastInputInfoのセッション制約](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getlastinputinfo)

## v0.14.0-rc.1 の調査と今後の開発

| 目的 | 調査結果と実装方針 |
| --- | --- |
| 電力と料金 | Home Assistantの期間別積算を参考に、今回の2期間比較は現在の単価・補正を共通で使う。単価履歴・時間帯別単価を追加するときは、過去の推定料金と現行料金で再計算した比較値を区別し、日付・時刻で単価を適用する。壁計測は時刻とWhを取り込む任意校正の候補。 [Home Assistant](https://www.home-assistant.io/docs/energy/) ・ [利用者の料金ダッシュボード例](https://www.reddit.com/r/OctopusEnergy/comments/1kc7jou/electricity_consumption_dashboard/) |
| 分析と比較 | Grafanaの共通カーソルとイベント注釈を参考にした。次の段階では、変更内容を手動で記録して2期間比較から呼び出せるようにし、温度・遅延・メモリの基準値も比較できる保存方法を検証する。 [Grafanaの注釈](https://grafana.com/docs/grafana/latest/visualizations/panels-visualizations/visualizations/annotations/) |
| PCセンサー | Windows標準カウンターはセットアップを増やさず利用できる。NVIDIAのファン%は指令値。LibreHardwareMonitorはセンサー種類が多い一方、GPUの省電力状態に干渉した事例やドライバー再起動時の問題報告がある。CPU温度・実回転数の候補として、利用者が既に導入しているプロバイダーからの任意読み取りを検討する。同梱する場合はMPL 2.0の条件を確認する。HWiNFOは構成・温度の照合に使える。 [Microsoftのカウンター資料](https://learn.microsoft.com/fil-ph/windows/win32/perfctrs/using-the-perflib-functions-to-consume-counter-data) ・ [NVIDIA](https://docs.nvidia.com/deploy/nvidia-smi/) ・ [LHMの負荷報告](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/issues/1653) ・ [ドライバー再起動の報告](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/issues/2249) ・ [HWiNFO](https://www.hwinfo.com/) |
| アプリとゲーム | ActivityWatchの入力による離席判定では、コントローラー操作中が離席になるという報告がある。今回はプロセス確認時間を明示した。前面アプリと無操作時間は任意設定とし、入力・タイトルなしで取り得る範囲から検証する。FPSとフレームタイムはPresentMon/CapFrameXの手動キャプチャが候補。MSI AfterburnerはGPUオーバーレイ・調整の参考。 [ActivityWatchの報告](https://github.com/ActivityWatch/activitywatch/issues/1215) ・ [PresentMon](https://github.com/GameTechDev/PresentMon) ・ [CapFrameX](https://github.com/CXWorld/CapFrameX) ・ [MSI Afterburner](https://www.msi.com/Landing/afterburner/graphics-cards) |
| 通信 | PingPlotterの短い区間を掘り下げる操作とGlassWireの履歴を参考にした。今回のPingはボタンで実行する。次の段階はWi-Fi指標と接続イベントの取得可否を確認し、必要な場合だけ短期診断を記録する。 [PingPlotterマニュアル](https://mail.pingplotter.com/files/pdf/pingplotter_v5manual.pdf) ・ [GlassWire](https://www.glasswire.com/) |
| ストレージ | WizTreeのMFTベースの高速検索、TreeSizeの一覧とツリー表示、CrystalDiskInfoの健康・温度表示を参考にした。まず現在の空き容量とスキャン時点の状態を分離。空き容量の履歴・SMARTの取得は、物理ディスクとマウントの対応を確認してから追加する。ファイル内容に触れないことをクラウドのオンライン専用ファイルでも検証する。 [WizTree](https://diskanalyzer.com/) ・ [TreeSize](https://www.jam-software.com/treesize) ・ [CrystalDiskInfo](https://crystalmark.info/en/software/crystaldiskinfo/) |

次の実装順は、単価・校正の履歴、変更実験の保存とイベント注釈、任意の前面アプリ・離席、温度・通信・ストレージの長期記録。持続的な保存項目には取得間隔と保持期間を決め、候補ごとにCPU・ディスク負荷を測る。

## v0.12 の調査

この文書は、PC Local Dashboard v0.12 の設計で参考にした外部情報源をまとめたものです。

- 参照日: 2026-09-12（同日に各URLへ接続できることを確認。HTTP 200）
- コードや画像は一切コピーしていません。参考にしたのは「考え方」と「画面の構成」だけです。
- 外部ライブラリは追加していません（画面は自作のCanvas描画、サーバーはNode.js標準機能のみ）。

## 1. Home Assistant（エネルギー管理）

- URL: https://www.home-assistant.io/docs/energy/
- サイト名: Home Assistant（公式ドキュメント「Home energy management」）
- 参考にした点:
  - 日・週・月・年といった期間の集計を最初から用意する考え方
  - 「累積（ずっと積み上がった値）」と「期間内の消費量」を切り替えて見る考え方
  - データが足りない期間は比較結果を出さない、という慎重な扱い
- 採用しなかった点: 家庭内の多数の機器をまとめるダッシュボード編集機能（このツールの目的から外れるため）
- ライセンス上の注意: ドキュメントの文章・画像は転載していません。

- URL: https://www.home-assistant.io/integrations/utility_meter/
- サイト名: Home Assistant（公式ドキュメント「Utility Meter」）
- 参考にした点: 期間ごとに区切って積算する考え方（今回の「期間ごとの料金・電力量」に対応）
- 採用しなかった点: 自動リセットや複数メーターの一括管理（PC1台の記録には不要）

## 2. Grafana（時系列グラフの見せ方）

- URL: https://grafana.com/docs/grafana/latest/panels-visualizations/visualizations/time-series/
- サイト名: Grafana Labs（公式ドキュメント「Time series」）
- 参考にした点:
  - グラフへカーソルを合わせたときの詳細表示（日時・平均・最大・電力量・料金）
  - 表示期間の長さに応じて自動で集計の粗さを変える考え方
  - データが無い区間を線でつながない（誤った連続に見せない）
  - グラフだけでなく表でも正確な値を確認できるようにする
- 採用しなかった点: 自由自在にパネルを組み替える機能、クエリ編集画面（操作が複雑になり、この用途には過剰）
- ライセンス上の注意: Grafana本体のコード・画面画像は使用していません。

## 3. Netdata（詳細の掘り下げ方）

- URL: https://learn.netdata.cloud/docs/dashboards-and-charts/expanded-chart-analysis
- サイト名: Netdata（公式ドキュメント「Expanded Chart Analysis」）
- 参考にした点:
  - 最初の画面は概要だけにし、必要なときだけ詳細へ掘り下げる構成
  - 折りたたみ（details）で詳細を隠し、常時すべてを表示しない
- 採用しなかった点: 常時すべてのセンサーを表示する画面、多数のグラフを並べる構成

- URL: https://community.netdata.cloud/t/libre-hardware-monitor-as-collector/3165
- サイト名: Netdata Community Forums（「Libre Hardware Monitor as collector」）
- 参考にした点: 取得できるセンサーと取得できないセンサーが混在する前提で表示を設計する考え方

## 4. Libre Hardware Monitor（センサーの扱い）

- URL: https://github.com/LibreHardwareMonitor/LibreHardwareMonitor
- サイト名: GitHub（LibreHardwareMonitor リポジトリ）
- 参考にした点:
  - 温度・ファン・クロックなど、センサーの種類ごとに整理して表示する考え方
  - 取得できない値を0として扱わない、という方針
- 採用しなかった点: 同ツールの同梱・自動導入（新たな常駐ツールと管理者権限が必要になるため）。今回は「未対応」「未取得」として明示するだけにしました。
- ライセンス上の注意: Mozilla Public License 2.0 のソフトウェアです。コードの流用はしていません。

- URL: https://www.home-assistant.io/integrations/libre_hardware_monitor/
- サイト名: Home Assistant（公式ドキュメント「Libre Hardware Monitor」）
- 参考にした点: リモートからPCの状態を見る場合の取得項目の整理
- 採用しなかった点: 外部サーバーへの常時送信（このツールは`127.0.0.1`と家庭内LANのみ）

## 5. 有志の電力記録ツール

- URL: https://github.com/stansebauno/watttracker
- サイト名: GitHub（watttracker リポジトリ）
- 参考にした点:
  - 軽量に記録を続け、後から履歴グラフで振り返る考え方
  - CPU・GPUなど部品ごとの値を並べて見る構成
- 採用しなかった点:
  - アプリ別の電力を「実測」のように見せる表示（このツールでは常に「推定配分」と明示します）
  - 継続的なバックグラウンド記録の自作（計測は既存のWattSealに任せます）
- ライセンス上の注意: リポジトリの内容は参照のみで、コードは使用していません。

## 6. コミュニティの要望傾向

- URL: https://www.reddit.com/r/OctopusEnergy/comments/1kc7jou/electricity_consumption_dashboard/
- サイト名: Reddit（r/OctopusEnergy「Electricity consumption dashboard」）
- 参考にした点: リアルタイム値だけでなく、履歴・期間比較・グラフでの傾向確認が求められるという傾向
- 採用しなかった点: 投稿内容の転載、特定サービスの構成の模倣

## 7. 計測エンジン（既存）

- URL: https://github.com/Daminoup88/WattSeal
- サイト名: GitHub（WattSeal）
- 参考にした点: 内部センサー（CPUのRAPL、GPUのベンダーAPI等）から電力を取得する方式、1秒記録と1時間ごとの平均記録の扱い
- ライセンス上の注意: GPL-3.0。このリポジトリへは同梱せず、セットアップ時に公式配布元から取得してSHA-256で検証します（`THIRD_PARTY_NOTICES.md`参照）。

## 今回の判断（まとめ）

- 採用したもの: 期間と粒度の連動、累積と期間内の切り替え、比較可否の判定、ホバー詳細、数値表、概要と詳細の分離、取得不能の明示、ローカル中心の設計。
- 採用しなかったもの: 自由なダッシュボード編集、常時全センサー表示、外部クラウド同期、アプリ別電力の「実測」表示、複雑な認証、常駐サービスの追加。
- 参考先の文章・画像・コードはコピーしていません。画面の実装はすべてこのプロジェクトの独自コードです。

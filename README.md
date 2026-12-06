# タスク看板(taskboard)

チームのタスクとスケジュールを 1 つの看板で管理する社内向け Web アプリ。PC とスマホのブラウザで使える。

- 看板・ツリー・タイムライン(ガント)の 3 つの表示。看板のレーンは 人 / プロジェクト / Epic で切り替え
- タスクの入れ子(Epic > Story > Task、深さは自由)と、マウスでの親子の付け替え
- WIP 上限・スプリント・ポイント・滞留日数などのアジャイル看板の機能。用語は「契約 / 要件 / 作業」などに置き換え可能
- 完了条件のチェックリスト(入れ子可)、添付ファイル(スクショの貼り付け可)、Markdown のメモ
- LLM(社内の vLLM / Ollama、Azure OpenAI、Anthropic)によるタスク分解・作業内容・完了条件の提案
- 複数人で同時に使っても変更がすぐ反映される
- 配布物は実行ファイル 1 つ。データベース不要(JSON ファイルに保存)

## 使い始める

```sh
# bin/ のバイナリを実行(Windows は taskboard-windows-amd64.exe)
./bin/taskboard-linux-amd64
```

ブラウザで `http://<サーバー>:8080/` を開く。初回はサンプルデータ入りの data.json が作られる(不要なら画面から消すか、止めて data.json を削除して作り直す)。

設定ファイルを使う場合は、`taskboard.example.json` を `taskboard.json` にコピーして実行ファイルの隣に置く。

```json
{
  "addr": ":8080",
  "data": "data/data.json",
  "maxUploadMB": 25,
  "logDir": "logs"
}
```

設定は 起動引数 > 環境変数 > 設定ファイル > 既定値 の順に効く(詳しくは [03_システム設計書 10 章](docs/03_システム設計書.md))。`-write-config` で実際に効いている設定を表示できる。

### 常駐させる(Linux / systemd の例)

```ini
[Unit]
Description=taskboard
After=network.target

[Service]
WorkingDirectory=/opt/taskboard
ExecStart=/opt/taskboard/taskboard-linux-amd64
# 設定は /opt/taskboard/taskboard.json
Restart=always
User=taskboard

[Install]
WantedBy=multi-user.target
```

nginx の配下に置く場合は、リアルタイム通知(SSE)のため `proxy_buffering off;` と `proxy_read_timeout 1h;` を設定する。

### 運用で気をつけること

- **認証はない。** 社内ネットワークの中だけで使うこと(外に出すならリバースプロキシで認証をかける)。
- バックアップ: data.json は毎日 `backups/` に自動で複製される(30 日分)。**添付の `files/` と AI 接続先の `llm.json` は対象外**なので、サーバーのバックアップ対象に含める。
- ログ: `logs/YYYYMMDD.log`(全部)と `logs/YYYYMMDD_error.log`(警告・エラー)。前月以前は `logs/archive/` に月ごとの zip で残る。
- 外部の LLM を使うと、タスクのタイトル・メモ・親タスク名・プロジェクト名が外部に送られる。

## ビルド

必要なもの: Go 1.22 以上、Node.js 20.19 以上(または 22.12 以上)。

```sh
./scripts/build.sh          # 今の OS 向けに bin/taskboard を作る
./scripts/build.sh all      # Linux / Windows / macOS 向けをまとめて作る
```

Windows(PowerShell):

```powershell
.\scripts\build.ps1         # bin\taskboard.exe
.\scripts\build.ps1 all     # Windows と Linux 向け
```

スクリプトは、画面のビルド(`web/` → `web/dist`)、`go vet` と `go test`、バイナリの作成を順に行う。

### 画面を開発するとき

```sh
go run ./cmd/taskboard -addr :8080        # サーバー
cd web && npm install && npm run dev       # 画面(http://localhost:5173、API は :8080 へ中継)
```

Go のコマンドで対象を指定するときは `./...` ではなく `./cmd/... ./internal/... ./web` を使う(`web/node_modules` を拾わないため)。

## フォルダ構成

```
cmd/taskboard/     起動の入口
internal/server/   サーバー本体(API・保存・リアルタイム通知・LLM 連携・ログ)
web/               画面(React + TypeScript)。ビルド結果 web/dist をバイナリに埋め込む
docs/              仕様書・設計書
scripts/           ビルド用スクリプト
bin/               ビルドしたバイナリ(git 管理外)
```

## ドキュメント

| 文書 | 内容 |
|---|---|
| [01_要求仕様書](docs/01_要求仕様書.md) | 目的・背景・利用者・機能要求・非機能要求・対象外 |
| [02_機能仕様書](docs/02_機能仕様書.md) | 画面ごとの表示と操作、設定、キーボード操作 |
| [03_システム設計書](docs/03_システム設計書.md) | 構成・保存方式・同期・API・LLM 連携・セキュリティ・設定・ログ・ビルド |
| [04_データ仕様書](docs/04_データ仕様書.md) | data.json / llm.json / 添付 / ブラウザ保存 / 設定 / ログの形式と整合性ルール |

# ポートフォリオ

ポートフォリオの閲覧には、管理者または一般アカウントでのログインが必要です。未ログインの状態で各ページを開くとログイン画面に移動します。管理者は、ヘッダーの「アカウント管理」から一般アカウントの作成、ユーザー名・パスワードの変更、削除ができます。

## ローカルで起動

Node.js 22.19 以降が必要です。Amplify の実行環境に合わせて Node.js 24 を推奨します。

```sh
npm ci
npm run setup-admin -- admin
npm start
```

`setup-admin` は新しいデータベースの初回だけ実行します。任意の管理者ユーザー名を指定し、端末のプロンプトに12〜128文字のパスワードを入力します。開発サーバーの [ログイン画面](http://localhost:3000/login) からそのアカウントでログインできます。

ユーザー名は1〜64文字で、大文字と小文字を区別せず重複を判定します。一般アカウントのユーザー名・パスワードを変更した場合やアカウントを削除した場合、そのアカウントのセッションは失効します。

### 管理者の二段階認証

初回は管理者のユーザー名とパスワードを入力し、画面に表示されたセットアップキーを認証アプリに時間ベースのキーとして手動登録します。認証アプリが表示する6桁のコードを入力すると登録とログインが完了します。次回からはパスワードの後に6桁のコードを入力します。

端末の紛失などで認証アプリが使えない場合は、サーバーの端末で次を実行します。`admin` は管理者のユーザー名に置き換えてください。実行すると管理者の既存セッションが失効し、次のログインで認証アプリを登録し直せます。本番環境では `serve` と同じ `PORTFOLIO_DB_PATH` を指定します。

```sh
npm run reset-admin-2fa -- admin
```

## ポートフォリオを編集

管理者でログインし、ヘッダーのスイッチを「編集モード」に切り替えます。ナビゲーションの末尾にある「＋」でページを、ページやセクションの末尾にある「＋」でセクションや項目を追加できます。上部のページ名をドラッグするとページの順番を、項目のブロックをドラッグすると項目の順番や所属セクションを変更できます。

ページの本文や見出しはダブルクリックで編集します。各項目の「項目を削除」でその項目を、「セクションを削除」で中の項目を含めてセクションを削除できます。「セクション設定」では列数や項目の設定を変更できます。「閲覧モード」に切り替えると、このタブの下書きを閲覧画面で確認できます。

作品一覧と SNS の各項目では「URLを追加」でリンク先と表示文字を設定できます。画像枠は空の枠も含めて1項目に5個まで追加できます。枠をクリックして画像を選択・差し替えし、各枠の「枠を削除」で取り除けます。画像は PNG、JPEG、WebP、GIF に対応し、1ファイルにつき5 MBまで添付できます。「変更を保存」を押すと一般アカウントでの閲覧にも反映されます。

## AWS Amplify Gen 3 にデプロイ

`npm run build:amplify` で画面と API の配信パッケージを作ります。ポートフォリオのファイルはログインを確認するサーバー側に含めます。アカウント、二段階認証、編集内容、画像は Amplify の PostgreSQL に保存します。

初回は AWS CLI v2 でサインインし、`env get` に表示される本番 URL が対象サイトと一致することを確認します。

```powershell
aws amplifygen3 env get --app portfolio --env production --region ap-northeast-1
aws amplifygen3 deploy --app portfolio --env preview --region ap-northeast-1
```

既存アプリのバックエンドは初回の CLI デプロイで作成します。アプリでフォークからのプルリクエストの自動デプロイが有効な場合は、その環境で無効にしてから追加します。プレビューでログインと保存を確認してから、`--env production` を指定して本番へデプロイします。初回以降は Git 連携のデプロイでも SQL マイグレーションが適用されます。 [AWS のバックエンド追加手順](https://docs.aws.amazon.com/amplify/latest/userguide/backend-add-remove.html)

既存アカウントと保存データを引き継ぐ場合、デプロイでテーブルが作成された後、移行先が空の状態で SQLite を取り込みます。以下は本番の例です。プレビューで試すときは `--env preview` を指定します。

```powershell
$env:PORTFOLIO_POSTGRES_URL = aws amplifygen3 db token --app portfolio --env production --region ap-northeast-1 --query uri --output text
try {
  if ($LASTEXITCODE -ne 0 -or -not $env:PORTFOLIO_POSTGRES_URL) { throw 'DB の接続情報を取得できませんでした。' }
  npm run import-sqlite -- .portfolio-data/accounts.sqlite
} finally {
  Remove-Item Env:PORTFOLIO_POSTGRES_URL -ErrorAction SilentlyContinue
}
```

新規に始める場合は、同じ接続情報を設定して `npm run setup-admin -- admin` を実行します。移行後やドメイン切り替え後は、各ユーザーがログインし直します。ドメインは Amplify の設定で追加でき、API の URL はコード側で変更する必要がありません。

## Node.js サーバーで直接配信

```sh
npm run build
npm run serve
```

Node サーバーが画面と API を同じオリジンで配信し、各ページや画像のリクエストでログイン状態を確認します。待ち受け先は `HOST` と `PORT` で指定でき、既定値は `127.0.0.1:3000` です。手元では [http://localhost:3000/login](http://localhost:3000/login) で確認できます。

公開環境では HTTPS を使用します。リバースプロキシを使う場合は、静的ファイルを含む全リクエストを Node サーバーに転送し、元の `Host` ヘッダーを渡してください。

アカウント、セッション、保存したポートフォリオと添付画像は既定で `.portfolio-data/accounts.sqlite` に保存します。本番環境では `PORTFOLIO_DB_PATH` で永続ストレージ上のファイルを指定し、初回の `setup-admin` と `serve` で同じパスを指定してください。配信環境には初期画像が入った `src/images` ディレクトリも含めてください。

## アカウント機能のテスト

```sh
npm run test:accounts
npm run test:portfolio
```

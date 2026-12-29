# ブラウザ品質確認

必要なもの: Node.js、インストール済みの `playwright` と Chromium。このスクリプトは何もインストールせず、外部通信もしません。

```bash
node tests/browser-qa.mjs --ref a42752884b5e99eab0a1113b3785c6e9871e4a93
```

```bash
node tests/browser-qa.mjs --root .
```

- `--ref` は git の内容を直接読みます(チェックアウト不要)。`--root` は未コミットの作業内容を検査します。
- **必須**の失敗は終了コード1。**将来**(外側クリック、フォーカス離脱、幅変更、JS無効時ナビ)は表示のみで、`--strict` で失敗扱いにします。実行不能は2。
- `--json` で合格項目も含めた全結果を出力します。
- `index.html` と `articles/*.html` を対象にします。ID `menuToggle` / `navList` と、860px以下でハンバーガーになる前提です。変更した場合はスクリプトも直してください。
- 未検査: 実機・Safari・読み上げソフト、外部リンクの到達、コントラスト、タップ領域。動きの軽減設定(reduced motion)で実行するため、アニメーションも対象外です。

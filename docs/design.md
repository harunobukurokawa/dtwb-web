# dtwb-web v0.1 設計(CST)

## 1. 原則
1. **ソース文字列が唯一の真実**。CST は「ソースの各部分の位置(範囲)の索引」であり、内容の複製や再生成はしない。
2. **編集 = 範囲置換**。`{start, end, text}` をソースに適用して新しいソースを得て、再パースする。置換範囲の外は 1 文字も変えない。
3. **無編集の出力 = 入力**。出力は常にソース文字列そのもの。加えて、パーサーが「トークン範囲+間(トリビア)範囲」で入力を隙間なく覆っていることをテストで検証し、位置情報の誤りを検出する。
4. 解釈できない構文は**失敗させず**、範囲だけ記録して「不透明(opaque)」として保持し、警告を出す。

## 2. モジュール構成(すべて ES modules、依存なし)
| ファイル | 役割 |
|---|---|
| `js/lexer.js` | `tokenize(src)` → トークン列。トリビア(空白・コメント)はトークンにせず、トークン間の隙間として残る |
| `js/parser.js` | `parse(src)` → `{ ok, root, items, warnings, error }`(CST) |
| `js/edit.js` | 編集操作の純関数。`(src, cst, 引数)` → `{start,end,text}[]` と `applyEdits(src, edits)` |
| `js/query.js` | ツリー走査、パス算出、検索 |
| `js/ui.js` / `js/app.js` | DOM 操作(CST・edit を呼ぶだけ。ロジックを持たない) |
| `test/*.test.js` | `node --test`。DOM 非依存の lexer/parser/edit/query のみ対象 |

## 3. トークン
`{ type, start, end }`(`end` は排他的。テキストは `src.slice(start,end)` で得る)。
type: `ident`(英数字と `, . _ + - # ? @` を含む名前語)、`string`、`number`(`0x..`/10 進)、`lbrace` `rbrace` `langle` `rangle` `lbracket` `rbracket` `lparen` `rparen` `semi` `equal` `comma` `colon` `ref`(`&` + ラベル、例 `&uart0`)、`directive`(`/xxx/` 形式)、`preproc`(行頭の `#` から行末。ただし `#address-cells` など名前としての `#` は、行頭で次の語が `include|define|if|ifdef|ifndef|else|elif|endif|undef|pragma|error|warning|line` のときだけ前処理とみなす)、`other`(未知の文字 1 字、不透明扱い用)。
- コメント: `//`〜行末、`/* */`。トークンにしない。閉じない `/*` は致命エラー(`error`)。
- 文字列: `"` から対応する `"` まで。`\` の次の 1 文字は常に読み飛ばす(`\"` `\\` で終端を誤らない)。行末まで閉じなければ致命エラー。
- 行番号は `lineOf(offset)`(改行オフセット表の二分探索)で必要時に算出。`\r\n` と `\n` を同様に扱い、`\r` 単独は改行扱いにしない。

## 4. CST の型(JSDoc で定義)
```
Range    = { start: number, end: number }          // end 排他
Warning  = { line: number, col: number, message: string, start: number, end: number }

File = {
  ok: boolean,                // false なら致命エラー(root 無し)
  error?: { message, line, col, offset },
  warnings: Warning[],
  directives: Directive[],    // /dts-v1/; /memreserve/ ...(トップレベルの非ノード文)
  roots: Node[],              // トップレベルのノード(`/ {}` と `&label {}`)
}

Node = {
  kind: 'node',
  name: string,               // '/', 'uart', '&label'(参照ノード)
  unit?: string,              // '@' 以降
  labels: string[],
  range: Range,               // ラベル/名前の先頭 〜 終端の ';' の直後
  nameRange: Range,           // 名前(+unit)部分
  openBrace: number,          // '{' の位置
  closeBrace: number,         // '}' の位置
  bodyRange: Range,           // '{' の直後 〜 '}' の位置
  items: (Node | Property | Opaque)[],  // 本体の項目(ソース順)
  parent: Node | null,
}

Property = {
  kind: 'prop',
  name: string,
  range: Range,               // 名前の先頭 〜 ';' の直後
  nameRange: Range,
  valueRange: Range | null,   // '=' の後の最初のトークン先頭 〜 ';' の直前の最後のトークン末尾(トリビアは含まない)。値なしは null
  values: Value[],            // 解釈できた要素。解釈不能なら opaque: true で空
  opaque: boolean,
  parent: Node,
}

Value = { type: 'string'|'cells'|'bytes', range: Range, raw: string,
          decoded?: string,   // string のみ
          cells?: ({ kind:'num', raw:string } | { kind:'ref', label:string } | { kind:'macro', raw:string } | { kind:'expr', raw:string })[],
          bits?: 8|16|32|64 }   // /bits/ N が前置きされた cells

Opaque = { kind: 'opaque', range: Range, reason: string }   // 前処理行、/delete-node/ 等
```
- `Directive` はトップレベルで `Opaque` と同じ形(`kind: 'directive'`、`range`、`text`)。
- 値の「解釈可否」: 要素が `string` / `[/bits/ N] <数値・&ref・マクロ・式>` / `[16進バイト]` の `,` 区切りならば解釈可能。`'`、`&{`、`<` 内のその他の未知トークンを含む場合はプロパティ全体を `opaque: true`(範囲は保持、警告を出す)。
- セル内の要素: 数値(`num`)、`&label`(`ref`)、識別子(`macro`、`[A-Za-z_][A-Za-z0-9_]*`)、`( … )`(`expr`: 括弧の入れ子を数えて閉じるまで。識別子の直後に `(` が続く呼び出し `FOO(…)` も 1 つの `expr`)。式は評価しない。
- `/bits/ N`: `<` の直前の `directive` トークン(`/bits/`)+ 数値 `N`。`Value.range` と `raw` は `/bits/` から始める。
- 数値: `^(0x[0-9a-f]+|[0-9]+)(U|L|UL|LL|ULL)?$`(大文字小文字無視)。接尾辞付きも `num`(原文保持)。
- **条件分岐の畳み込み(字句解析の直後、構文解析の前)**: トークン列を先頭から走査し、`#else`/`#elif`/`#elifdef`/`#elifndef` の `preproc` トークンに出会ったら、`#if` 系のネストの深さを数えて対応する `#endif` を探し、`#else` から `#endif` の直前までのトークンを 1 つの `skipped` トークン(範囲 = `#else` の先頭〜直前トークンの末尾)に置き換える。対応する `#endif` が無ければ畳み込まない。`#if`/`#endif` 自体は `preproc` トークンのまま残る。`parseItem` は `skipped` を警告つきの `opaque` 項目にする。値・セルの途中に `preproc`/`skipped` が現れたら、そのプロパティは opaque(理由「値の途中に前処理指示があります」)。
- **`&{/path}` ノード**: 名前トークンが `pathref` のとき、ノード名を `&{/path}`(原文)とする。セル内の `pathref` は `kind:'pathref'`、単独値は `type:'pathref'`。
- **警告の種類**: `warnings[].category`(`'preproc' | 'conditional' | 'delete' | 'value' | 'macro-call' | 'other'`)。UI は category で集約する。
- `/omit-if-no-ref/`: ノード開始位置の前置き。ラベルの前にも後にも現れうる(`/omit-if-no-ref/ lbl: node {` )。読み取ったうえでノードの `range.start` を修飾子の位置にし、`node.modifiers` に原文を保持する。

## 5. パース手順(再帰下降、1 パス)
1. 先頭から文を読む。トップレベル文:
   - `directive` `/dts-v1/` `;` / `/memreserve/ n n ;` → Directive。
   - 他の `directive`(`/include/`、`/delete-node/` 等)、`preproc` → Opaque+警告。`/include/` は文字列まで、`/delete-*/`・`/plugin/` は `;` まで、`preproc` はトークンのみで 1 文。
   - ノード開始(`[labels] name{@unit} {` または `/ {` または `ref {`)→ `parseNode`。
   - それ以外 → 次の `;` までを Opaque+警告(`;` 無しなら致命エラー)。
2. `parseNode`: `labels`(`ident :` の連続)、名前、`{`、本体、`}`、`;`(無ければ致命エラー)。
3. 本体の項目: `preproc`・`directive` は Opaque、`[labels] name {` は子ノード、`name ;` / `name = ... ;` は Property、`name :` の後がプロパティならプロパティラベル非対応として Opaque 扱い(`;` まで)+警告。`}` で終了。
4. 値: `=` 後、`,` 区切りで `string` / `<...>` / `[...]` を読む。解釈不能な要素に出会ったら、そのプロパティの `;` まで(括弧の入れ子を数えて)読み飛ばし `opaque`。
5. 警告の位置: 該当トークン先頭の行・列。致命エラーは 1 件で停止(`ok:false`)。

## 6. 編集操作(`edit.js`)
すべて純関数で `Edit[] = {start,end,text}` を返す(単一の連続範囲)。UI は `applyEdits` 後に再パースし、失敗(`ok:false`)または**新たな致命エラー**なら編集を破棄してメッセージを出す(元のソースは不変)。
- **setValue(prop, rawText)**: `prop.valueRange` を `rawText.trim()` に置換。`valueRange === null`(値なし)なら `name` 直後に ` = <raw>` を挿入。空文字なら値を消して `name;` 形式にする(`=` から値末尾まで削除)。
- **toggleStatus(node)**: 直下の `status` プロパティが単一 `string` なら、その文字列トークン内(引用符の内側)だけを置換(`okay`⇄`disabled`。それ以外の値は `okay` に)。無ければ `addProperty(node, 'status', '"disabled"')`。
- **addProperty(node, name, raw)**: 挿入位置は `node.closeBrace` を含む行の行頭。ただし `}` が他の項目と同一行なら `}` の直前。インデントは「同ノードの最後の項目の行頭空白」、無ければ「`}` 行のインデント+ 1 段(兄弟の最初の項目のインデントか、無ければタブ)」。改行コードはファイル中で最初に現れるもの(無ければ `\n`)。
- **addNode(parent, name, unit?, label?)**: addProperty と同じ位置規則で `label: name@unit {\n<indent>};\n` を挿入。
- **remove(item)**: 項目の `range` を削除。項目が自分の行にだけある(前後が空白と改行のみ)場合は、行頭〜行末の改行までを削除(インデントと改行も)。同一行に他のトークン/コメントがある場合は項目の範囲だけを削除し、周囲は変更しない。ルートノード(`/`)は不可。
- **名前検証**: プロパティ名 `[A-Za-z0-9,._+*#?@-]+`、ノード名 `[A-Za-z0-9,._+-]+`(unit は `[A-Za-z0-9,._-]+`)、ラベル `[A-Za-z_][A-Za-z0-9_]*`。値の raw は再パースで検証。
- 文字列を新規入力する場合、UI は引用符つきの原文をそのまま受け取る(`"a \"x\""` のように利用者がエスケープ済みで入力)。デコード結果(`decoded`)は表示用のみ。

## 6a. 文字列入力の自動エスケープ(`js/strings.js`)
`escapeString(plain) → '"…"'`: `\`→`\\`、`"`→`\"`、`\n`→`\n`、`\t`→`\t`、`\r`→`\r`、他の制御文字(U+0000〜U+001F, U+007F)→`\xHH`(2 桁固定)、それ以外(日本語を含む)はそのまま。出力は引用符で囲んだ**原文**で、`setValue` / `addProperty` には原文として渡す(編集層は平文/原文を区別しない)。不変条件: `decodeString(escapeString(x)) === x`。
UI 層はダイアログに「原文で入力」スイッチを持ち、オフなら `escapeString` を通してから edit 層へ渡す。

## 6b. 簡易 Undo(`js/history.js`)
`History(limit = 10)`: `push(src)`(編集**前**のソースを積む。上限超過時は最古を捨てる)、`pop()`(直前のソースを返す)、`canUndo()`、`clear()`。保持するのはソース全文のみ(CST は復元時に再パースするため不要)。
- 編集が成功して適用された直後にだけ `push` する(拒否された編集は積まない)。
- Undo = `pop()` したソースを `parse` して状態を置き換える。選択パスは存在すれば維持し、無ければ親へフォールバック。Undo 自体は履歴に積まない(Redo なし)。
- ファイル読み込み時は `clear()`。メモリ使用は最大 10 × ファイルサイズ(数百 KB 級でも問題ない)。

## 7. デコード(表示専用)
`\n \t \r \0 \\ \" \xHH \ooo` を解釈。未知のエスケープは 1 文字そのまま。デコード結果は編集に一切使わない。

## 8. UI 状態と更新
- 状態: `src`(現在のテキスト)、`cst`(`parse(src)`)、`selectedPath`(ノードのパス `/soc/uart@1000`)、`filename`。
- 編集後に `src` を更新して再パース。`selectedPath` が残っていれば維持、無ければ親へフォールバック。
- パスは `name@unit` を `/` で連結(`&label` 参照ノードは `&label`)。同一パスが複数ある場合(マージ前の重複定義)は出現順の添字 `#n` を付与。
- ツリーは遅延描画(展開されたノードの子だけ DOM を作る)。検索は CST 全走査(数千ノードで問題なし)。
- 読み込みは `ArrayBuffer` → `TextDecoder('utf-8', {fatal:true, ignoreBOM:true})`(BOM を文字として保持し、往復で消えない)。ダウンロードは `new Blob([src])`(UTF-8、BOM 文字はバイトとして復元)。

## 9. テスト設計
- **被覆検査**: 全トークンとトークン間の隙間を連結 = 入力(lexer の位置が欠落・重複していない)。
- **往復**: `testdata/*.dts`(自作、小さい)で `output(parse(src)) === src`(無編集)。
- **範囲検査**: 各 Node/Property の `range` 内容が期待どおり(`src.slice` で比較)。
- **編集**: 編集前後で、置換範囲の外側の前後文字列が一致。コメント・`0x01` と `1` の表記・CRLF・BOM・`"a \"x\""` の保持。
- **非対応**: 各種で警告の行番号が正しく、原文が一致。致命エラーの行・列。
- UI は手動(スマホ)+ 可能なら Playwright(390×844)のスクショ。UI にロジックを置かないことで、テスト対象を DOM 非依存に保つ。

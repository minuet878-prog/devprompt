# dev-prompt

在網頁預覽上點選要改的地方，寫一句話，交給正在聊的 AI 對話去改。

![點選「線上訂購」按鈕，寫下想怎麼改](docs/images/annotate.png)

不用再截圖、描述「右上角那顆按鈕」。dev-prompt 會把你點的元件、所在頁面和螢幕大小，連同你寫的話一起交給 AI。

- **不用改網站的程式碼**：Django、Vite、Next.js、Flask、靜態網頁都能用。
- **送出就開始改**：標註會直接送進你開著的 Claude Code 對話，改好後頁面會提示你更新。
- **手機也能標**：掃條碼就能在真的手機上看、在手機上標。
- **不綁定一種 AI**：Codex、Antigravity 和其他工具也能接，或直接複製貼上。

## 開始之前

- Mac 或 Linux（目前不支援 Windows）
- [Node.js](https://nodejs.org/) 18 以上
- Git
- 要自動送進對話的話，需要 [Claude Code](https://claude.com/claude-code)（桌面版或終端機版）

## 安裝

```bash
git clone https://github.com/minuet878-prog/devprompt.git ~/devprompt
```

```bash
npm install -g ~/devprompt
```

裝好後請留著 `~/devprompt` 資料夾，指令會從那裡執行。確認裝好了：

```bash
dev-prompt --help
```

## 先試一次

不用改專案的任何設定。先照平常的方式啟動你的網站，再開另一個終端機執行（換成你的網址和專案資料夾）：

```bash
dev-prompt http://127.0.0.1:8000 --project ~/my-site
```

1. 用瀏覽器打開 <http://127.0.0.1:8787>，會看到你的網站，右下角多了「標註」按鈕。
2. 按「標註」，點一個想改的地方，寫下想怎麼改，按「加入」。
3. 按「清單」裡的「複製」，貼給任何一個 AI。

想省掉複製貼上，讓 AI 自己開始改，就照下一節裝進專案。

## 裝進專案（Claude Code）

在專案的 Claude 對話貼這句話：

> 幫這個專案裝 dev-prompt，照 https://github.com/minuet878-prog/devprompt/blob/main/docs/install.md 做，改檔案前先給我看。

也可以自己在專案資料夾執行。它會先列出要改的內容，你同意才寫入：

```bash
dev-prompt init
```

它認得 Django、Vite、Next.js，以及已經有 `.claude/launch.json` 的專案。其他專案要自己給啟動指令，埠號寫成 `{port}`，例如 Flask：

```bash
dev-prompt init --port 5001 --start ".venv/bin/python -m flask --app app run --debug --port {port}"
```

裝好後試一次：

1. 開一個**新的** Claude 對話，先講一句話。
2. 在 Claude 打開專案的預覽，網址和原本一樣。
3. 標一個地方，按「直接送出」。對話自己開始改，就裝好了。

<details>
<summary>會改哪些檔案</summary>

| 檔案 | 改什麼 |
|---|---|
| `.claude/launch.json` | 開預覽時帶上標註工具。沒裝 dev-prompt 的電腦照舊只開網站 |
| `.claude/settings.json` | 加上接收標註的掛鉤，原本的設定不動 |
| `CLAUDE.md` | 加一段規則：送出標註就是同意修改，改完標成完成 |
| `.gitignore` | 加上 `.dev-prompts.json` |

重複執行不會加第二份。只想看內容、不寫入，執行 `dev-prompt init --dry-run`。

</details>

## 標註與送出

![清單列出兩筆標註，工具列有標註、清單、送出、手機、收起](docs/images/list.png)

| 按鈕 | 做什麼 |
|---|---|
| **加入** | 先留著，接著標下一處。全部標完再按工具列的「送出」 |
| **直接送出** | 只想改這一處時用，馬上送出 |
| **框大一點** | 點到太小的地方時，改選外面一層 |
| **清單** | 看還沒送出、正在改、已完成的標註。沒改到的可以退回重送 |

標過的地方會有編號，點它可以修改或刪除。按 Esc 離開標註。

**會送給哪個對話？** 同一個專案資料夾裡，你最後說過話的那個。送出前可以在「清單」看到，也能改選。對話正在忙就排隊；沒有對話能收就先留著。

## 用手機看

1. 電腦和手機連同一個 Wi-Fi。
2. 在電腦的工具列按「手機」，用手機掃條碼。條碼 5 分鐘內有效，只能用一次。
3. 看完按「關閉手機連線」，或直接關掉預覽。

下次要用，在電腦再按一次「手機」就好，掃過的手機不用重掃。超過 30 天沒用，或電腦的網路位址變了，才要再掃一次。

> [!WARNING]
> 手機和電腦之間的連線沒有加密，請只在信任的 Wi-Fi 使用。

## 搭配其他 AI

**讓開著的對話來拿**：先啟動預覽，再請 AI 在對話裡執行下面的指令。它會等你按「送出」，拿到一批標註後結束；要收下一批就再執行一次。

```bash
dev-prompt wait --port 8787
```

**在背景自動改**：啟動預覽時用 `--agent` 指定。背景執行的 AI 會直接改專案裡的檔案，建議先把目前的改動提交到 git。

```bash
dev-prompt http://127.0.0.1:3000 --project ~/my-site --agent claude
```

| `--agent` | 用什麼改 |
|---|---|
| `auto`（預設） | 送給開著的對話。從 Antigravity App 裡啟動時，改用 `antigravity-app` |
| `claude` | 背景執行 Claude Code（`claude -p`） |
| `agy` | 背景執行 Antigravity CLI |
| `antigravity-app` | 在 Antigravity App 開新對話 |
| 其他指令 | 執行你給的指令，標註內容從標準輸入傳入 |

## 指令

| 指令 | 做什麼 |
|---|---|
| `dev-prompt <網址>` | 幫已經啟動的網站開預覽 |
| `dev-prompt --exec "<啟動指令>"` | 連網站一起啟動，埠號寫成 `{port}` |
| `dev-prompt init` | 裝進專案 |
| `dev-prompt wait` | 等下一批送出的標註 |
| `dev-prompt list` | 列出未完成的標註 |
| `dev-prompt prompt` | 印出整理好、可以貼給 AI 的內容 |
| `dev-prompt done <編號...>` | 把這幾筆標成完成，`all` 代表全部 |
| `dev-prompt clear` | 清空所有標註，無法復原 |

| 常用選項 | 說明 | 預設 |
|---|---|---|
| `--project <資料夾>` | 專案位置，AI 會在這裡改檔案 | 目前的資料夾 |
| `--port <埠號>` | 預覽的埠號 | `8787` |
| `--agent <對象>` | 標註交給誰，見上一節 | `auto` |

完整說明執行 `dev-prompt --help`。

## 沒有反應時

| 狀況 | 怎麼辦 |
|---|---|
| 沒有「標註」按鈕 | 執行 `command -v dev-prompt` 確認指令還在，再重開預覽 |
| 顯示「還沒有對話收到」 | 到這個專案的 Claude 對話講一句話。全新的對話要先講過話才收得到 |
| AI 停下來等你按允許 | 對話設成「改檔案前先問我」。到對話按允許，或改用自動模式 |
| 埠號已經有別的程式在用 | 關掉那個程式，或用 `--port` 換一個 |
| 連不到目標伺服器 | 確認網站已經啟動，網址和埠號沒寫錯 |
| 安裝時出現 `EALLOWGIT` | 新版 npm 預設不能直接從 GitHub 安裝，請照上面的「安裝」先下載再裝 |
| 改完畫面還是舊的 | 確認網站的啟動指令有開自動重新載入，例如 Flask 的 `--debug` |

還是不行，請到 [Issues](https://github.com/minuet878-prog/devprompt/issues) 回報，附上作業系統、`node -v` 和畫面上的訊息。

## 安全與資料

- 預覽平常只有這台電腦打得開，其他網站也不能對它送標註。按「手機」後，只有掃過條碼的手機能進來。
- 標註存在專案的 `.dev-prompts.json`，不要加入 git。dev-prompt 不會把它上傳到任何地方；送出後，內容會交給你選的 AI。
- 對話和手機的連線紀錄存在 `~/.dev-prompt`。
- 主要給本機開發中的網站用。線上網站也能打開，但登入或限定網域的功能可能失效。

## 更新與移除

更新：

```bash
git -C ~/devprompt pull
```

移除指令：

```bash
npm uninstall -g dev-prompt
```

接著可以刪掉 `~/devprompt` 和 `~/.dev-prompt`。裝進專案的部分，還原「會改哪些檔案」列的那四個檔案。

## 參與開發

沒有外部套件，下載後就能跑測試：

```bash
npm test
```

它的原理是在瀏覽器和你的網站之間放一個反向代理，把標註工具加進經過的網頁。程式從 [`bin/dev-prompt.mjs`](bin/dev-prompt.mjs) 開始讀，用詞請照[詞彙表](GLOSSARY.md)，設計緣由在 [`docs/specs`](docs/specs)。

## 授權

[MIT](LICENSE)

# 把 dev-prompt 裝進一個專案

這份給 AI 照著做。使用者只要在專案的 Claude 對話貼這句：

> 幫這個專案裝 dev-prompt，照 https://github.com/minuet878-prog/devprompt/blob/main/docs/install.md 做，改檔案前先給我看。

需要 Mac 或 Linux，以及 Node.js 18 以上。

## 步驟

### 1. 確認有 `dev-prompt` 指令

```bash
dev-prompt --help
```

說明裡要有 `init`。找不到指令或沒有 `init` 時，先問使用者能不能安裝，同意後執行：

```bash
git clone https://github.com/minuet878-prog/devprompt.git ~/devprompt
```

```bash
npm install -g ~/devprompt
```

`~/devprompt` 要留著，指令會從那裡執行。資料夾已經存在時，確認它是這個專案，再用 `git -C ~/devprompt pull` 更新。不要改用 `npm install -g github:…`，npm 12 起預設會擋下來。

### 2. 列出要改的內容

在專案的最上層資料夾執行。這一步不會寫入任何檔案：

```bash
dev-prompt init --dry-run
```

它認得 Django、Vite、Next.js，以及 `.claude/launch.json` 裡已經有的預覽。顯示「看不出這個專案怎麼啟動網站」時，讀專案的說明和程式，找出啟動指令，把埠號寫成 `{port}`：

```bash
dev-prompt init --dry-run --port 5001 --start ".venv/bin/python -m flask --app app run --debug --port {port}"
```

- 指令要讓網站開在 `127.0.0.1`，而且能指定埠號。找不到就問使用者，不要猜。
- 指令要開啟自動重新載入（例如 Flask 的 `--debug`），不然改完檔案，畫面還是舊的。
- `--port` 是使用者打開預覽的埠號。使用者平常會自己開著網站時，選另一個埠號，免得互相搶。Mac 的 5000 已經被系統的 AirPlay 用掉，不要選。
- 有好幾個預覽時，用 `--name` 指定。

### 3. 給使用者看，同意才寫入

把每個檔案要改的內容用白話說明，附上完整內容，等使用者同意。專案有分支規則時，先照規則開分支。同意後，用同樣的選項加上 `--yes`：

```bash
dev-prompt init --yes
```

顯示「請自己貼上」的檔案，是因為裡面有註解或格式特殊，不能安全改寫。把內容給使用者看過，再手動加進去，保留原本的註解。

### 4. 請使用者試一次

1. 開一個新的 Claude 對話，講一句話。掛鉤在對話開始時才會載入。
2. 打開預覽，右下角會有「標註」按鈕。
3. 點一個地方，寫下要改什麼，按「直接送出」。

對話自己開始改，就裝好了。不要自己代替使用者按送出。

## 會改哪些檔案

| 檔案 | 改什麼 |
|---|---|
| `.claude/launch.json` | 開預覽時帶上標註工具，網址不變。沒裝 dev-prompt 的電腦照舊只開網站 |
| `.claude/settings.json` | 加上等標註的掛鉤，原本的設定不動 |
| `CLAUDE.md` | 加一段規則：送出標註就是同意修改，改完標成完成 |
| `.gitignore` | 加上 `.dev-prompts.json` |

重複執行不會加第二份。要移除時，還原這四個檔案。

## 沒有反應時

- **沒有「標註」按鈕**：執行 `command -v dev-prompt`，確認指令還在，再重開預覽。
- **顯示「還沒有對話收到」**：到這個專案的 Claude 對話講一句話。全新的對話要先講過話才收得到。
- **AI 停下來等你按允許**：對話設成「改檔案前先問我」。到對話按允許，或改用自動模式。
- **埠號已經有別的程式在用**：關掉另一個，或用 `--port` 換一個。

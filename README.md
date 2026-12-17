# dev-prompt

跨框架、零外部套件依賴的本機反向代理標註與 Agent 自動派送工具。  
不論你的專案是 **Django、React/Vite、Next.js、FastAPI、靜態網頁，還是線上網站**，也不論你是用**電腦 Chrome／Safari、實體手機（iPhone／Android）、Antigravity 內建瀏覽器，還是 Claude Desktop 內建預覽窗格**，都能直接點畫面上的元素，自動整理成結構化 Prompt 並交給 Agent 修改。

## 核心能力

- **跨瀏覽器／跨裝置／跨框架**：靠反向代理自動注入標註工具，原專案一行程式碼都不用改。
- **點了就寫**：按右下角的「標註」，點畫面上任何地方，寫下想怎麼改。
  - **加入**：先留著，接著標下一處。標過的地方有編號，點編號可以修改或刪除；全部標完按「送出」。
  - **直接送出**：只想改這一處時用，馬上開始改。
  - 點到太小的地方，按「框大一點」。按 Esc 離開。
- **清單**：看還沒送出、正在改、已完成的標註，也能把沒改到的退回重送。
- **自動整理成工程 Prompt**：依頁面分組，自動附上裝置與螢幕寬度（手機／電腦）、CSS 選擇器、元件文字、屬性、畫面座標與專案規範提醒。
- **送出後 AI 自己開始改**：裝好下面的掛鉤後，送出的標註會交給同一個專案資料夾裡、你最後說過話的 Claude Code 對話，不用回去打字。
  - 送出前看得到會送給哪個對話，也可以改選。一批標註只會交給一個對話。
  - 對話正在忙就排隊；沒有對話能收就先留著。關掉預覽時還沒交出去的，會退回清單。
  - 改好後頁面會提示你更新，電腦和手機都看得到。
- **其他 Agent**：在對話裡執行 `dev-prompt wait --port <埠號>` 也能收到標註，Codex、Antigravity 都可以。要用背景 Agent，才用 `--agent` 指名：
  - `antigravity-app`：在 Antigravity App 裡建立新對話並開始執行（從 Antigravity App 啟動時 `auto` 也會選它）。
  - `agy`：透過 Antigravity CLI 在背景修改。
  - `claude`：透過 `claude -p` 在背景修改。
  - 自訂指令：任何能從標準輸入接收 Prompt 的 CLI。
- **門鎖**：預覽平常只有這台電腦打得開，其他網站也不能對它送標註。

---

## 裝進專案

在專案的 Claude 對話貼這句話：

> 幫這個專案裝 dev-prompt，照 https://github.com/minuet878-prog/devprompt/blob/main/docs/install.md 做，改檔案前先給我看。

也可以自己在終端機做。第一行只需做一次；第二行會先列出要改的內容，同意才寫入：

```bash
npm install -g github:minuet878-prog/devprompt
```

```bash
dev-prompt init
```

認得 Django、Vite、Next.js 和已經有 `.claude/launch.json` 的專案。其他專案要自己給啟動指令，見 [安裝說明](docs/install.md)。

---

## 自己設定 Claude Desktop 預覽

`dev-prompt init` 會做好下面這些，另外在 `CLAUDE.md` 加一段「送出標註就是同意修改」的規則。想自己來，或設定檔裡有註解不能自動改時，照這裡做。

### 1. 讓預覽自帶標註工具，網址不變

在專案的 `.claude/launch.json`，把原本啟動網站的指令放進 `--exec`，原本的埠號改成 `{port}`。dev-prompt 會站在原本的埠號，網站退到一個自動挑的空埠號：

```json
{
  "version": "0.0.1",
  "configurations": [
    {
      "name": "my-site",
      "runtimeExecutable": "dev-prompt",
      "runtimeArgs": ["--port", "8001", "--exec", "python manage.py runserver {port}"],
      "port": 8001,
      "autoPort": false
    }
  ]
}
```

### 2. 讓送出的標註叫醒對話

在專案的 `.claude/settings.json` 加上：

```json
{
  "hooks": {
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "command -v dev-prompt >/dev/null || exit 0; exec dev-prompt hook", "timeout": 5 }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "command -v dev-prompt >/dev/null || exit 0; exec dev-prompt hook", "asyncRewake": true, "timeout": 86400 }] }],
    "PreToolUse": [{ "matcher": "AskUserQuestion|ExitPlanMode", "hooks": [{ "type": "command", "command": "command -v dev-prompt >/dev/null || exit 0; exec dev-prompt hook", "timeout": 5 }] }],
    "Notification": [{ "matcher": "permission_prompt", "hooks": [{ "type": "command", "command": "command -v dev-prompt >/dev/null || exit 0; exec dev-prompt hook", "timeout": 5 }] }],
    "Interrupt": [{ "hooks": [{ "type": "command", "command": "command -v dev-prompt >/dev/null || exit 0; exec dev-prompt hook" }] }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "command -v dev-prompt >/dev/null || exit 0; exec dev-prompt hook" }] }]
  }
}
```

要知道的事：

- `asyncRewake` 只能放在 `Stop`。放在 `UserPromptSubmit` 可能會卡住你送出的訊息。
- 全新的對話要先講過一句話，才收得到標註。
- 對話設成「改檔案前先問我」時，AI 會停下來等你按允許；要全程不用管，請用自動模式。

## 用手機看

1. 電腦和手機連同一個 Wi-Fi。
2. 在工具列按「手機」，用手機掃條碼。條碼 5 分鐘內有效，只能用一次。
3. 看完按「關閉手機連線」，或直接關掉預覽。下次要用再按一次「手機」，掃過的手機不用重掃（30 天沒用，或電腦的位址改變時除外）。

手機和電腦之間的連線沒有加密，請只在信任的 Wi-Fi 使用。

## 直接在終端機用

```bash
dev-prompt http://127.0.0.1:8000 --project ~/my-site
```

打開 `http://127.0.0.1:8787` 就能標註，任何瀏覽器都可以。

---

## 常用指令

```bash
dev-prompt init --dry-run                                    # 看裝進專案會改什麼
dev-prompt http://127.0.0.1:8000 --project ~/HearWell        # 啟動預覽
dev-prompt http://localhost:5173 --agent agy                 # 指定用 Antigravity CLI
dev-prompt http://localhost:3000 --agent claude              # 指定用 Claude Code CLI
dev-prompt wait --port 8787                                  # 讓目前對話等待瀏覽器送出 Prompt
dev-prompt prompt --project ~/HearWell                       # 印出整理後的完整 Prompt
dev-prompt list --project ~/HearWell                         # 查看待處理標註清單
dev-prompt done all --project ~/HearWell                     # 將全部標註標記為完成
dev-prompt done <id> <id> --project ~/HearWell               # 只把這幾筆標記為完成
dev-prompt clear --project ~/HearWell                        # 清空標註清單
```

## 執行測試

```bash
npm test
```

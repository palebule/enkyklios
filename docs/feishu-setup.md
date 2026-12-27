# Optional: Feishu Mobile Photo Bridge（可选：飞书手机传图配置）

Enkyklios works **100% out of the box without Feishu**. Enable this optional WebSocket bridge only if you want to snap photos of textbook pages or handwritten notes from your phone and see them instantly in the Enkyklios Live Teaching Board.

No public IP, no ngrok, and no webhook server required — it uses Feishu's official **WebSocket long connection**.

---

## 1. Create a Feishu Self-Built App

1. Open [Feishu Open Platform](https://open.feishu.cn/app) and create a **Self-Built App** (e.g., named `Enkyklios`).
2. Copy the **App ID** and **App Secret** from *Credentials & Basic Info*.

## 2. Enable Bot & Permissions

1. Under **Features → Bot**, enable the bot capability.
2. Under **Permissions & Scopes**, enable:
   - `im:message`
   - `im:resource`
   - `im:message.p2p_msg:readonly`
   - `im:message:send_as_bot`

## 3. Configure WebSocket Event Subscription

1. Under **Events & Callbacks → Event Configuration**, select **Use long connection to receive events (使用长连接接收事件)**.
2. Add the event: `im.message.receive_v1`.
3. Create a version and **Publish** the app (for personal/team testing, auto-approval takes effect immediately).

## 4. Create Local Config (`feishu.json`)

Create `~/.gemini/antigravity/plugin_data/enkyklios/feishu.json`:

```json
{
  "enabled": true,
  "appId": "cli_xxxxxxxxxxxxxxxx",
  "appSecret": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  "allowedOpenIds": []
}
```

> **Security Tip**: After sending your first message, check your `open_id` in `~/.gemini/antigravity/plugin_data/enkyklios/inbox/items.jsonl` and put it into `allowedOpenIds` so only your own account can send messages to the bot.

Alternatively, set environment variables: `FEISHU_APP_ID`, `FEISHU_APP_SECRET`, and optionally `FEISHU_ALLOWED_OPEN_IDS` (comma-separated).

## 5. Quick Mobile Commands

Send these directly to your Feishu bot:

- **Photo**: Saved automatically to `inbox/images/` and shown in the Enkyklios board with a 1-click **"讲这题"** button.
- **`状态` / `status`**: Replies with active domain, latest attention score, and resume snapshot.
- **`注意力 7`** or **`7分`**: Logs an attention sample from your phone.
- **`断点 卡在公式推导 / 下一步先画图`**: Saves a resume snapshot remotely.

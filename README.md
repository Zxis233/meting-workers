# Cloudflare Worker 版简化 Meting API

这个版本以单曲解析为主，并支持网易云音乐歌单和专辑解析。目标是部署到 Cloudflare Workers 后，尽量兼容原本 Meting API 的接口风格。

和当前 PHP 版相比，删掉了这些能力：

- `search`
- `name` / `artist`，以及 PHP 版“按歌曲 ID 返回专辑名”的 `album` 标量分路由（本 Worker 的 `type=album` 改为按专辑 ID 返回歌曲列表）
- `handsome`
- `yrc/qrc` 逐字歌词
- PHP 侧的 APCu / 文件缓存 / PV 统计

保留并重构的能力：

- `netease` / `tencent` 单曲解析
- 网易云音乐 `playlist` 解析
- 网易云音乐 `album` 解析
- `Referer` / `Origin` 白名单
- Cloudflare Cache API 缓存
- 网易云 Cookie 定时检查与手动刷新到 KV
- 环境变量控制音质、缓存时间、歌词模式、调试白名单绕过

## 路由

支持两个入口：

- `GET /?server=netease&type=song&id=2608813265`
- `GET /song?server=netease&type=song&id=2608813265`
- `GET /?server=netease&type=playlist&id=2619366284`
- `GET /?server=netease&type=album&id=3411281`

说明：

- `id` 必填；`type=playlist` 时填写歌单 ID，`type=album` 时填写专辑 ID，其他类型填写对应的歌曲或资源 ID
- `server` 选填，支持 `netease` / `tencent`，默认 `netease`
- `type` 支持 `song` / `playlist` / `album` / `url` / `pic` / `lrc`，默认 `song`
- `playlist` 和 `album` 当前只支持 `server=netease`

## 返回格式

`type=song` 返回风格对齐原 Meting API，返回当前 Worker 自己的二级接口地址。

```json
[
  {
    "title": "歌曲名",
    "author": "歌手1/歌手2",
    "url": "https://your-worker.example/?server=netease&type=url&id=123&auth=...",
    "pic": "https://your-worker.example/?server=netease&type=pic&id=456&auth=...",
    "lrc": "https://your-worker.example/?server=netease&type=lrc&id=123&auth=..."
  }
]
```

`type=playlist` 和 `type=album` 返回格式与 PHP 版 `Meting::playlist()` / `Meting::album()` 的歌曲列表对齐，并同样返回当前 Worker 的二级接口地址：

> 注意：这里的 `type=album` 接受专辑 ID，语义对应底层 `Meting::album($id)` 和 MusicBot-Go 的专辑集合；它不同于 `meting-api/index.php` 中公开的同名路由（后者接受歌曲 ID，只返回专辑名）。

```json
[
  {
    "name": "歌曲名",
    "artist": "歌手1/歌手2",
    "album": "专辑名",
    "url": "https://your-worker.example/?server=netease&type=url&id=123&br=320&auth=...",
    "pic": "https://your-worker.example/?server=netease&type=pic&id=456&auth=...",
    "lrc": "https://your-worker.example/?server=netease&type=lrc&id=123&auth=..."
  }
]
```

各 type 的行为：

- `type=song` 返回 JSON 数组
- `type=playlist` 返回歌单内全部可用歌曲的 JSON 数组；优先保持网易云客户端展示的手动顺序，缺失的歌曲详情会按 100 首一批补全
- `type=album` 根据网易云专辑 ID 返回专辑内全部歌曲的 JSON 数组，并保持上游专辑曲序
- `type=url` 返回 302 到真实音频地址
- `type=pic` 返回 302 到真实封面地址
- `type=lrc` 返回纯文本歌词

## 环境变量

`SECRET_DOMAIN` 是关键配置，按你的需求，它保存允许访问的域名列表，逗号分隔：

```txt
blog.esing.dev,192.168.31.222
```

Worker 会校验请求头里的 `Origin` 和 `Referer`，只要其中任意一个 host 命中白名单即可放行。

可用变量如下：

| 变量名                           | 说明                                                                   | 默认值                                                           |
| -------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `SECRET_DOMAIN` / `SECRET`       | 允许访问的域名白名单，逗号分隔；`SECRET` 为旧配置兼容别名              | 无                                                               |
| `DEBUG_ALLOW_ALL_REFERERS`       | 本地调试时跳过 `Origin/Referer` 校验                                   | `false`                                                          |
| `AUTH_ENABLED` / `AUTH`          | 可选，显式开启鉴权，语义对齐原项目 `AUTH`                              | 空                                                               |
| `AUTH_SECRET`                    | 鉴权密钥；若未显式配置 `AUTH_ENABLED`，设置了它也会自动开启鉴权        | 空                                                               |
| `DEFAULT_SERVER`                 | 默认音乐源                                                             | `netease`                                                        |
| `DEFAULT_BR`                     | 目标音质，单位 kbps                                                    | `320`                                                            |
| `CACHE_MAX_AGE`                  | Worker 响应缓存秒数                                                    | `300`                                                            |
| `PICSIZE`                        | 封面尺寸，例如 `300`、`500`                                            | `300`                                                            |
| `LRCTYPE`                        | `0=原歌词`，`1=原文+翻译合并`，`2=仅翻译`                              | `0`                                                              |
| `NETEASE_COOKIE`                 | 可选，网易云 Cookie                                                    | 内置默认值                                                       |
| `TENCENT_COOKIE`                 | 可选，QQ 音乐 Cookie                                                   | 内置默认值                                                       |
| `NETEASE_COOKIE_CHECK_URL`       | 可选，Cron 和 `/api/check` 用于检查 Cookie 的歌曲接口                  | `https://meting.esing.dev/?server=netease&type=song&id=31134338` |
| `NETEASE_COOKIE_REFRESH_ENABLED` | 可选，控制 Cron 是否先执行网易云 token refresh；手动刷新接口会强制执行 | `true`                                                           |
| `NETEASE_COOKIE_KV_KEY`          | 可选，KV 中保存网易云 Cookie 的 key                                    | `NETEASE_COOKIE`                                                 |
| `NETEASE_COOKIE_META_KV_KEY`     | 可选，KV 中保存刷新元信息的 key                                        | `NETEASE_COOKIE_META`                                            |
| `TELEGRAM_PUSH_SUCCESS_ENABLED`  | 可选，是否推送 Cookie 检查/刷新成功消息；关闭时只推送失败消息          | `false`                                                          |
| `TELEGRAM_BOT_ID`                | 可选，Telegram Bot API Token；也兼容 `TELEGRAM_BOT_TOKEN`              | 空                                                               |
| `TELEGRAM_CHAT_ID`               | 可选，Telegram Chat ID；与 Bot ID 同时非空才启用推送                   | 空                                                               |

说明：

- `CACHE_MAX_AGE` 不建议设太大，音频直链本身会过期。
- 如果你只服务自己站点，建议把 `SECRET_DOMAIN` 只填精确域名或 IP。
- 代码里额外支持 `*.example.com` 这种通配规则。

## 网易云 Cookie 定时检查与手动刷新

Worker 运行时不能写回 `NETEASE_COOKIE` Secret，因此刷新后的 Cookie 使用 KV 持久化：

1. 普通请求优先读取 `METING_COOKIE_KV` 里的 `NETEASE_COOKIE`。
2. KV 中没有 Cookie 时，回退到 `NETEASE_COOKIE` Secret。
3. Cron 会先用当前 Cookie 调用网易云 `weapi/login/token/refresh` 续期；如果 `NETEASE_COOKIE_REFRESH_ENABLED=false`，则只执行检查。
4. 检查逻辑会解析 `type=song` 返回的第一首歌曲 `url` 字段，并在当前 Worker 内部解析该二级 `url`。
5. 如果歌曲 `url` 返回 302/3xx，会读取 `Location`，再请求 `Location` 指向的真实音频地址。
6. 真实音频地址响应不是 4xx/5xx 时判定正常；4xx/5xx、缺少 `url`、缺少 `Location` 或请求异常会判定失败。
7. 刷新成功后，会把上游返回的 `Set-Cookie` 合并到当前 Cookie，并把完整 Cookie 写回 KV。

需要先创建或准备一个 KV namespace。你已经创建的名称可以叫 `meting`，但 Wrangler 绑定部署时需要 namespace `id`，不能只写名称。

```bash
wrangler kv namespace list
```

公开仓库不要把 namespace id 写进 `wrangler.toml`。部署前用环境变量或 CI Secret 生成私有配置：

```bash
METING_KV_NAMESPACE_ID=你的_namespace_id node scripts/generate-wrangler-config.mjs
wrangler deploy --config .wrangler/wrangler.generated.toml
```

`.wrangler/` 已经被 `.gitignore` 忽略。初始 `NETEASE_COOKIE` 需要是登录后的网页端 Cookie，至少应包含 `MUSIC_U`。

可以手动触发一次 Cookie 检查：

```bash
curl -H "Authorization: Bearer your-auth-secret" \
  https://your-worker.example/api/check
```

`/api/check` 支持 `GET` / `POST`，会复用 `AUTH_SECRET` 做 Bearer 校验。它会在当前 Worker 内部复用歌曲接口和二级 `url` 接口逻辑，避免部署后 Worker 通过公网请求自身域名；如果二级接口返回 302/3xx，会继续请求 `Location` 指向的真实音频地址，并返回各段状态、脱敏 URL 和检查结果。

手动检查时可以通过 `id` 临时指定歌曲：

```bash
curl -H "Authorization: Bearer your-auth-secret" \
  "https://your-worker.example/api/check?id=31134338"
```

检查真实音频地址时只带 `Accept` 和 `Range`，不附加站点 `Origin` / `Referer`。

也可以手动触发一次刷新：

```bash
curl -H "Authorization: Bearer your-auth-secret" \
  https://your-worker.example/api/relogin/163
```

手动刷新接口支持 `GET` / `POST`，会复用 `AUTH_SECRET` 做 Bearer 校验。它使用网易云 `weapi/login/token/refresh` 续期当前登录态。成功时返回 JSON，包含 HTTP 状态码、刷新时间、网易云上游状态、写入的 KV key，以及 Cookie 的脱敏摘要，例如长度、SHA-256、包含的 Cookie 名称和预览。刷新后写入 KV 的是合并后的完整 Cookie，接口不会返回完整登录 Cookie。

也可以手动写入一个新的 `MUSIC_U` 到 KV：

```bash
curl -X POST "https://your-worker.example/api/putcookie" \
  -H "Authorization: Bearer your-auth-secret" \
  -H "Content-Type: application/json" \
  --data '{"MUSIC_U":"your-music-u"}'
```

`/api/putcookie` 仅支持 `POST` 写入（另支持 `OPTIONS` 预检），会复用 `AUTH_SECRET` 做 Bearer 校验。请求必须使用 `Content-Type: application/json`，正文为 `{"MUSIC_U":"新的 Cookie 值"}`，兼容小写字段 `music_u`。请传入 MUSIC_U 的值本身，不包含 `MUSIC_U=` 前缀，无需 URL 编码。接口不再从 URL 查询参数读取 Cookie，GET 请求返回 405。它会把 KV 中的网易云 Cookie 写成 `MUSIC_U=...`，并同步更新刷新元信息；响应只返回脱敏摘要，不返回完整 Cookie。无效 JSON、缺失或不合法的 MUSIC_U 返回 400，不支持的 Content-Type 返回 415。

如果同时配置了 `TELEGRAM_BOT_ID` 和 `TELEGRAM_CHAT_ID`，Cookie 定时检查和刷新会向对应 Chat 推送结果。默认 `TELEGRAM_PUSH_SUCCESS_ENABLED=false`，只推送失败消息；设置为 `true` 后，成功时也会推送简略信息，例如时间、核心 HTTP 状态和触发方式。失败时保留详细排查信息，例如检查接口、Location、真实音频响应或网易云上游状态。推送内容不会包含完整 Cookie、Bot Token 或未脱敏的 `auth` 参数。

可以用固定测试文本验证 Telegram 配置：

```bash
curl -H "Authorization: Bearer your-auth-secret" \
  https://your-worker.example/api/push
```

`/api/push` 支持 `GET` / `POST`，同样复用 `AUTH_SECRET` 做 Bearer 校验；它只发送代码内置的固定文本，不读取请求体。

## 本地调试

1. 复制配置示例

```bash
cd meting-workers
cp .dev.vars.example .dev.vars
cp wrangler.toml.example wrangler.toml
```

2. 按需修改 `.dev.vars`

```txt
SECRET_DOMAIN=blog.esing.dev,192.168.31.222
DEBUG_ALLOW_ALL_REFERERS=true
AUTH_ENABLED=true
AUTH_SECRET=meting-secret
DEFAULT_BR=320
CACHE_MAX_AGE=300
PICSIZE=300
LRCTYPE=0
NETEASE_COOKIE_CHECK_URL=https://meting.esing.dev/?server=netease&type=song&id=31134338
NETEASE_COOKIE_REFRESH_ENABLED=true
TELEGRAM_PUSH_SUCCESS_ENABLED=false
TELEGRAM_BOT_ID=
TELEGRAM_CHAT_ID=
```

3. 本地启动

```bash
wrangler dev
```

本地调试时，如果你希望跳过来源校验，把 `DEBUG_ALLOW_ALL_REFERERS=true` 即可。

## 部署

```bash
cd meting-workers
cp wrangler.toml.example wrangler.toml
wrangler secret put SECRET_DOMAIN
wrangler secret put AUTH_SECRET
wrangler secret put NETEASE_COOKIE
wrangler secret put TENCENT_COOKIE
METING_KV_NAMESPACE_ID=你的_namespace_id node scripts/generate-wrangler-config.mjs
wrangler deploy --config .wrangler/wrangler.generated.toml
```

如需启用 Telegram 推送，再额外配置：

```bash
wrangler secret put TELEGRAM_BOT_ID
wrangler secret put TELEGRAM_CHAT_ID
```

其中：

- `AUTH_ENABLED` 建议直接写在 `wrangler.toml` 的 `[vars]`
- `AUTH_SECRET`、`NETEASE_COOKIE`、`TENCENT_COOKIE` 建议用 `wrangler secret put`
- `NETEASE_COOKIE` 是初始登录 Cookie；刷新后的完整 Cookie 会保存在 KV 中
- `TELEGRAM_BOT_ID`、`TELEGRAM_CHAT_ID` 是可选配置；两者都配置后才会启用检查和手动刷新推送
- `METING_KV_NAMESPACE_ID` 建议放在 GitHub Actions Secret 或本机环境变量，不提交到仓库

## 设计说明

- `type=song` 的输出结构改成更接近老版 Meting API 的 `title` / `author` / `url` / `pic` / `lrc`。
- `type=song` 只取歌曲元数据，`url` / `pic` / `lrc` 的真实内容改由二级接口返回。
- 网易云的单曲详情、歌单详情、专辑详情、批量歌曲详情、音频地址和歌词统一使用 EAPI；专辑请求按网易云客户端协议生成加密 `cache_key`，移动端 Cookie 会自动补齐 `NMTID` 等必要字段。登录 token refresh 仍使用对应的 WEAPI 续期接口。
- `type=playlist` 会请求完整的 `playlist.tracks` 并优先采用其客户端展示顺序；若 `tracks` 不完整，再按 `trackIds` 补齐缺失歌曲，并以 100 首为一批获取详情。
- 白名单校验放在缓存读取之前，避免缓存命中绕过来源限制。
- 鉴权语义对齐原项目：只对 `url` / `pic` / `lrc` 强制校验 `auth`，`song` / `playlist` / `album` 只负责生成带签名的二级链接。
- 如果启用了 `AUTH_ENABLED`（或直接配置了 `AUTH_SECRET`），会对 `url` / `pic` / `lrc` 生成 HMAC-SHA256 `auth` 参数；缺失或错误签名会返回 `403 {"error":"非法请求"}`。
- 缓存使用 `caches.default`，缓存键会包含 `type`、`server`、`id`、`DEFAULT_BR`、`PICSIZE`、`LRCTYPE`。
- 网易云 Cookie 使用顺序是 KV 优先，其次 `NETEASE_COOKIE` Secret，最后内置默认 Cookie。

## 已知限制

- 网易云加密逻辑已经迁到 Worker 里，但仍依赖上游接口可用性。
- `playlist` 和 `album` 暂不支持 QQ 音乐。
- 原 PHP 仓库没有网易云 Cookie 续签代码；这里新增的是 Worker 侧的网页端 Cookie 刷新逻辑。
- QQ 音乐部分歌曲可能依赖可用 Cookie。
- 当前没有做请求限流；如果要继续收敛公开访问，建议后续接入 Cloudflare Rate Limiting 或 Turnstile。

# RSSHub Config Updater / CookieCloud Sync Service

简体中文 | [English](/README.EN.md)

基于 [easychen/CookieCloud](https://github.com/easychen/CookieCloud) 的 Cookie 自动同步与解析工具，用于解决部分网站 Cookie 过期时间短、手动更新环境变量繁琐的问题。

支持两种运行模式，且**零第三方依赖**（仅使用 Node.js 原生 `node:crypto` 与 `node:http`，同时兼容 CookieCloud `legacy` 与 `aes-128-cbc-fixed` 两种端对端加密格式）：

- **独立 HTTP API 模式（推荐）**：完全脱离 RSSHub 独立部署，定时从 CookieCloud 拉取解密并按规则提取，通过带 Token 鉴权的 HTTP API 提供给任意下游服务（如签到脚本、爬虫、自建服务等）。
- **RSSHub 同容器模式（兼容旧版）**：挂载到 RSSHub 容器中，定时热更新 RSSHub 内存配置。

> **注意**：本仓库尚未覆盖所有站点规则，欢迎提交 Issue 请求适配，或参照 [贡献](#贡献) 在 `libs/cookies/` 新增规则并创建 PR。

---

## 原理

当目标网站 Cookie 过期时，在浏览器中重新登录后，通过浏览器扩展将加密 Cookie 同步至 [easychen/CookieCloud](https://github.com/easychen/CookieCloud)；本服务定时拉取、本地端对端解密，并依据 `libs/cookies/*.js` 的域名/名称/路径过滤规则（自动忽略已过期 Cookie）提取出标准键值，供 HTTP API 或 RSSHub 消费。

---

## 独立部署（推荐，不依赖 RSSHub）

### 1. 快速启动（Docker Compose，默认自建官方 CookieCloud）

仓库内置 [Dockerfile](/Dockerfile) 与 [docker-compose.yaml](/docker-compose.yaml)，默认同时拉起官方 `easychen/cookiecloud:latest` 与独立同步服务 `cookiecloud-sync`：

1. 复制环境变量模板并编辑配置（若使用群晖 NAS 等不会自动创建挂载目录的环境，同时确保 `cookiecloud-data` 目录已存在）：
   ```bash
   cp .env.example .env
   mkdir -p cookiecloud-data
   ```
   至少配置 `COOKIE_CLOUD_UUID`、`COOKIE_CLOUD_PASSWORD` 以及随机强密码 `SYNC_API_TOKEN`（可用 `openssl rand -hex 24` 生成）。
   > 仓库已内置 `cookiecloud-data/.gitkeep`；若你是单独复制 `docker-compose.yaml` 部署，或遇到 `Bind mount failed: '.../cookiecloud-data' does not exist`，请先手动创建该目录并确保容器对其有读写权限。
2. 构建并启动服务：
   ```bash
   docker compose up -d --build
   ```
3. 在浏览器 CookieCloud 插件中填写服务器地址 `http://<你的服务器>:8088`、对应的 UUID 与密码，手动点击同步上传一次。
4. 验证服务状态与接口：
   ```bash
   curl http://127.0.0.1:8089/health
   curl -H "Authorization: Bearer $SYNC_API_TOKEN" http://127.0.0.1:8089/cookies
   ```

> **使用已有外部 CookieCloud 服务**：将 `.env` 中的 `COOKIE_CLOUD_HOST` 改为外部 CookieCloud 地址（如 `https://your-cookiecloud.example.com`），然后仅启动同步服务即可：
> ```bash
> docker compose up -d --build --no-deps cookiecloud-sync
> ```

### 2. 本地 Node.js 直接运行（无需 `npm install`）

要求 Node.js `>= 18`：

```bash
export COOKIE_CLOUD_HOST="http://127.0.0.1:8088"
export COOKIE_CLOUD_UUID="your-uuid"
export COOKIE_CLOUD_PASSWORD="your-password"
export SYNC_API_TOKEN="your-secret-token"
npm start
```

### 3. 独立模式环境变量

完整模板见 [.env.example](/.env.example)：

| 变量名称 | 说明 | 示例 | 默认值（留空为必填） |
| --- | --- | --- | --- |
| `COOKIE_CLOUD_HOST` | CookieCloud 服务地址（兼容 `COOKIE_CLOUD_URL`） | `http://cookiecloud:8088` | Compose 默认 `http://cookiecloud:8088` |
| `COOKIE_CLOUD_UUID` | CookieCloud 用户 KEY（UUID） | `your-uuid` | 必填 |
| `COOKIE_CLOUD_PASSWORD` | CookieCloud 端对端加密密码 | `your-password` | 必填 |
| `COOKIE_CLOUD_INTERVAL` | 定时拉取间隔（秒，最小 1） | `1800` | 代码默认 `3600` / Compose 默认 `1800` |
| `COOKIE_CLOUD_DEBUG` | 设为 `true` 时在日志中打印详细同步值 | `false` | `false` |
| `COOKIE_CLOUD_PORT` | 自建 CookieCloud 宿主机映射端口 | `8088` | `8088` |
| `SYNC_HOST` | HTTP API 进程监听地址 | `0.0.0.0` | `0.0.0.0` |
| `SYNC_BIND_ADDRESS` | Compose 映射到宿主机的绑定地址 | `127.0.0.1` | `127.0.0.1` |
| `SYNC_PORT` | HTTP API 监听/映射端口 | `8089` | `8089` |
| `SYNC_API_TOKEN` | HTTP API 访问鉴权 Token | `random-hex-token` | Compose 必填（直接运行留空则不鉴权并告警） |

### 4. HTTP API 规范

- **鉴权方式**：除 `GET /health` 外，所有接口均需通过以下任一请求头传入 `SYNC_API_TOKEN`（服务端使用常量时间比较校验）：
  - `Authorization: Bearer <SYNC_API_TOKEN>`
  - `X-API-Token: <SYNC_API_TOKEN>`
- **安全与缓存策略**：
  - 所有响应均包含 `Cache-Control: no-store`，避免代理缓存敏感 Cookie。
  - 若某次定时/手动拉取上游失败，服务会保留**上一次成功缓存的 Cookie** 并将 `/health` 标记为 `degraded`，不会清空现有可用数据。
  - 并发调用 `POST /sync` 或 `?refresh=1` 时会自动合并为同一次上游请求。

#### 接口列表

| 方法与路径 | 鉴权 | Query 参数 | 说明 |
| --- | --- | --- | --- |
| `GET /health` | 否 | 无 | 健康检查，仅返回运行状态、上次同步时间与键数量（不泄露任何 Cookie） |
| `GET /cookies` | 是 | `refresh=1`（或 `remote=1`） | 返回所有已解析键值对 JSON；传 `refresh=1` 会先同步再返回 |
| `GET /cookies/:key` | 是 | `format=text`、`refresh=1` | 返回单个键 JSON；传 `format=text` 直接返回纯文本值 |
| `POST /sync` | 是 | 无 | 立即触发一次 CookieCloud 拉取、解密与规则解析 |

#### 响应示例

- `GET /health`（`200`）
  ```json
  {
    "status": "ok",
    "syncedAt": "2026-12-01T06:30:00.000Z",
    "keyCount": 3,
    "hasError": false
  }
  ```
  > `status` 取值：`waiting`（尚未完成首次同步）、`ok`（正常）、`degraded`（最近一次同步失败，仍保留上次缓存）。

- `GET /cookies`（`200`）
  ```json
  {
    "syncedAt": "2026-12-01T06:30:00.000Z",
    "cookies": {
      "ANYROUTER_SESSION": "...",
      "ANYROUTER_REFRESH_TOKEN": "...",
      "ANYROUTER_COOKIES": "new_api_refresh=...; session=...; new_api_has_session=1;"
    }
  }
  ```

- `GET /cookies/:key`（`200` JSON / `format=text` 纯文本）
  ```json
  {
    "key": "ANYROUTER_REFRESH_TOKEN",
    "value": "...",
    "syncedAt": "2026-12-01T06:30:00.000Z"
  }
  ```

- `POST /sync`（成功 `200` / 上游失败 `502`）
  ```json
  {
    "ok": true,
    "syncedAt": "2026-12-01T06:30:00.000Z",
    "keys": ["ANYROUTER_SESSION", "ANYROUTER_REFRESH_TOKEN", "ANYROUTER_COOKIES"],
    "changedKeys": ["ANYROUTER_REFRESH_TOKEN"]
  }
  ```

- 常见错误状态码：`400`（URL 键名编码非法）、`401`（缺少或错误的 Token）、`404`（路径或键名不存在）、`405`（HTTP 方法不允许）、`502`（上游 CookieCloud 拉取或解密失败）。

#### 调用示例

```bash
# 获取全部已解析 Cookie（JSON）
curl -H "Authorization: Bearer $SYNC_API_TOKEN" \
  "http://127.0.0.1:8089/cookies"

# 获取单个键的纯文本值（适合 Shell / 定时脚本直接使用）
curl -H "Authorization: Bearer $SYNC_API_TOKEN" \
  "http://127.0.0.1:8089/cookies/ANYROUTER_REFRESH_TOKEN?format=text"

# 先实时刷新再读取
curl -H "X-API-Token: $SYNC_API_TOKEN" \
  "http://127.0.0.1:8089/cookies/ANYROUTER_COOKIES?refresh=1&format=text"

# 手动触发一次全量同步
curl -X POST -H "Authorization: Bearer $SYNC_API_TOKEN" \
  "http://127.0.0.1:8089/sync"
```

#### 同 Docker 网络跨容器消费

`docker-compose.yaml` 创建了名为 `cookie-net` 的桥接网络。其他容器（如签到或采集服务）只需加入该外部网络，即可直接通过内网地址 `http://cookiecloud-sync:8089` 访问，无需将 `8089` 暴露到公网：

```yaml
services:
  my-worker:
    image: your-service:latest
    environment:
      COOKIE_API_URL: http://cookiecloud-sync:8089
      COOKIE_API_TOKEN: ${SYNC_API_TOKEN}
    networks:
      - cookie-net

networks:
  cookie-net:
    external: true
```

### 5. 安全与运维建议

- **端口暴露**：`cookiecloud-sync` 默认仅绑定宿主机 `127.0.0.1:8089`，请勿将其直接裸露在公网；自建 CookieCloud 的 `8088` 端口若需从公网同步，建议通过 Nginx/Caddy 套 HTTPS 反向代理。
- **动态增改规则**：`docker-compose.yaml` 已将 `./libs/cookies` 只读挂载至容器 `/app/libs/cookies`，新增或修改站点规则文件后执行 `docker compose restart cookiecloud-sync` 即可生效，无需重新构建镜像。

---

## 内置站点规则

目前 `libs/cookies/` 已内置以下站点规则（所有规则均自动忽略已过期 Cookie）：

| 规则文件 | 目标域名 | 输出键名 | 说明 |
| --- | --- | --- | --- |
| [anyrouter.js](/libs/cookies/anyrouter.js) | `anyrouter.top` | `ANYROUTER_SESSION`、`ANYROUTER_REFRESH_TOKEN`、`ANYROUTER_COOKIES` | 精确区分路径，排除短时 WAF Cookie |
| [bilibili.js](/libs/cookies/bilibili.js) | `bilibili.com` | `BILIBILI_COOKIE_<DedeUserID>` | 根据 `DedeUserID` 动态生成键名 |
| [javdb.js](/libs/cookies/javdb.js) | `javdb.com` | `JAVDB_SESSION` | 提取 `_jdb_session` |
| [weibo.js](/libs/cookies/weibo.js) | `weibo.cn` | `WEIBO_COOKIE` | 提取域名下全部有效 Cookie |
| [xiaohongshu.js](/libs/cookies/xiaohongshu.js) | `xiaohongshu.com` | `XIAOHONGSHU_COOKIE` | 提取域名下全部有效 Cookie |
| [zhihu.js](/libs/cookies/zhihu.js) | `zhihu.com` | `ZHIHU_COOKIES` | 组合 `z_c0`、`__zse_ck`、`d_c0` |

---

## AnyRouter 认证 Cookie 同步

[libs/cookies/anyrouter.js](/libs/cookies/anyrouter.js) 会将 `anyrouter.top` 域名的非过期认证 Cookie 映射为以下键值（自动排除 `acw_tc`、`cdn_sec_tc`、`acw_sc__v2` 等短时 WAF Cookie）：

- `ANYROUTER_SESSION`：`path` 为 `/` 的旧版 `session` Cookie（向后兼容）
- `ANYROUTER_REFRESH_TOKEN`：`path` 为 `/api/user/auth` 的新版 New-API `new_api_refresh` Cookie
- `ANYROUTER_COOKIES`：`session`、`new_api_refresh`、`new_api_has_session` 组合 Cookie 字符串

> **说明**：`anyrouter.top` 新版鉴权会在接口请求中使用短期 Bearer JWT（`Authorization: Bearer ...`），由浏览器通过 `POST /api/user/auth/refresh` 配合 `new_api_refresh` 轮换获取。本仓库仅同步 CookieCloud 中的原始 Cookie，**不主动调用刷新接口**，以免轮换导致浏览器侧登录态失效。

配合 `anyrouter-check-in` 使用时，有两种方式可选：
1. **通过本服务 HTTP API 获取**：请求 `GET http://cookiecloud-sync:8089/cookies/ANYROUTER_REFRESH_TOKEN?format=text` 或 `GET /cookies/ANYROUTER_COOKIES`，无需在签到端重复维护解密和过滤规则。
2. **直连 CookieCloud**：在签到仓库配置同一组 `COOKIE_CLOUD_HOST`、`COOKIE_CLOUD_UUID`、`COOKIE_CLOUD_PASSWORD`，直接从 CookieCloud 拉取并解密。

---

## RSSHub 同容器模式（兼容旧版）

如果你仍希望将本仓库直接嵌入 RSSHub 容器以热更新 RSSHub 内存配置：

1. 自行部署 [easychen/CookieCloud](https://github.com/easychen/CookieCloud)。
2. 将本仓库根目录映射为 RSSHub 镜像中的 `/app/cookiecloud`。
3. 添加环境变量：

   | 变量名称 | 含义 | 示例 | 默认（留空则为必填） |
   | --- | --- | --- | --- |
   | `COOKIE_CLOUD_HOST` | CookieCloud 服务器地址 | `http://cookiecloud:8088` | |
   | `COOKIE_CLOUD_UUID` | 用户 KEY · UUID | `uuid` | |
   | `COOKIE_CLOUD_PASSWORD` | 端对端加密密码 | `password` | |
   | `COOKIE_CLOUD_INTERVAL` | 更新间隔时间（单位：秒） | `3600` | `3600` |
   | `COOKIE_CLOUD_DEBUG` | 设为 `true` 时允许路由 `/cookiecloud/:keys?` 返回配置值 | `true` | `false` |
4. 修改 RSSHub 容器启动命令为 `node /app/cookiecloud/index.js`。
5. 日志中出现 `CookieCloud loaded.` 即为加载成功。

示例：

```yaml
services:
  rsshub:
    image: diygod/rsshub:chromium-bundled
    restart: always
    ports:
      - 1200:1200
      - 4651:4651
    env_file: stack.env
    volumes:
      - ./cookiecloud:/app/cookiecloud
    environment:
      COOKIE_CLOUD_HOST: 'http://cookiecloud:8088'
      COOKIE_CLOUD_UUID: 'rsshub'
      COOKIE_CLOUD_PASSWORD: 'rsshub-pwd'
      COOKIE_CLOUD_INTERVAL: 3600
    command: ["node", "/app/cookiecloud/index.js"]
  cookiecloud:
    image: easychen/cookiecloud:latest
    volumes:
      - ./cookiecloud-data:/data/api/data
    restart: always
```

---

## 本地测试

项目使用 Node.js 内置测试运行器（`node:test`），零依赖即可执行全部单测与集成测试：

```bash
npm test
```

---

## 贡献

若需新增网站同步规则，请在 [libs/cookies](/libs/cookies) 目录下新建 `.js` 文件。

### 规则示例

- [小红书](https://docs.rsshub.app/zh/routes/social-media#%E5%B0%8F%E7%BA%A2%E4%B9%A6)
  ```js
  export default {
      "XIAOHONGSHU_COOKIE": [
          {
              "domain": "xiaohongshu.com"
          }
      ]
  };
  ```
- [javdb.com](https://docs.rsshub.app/zh/routes/multimedia#javdb)
  ```js
  export default {
      "JAVDB_SESSION": [
          {
              "domain": "javdb.com",
              "name": "_jdb_session"
          }
      ]
  };
  ```

### 字段说明

- 每个 JS 文件默认导出一个对象：`key` 为目标环境变量/接口键名，`value` 为规则数组。
- 数组中的规则会按顺序依次匹配；若未定义 `keyName`，在第一条规则命中后停止继续回退匹配。每条规则支持以下字段：

| 名称 | 类型 | 可选 | 含义 | 示例 |
| --- | --- | --- | --- | --- |
| `domain` | `string` | 否 | Cookie 所属域名（精确匹配该域名及其子域名，不会误匹配相似后缀域名） | `xiaohongshu.com` |
| `name` | `string \| string[]` | 是 | Cookie 名称；为 `string` 时精确匹配并返回其值；为 `string[]` 时收集存在的指定 Cookie 并拼接；留空时获取该域名下全部有效 Cookie | `_jdb_session`, `["z_c0", "__zse_ck", "d_c0"]` |
| `path` | `string` | 是 | Cookie 路径精确匹配，留空则不限制路径 | `/`, `/api/user/auth` |
| `keyName` | `(queryCookie) => string` | 是 | 动态计算最终输出键名的函数（参见 [libs/cookies/bilibili.js](/libs/cookies/bilibili.js)） | `(query) => \`BILIBILI_COOKIE_${uid}\`` |

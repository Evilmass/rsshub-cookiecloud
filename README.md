# RSSHub Config Updater

简体中文 | [English](/README.EN.md)

这个仓库用于解决某些网站 cookie 过期时间过短而 rsshub 更新 cookie 不太方便的问题。

**注意：此仓库暂未包含所有 cookie 同步方法，您可以提交 issue 请求适配。若您愿意贡献新的同步方法，请参照 [贡献](#贡献) 添加新的 JS 文件并创建 PR。**

## 原理

当 cookie 过期时，用户使用浏览器重新登录，然后利用 [easychen/CookieCloud](https://github.com/easychen/CookieCloud) 将 cookie 同步到 RSSHub 并更新配置。

尽管这种方法仍需要用户手动重新登陆，但相比原版仅能通过修改环境变量并重启的麻烦操作，这种方法已经有所进步。

## 独立部署（不依赖 RSSHub，HTTP API 模式）

本仓库支持完全脱离 RSSHub 独立运行：基于 Node.js 原生 `node:crypto` 与 `node:http`（零第三方依赖），定时从 CookieCloud 拉取解密并按 `libs/cookies/*.js` 规则解析，对外提供带 Token 鉴权的 HTTP API。

### 快速启动

1. 复制环境变量模板并填写配置：
   ```bash
   cp .env.example .env
   ```
   至少填写 `COOKIE_CLOUD_UUID`、`COOKIE_CLOUD_PASSWORD` 与 `SYNC_API_TOKEN`。
2. 启动服务（默认同时拉起官方 `easychen/cookiecloud:latest` 与独立同步服务 `cookiecloud-sync`）：
   ```bash
   docker compose up -d --build
   ```
3. 在浏览器 CookieCloud 插件中配置服务器地址 `http://<你的服务器>:8088` 以及对应的 UUID 和密码，手动同步一次。

### HTTP API 接口

除 `/health` 外，其余接口需携带 `Authorization: Bearer <SYNC_API_TOKEN>` 或 `X-API-Token: <SYNC_API_TOKEN>`：

| 方法与路径 | 说明 |
| --- | --- |
| `GET /health` | 健康检查（免鉴权，仅返回状态、同步时间与已解析键数量） |
| `GET /cookies` | 返回全部已解析键值 JSON（支持 `?refresh=1` 先拉取再返回） |
| `GET /cookies/:key` | 返回单个键值 JSON；附加 `?format=text` 返回纯文本；支持 `?refresh=1` |
| `POST /sync` | 立即触发一次 CookieCloud 同步与解析 |

示例：

```bash
curl -H "Authorization: Bearer $SYNC_API_TOKEN" \
  "http://127.0.0.1:8089/cookies/ANYROUTER_REFRESH_TOKEN?format=text"
```

## 食用方法（RSSHub 同容器模式）

1. 自行部署 [easychen/CookieCloud](https://github.com/easychen/CookieCloud)
2. 将本仓库根目录映射为 RSSHub 镜像中的 `/app/cookiecloud`。
3. 添加环境变量：

   | 变量名称                  | 含义                                          | 示例             | 默认（留空则为必填） |
   |-----------------------|---------------------------------------------|----------------|------------|
   | COOKIE_CLOUD_HOST     | CookieCloud 服务器地址                           | 127.0.0.1:8088 |            |
   | COOKIE_CLOUD_UUID     | 用户KEY · UUID                                | uuid           |            |
   | COOKIE_CLOUD_PASSWORD | 端对端加密密码                                     | password       |            |
   | COOKIE_CLOUD_INTERVAL | 更新间隔时间（单位：秒）                                | 3600           | 3600       |
   | COOKIE_CLOUD_DEBUG    | 设置为 true 时将允许路由 `/cookiecloud/:keys?` 返回配置值 | true           | false      |
4. 修改启动命令为 `node /app/cookiecloud/index.js`。
5. 日志中出现了 `CookieCloud loaded.` 即为加载成功。

示例（docker-compose.yaml）：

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
    image: easychen/cookiecloud:2023.01.20.16.39
    user: 1000:1001
    volumes:
      - ./data:/data/api/data
    restart: always
```

## AnyRouter 认证 Cookie 同步

`libs/cookies/anyrouter.js` 会将 `anyrouter.top` 域名的非过期认证 cookie 映射为以下进程环境变量（由现有 CookieCloud 定时任务自动更新，排除短时 WAF cookie）：

- `ANYROUTER_SESSION`：`path` 为 `/` 的旧版 `session` cookie（向后兼容）
- `ANYROUTER_REFRESH_TOKEN`：`path` 为 `/api/user/auth` 的新版 New-API `new_api_refresh` cookie
- `ANYROUTER_COOKIES`：`session`、`new_api_refresh`、`new_api_has_session` 组合 cookie 字符串

说明：`anyrouter.top` 新版鉴权会在接口请求中使用短期 Bearer JWT（`Authorization: Bearer ...`），由浏览器通过 `POST /api/user/auth/refresh` 配合 `new_api_refresh` 轮换获取。本仓库仅同步 CookieCloud 中的原始 cookie，不主动调用刷新接口，以免轮换导致浏览器侧登录态失效。

配合 `anyrouter-check-in` 使用时，在签到仓库配置同一组 `COOKIE_CLOUD_HOST`、`COOKIE_CLOUD_UUID`、`COOKIE_CLOUD_PASSWORD`。签到脚本可直接从 CookieCloud 拉取并解密 `anyrouter.top` 的 `new_api_refresh` / `session` 等 cookie，在需要时自行换取短期访问令牌。

## 贡献

当您希望贡献一个网站的同步方法，您需要在 [cookiecloud/cookies](/libs/cookies) 中添加 JS 文件。

以下是一些 JSON 示例：

+ [小红书](https://docs.rsshub.app/zh/routes/social-media#%E5%B0%8F%E7%BA%A2%E4%B9%A6)
   ```js
   export default {
       "XIAOHONGSHU_COOKIE": [
           {
               "domain": "xiaohongshu.com"
           }
       ]
   }
   ```
+ [javdb.com](https://docs.rsshub.app/zh/routes/multimedia#javdb)
   ```js
   export default {
       "JAVDB_SESSION": [
           {
               "domain": "javdb.com",
               "name": "_jdb_session"
           }
       ]
   }
   ```

示例说明：

+ 每个 JS 文件导出一个 object，key 是 RSSHub 所需的环境变量名称，value 是一个 array。
+ array 中每个 item 为一个匹配规则，将会按顺序依次匹配，直到匹配成功。每个 item 为一个 object，包含以下字段：

  | 名称     | 类型           | 可选 | 含义                                                                                                     | 示例                                             |
  |--------|--------------|----|--------------------------------------------------------------------------------------------------------|------------------------------------------------|
  | domain | string       | 否  | Cookie 所属域名（支持匹配主域及其子域）。                                                                        | `xiaohongshu.com`                              |
  | name   | string/array | 是  | Cookie 名称，当 Cookie 名称完全一致时视为匹配成功；若为 array 则代表需要同时获取多个 name 的 cookie，存在至少一个即视为匹配成功；若留空则代表获取域名下所有 Cookie。 | `_jdb_session`, `["z_c0", "__zse_ck", "d_c0"]` |
  | path   | string       | 是  | Cookie 路径精确匹配，留空则不限制路径。                                                                           | `/`, `/api/user/auth`                          |

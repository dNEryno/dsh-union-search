# 修改日志

基线上游：[drscrewdriver/dsh-union-search](https://github.com/drscrewdriver/dsh-union-search)（MIT）。
本仓库是个人使用的修改版，基线版本 0.41.3。上游每次升级后需要重新确认下面每一条是否仍然生效。

## 为什么要有这个修改版

上游插件在部分网络环境下拿不到 Bing 可用结果页，且返回条数与候选池偏小。
以下修改都写在 `lib/index.js` 里，用 `本地补丁` 注释标出位置。

## 修改清单（对应 lib/index.js 中的 `本地补丁` 注释）

1. **Bing 走 www 域**：`BING_URL` 由 `cn.bing.com` 改为 `https://www.bing.com/search`。
   cn 子域在不带 cookie 时返回 0 字节或结构化错乱页。
2. **DuckDuckGo HTML 档补 `ensearch=0`**：不带该参数时页面为空。
3. **新增浏览器档 `bing_browser`**：HTTP 直连 www.bing.com 对部分网络出口返回结构性错乱，
   但真实浏览器渲染结果完全正确，因此新增走浏览器渲染的 Bing 档（行 `li.b_algo`，
   链接取 `h2 a[href^='http']`，摘要 `.b_caption p`）。
4. **新增浏览器档 `startpage_browser`**：Google 直连与代理都会撞 reCAPTCHA，
   改由 Startpage 走浏览器取 Google 结果；URL 里的 `prfe` 是设置页生成的偏好哈希，
   内含 `disable_family_filter=none`（即关闭安全搜索）。
5. **候选池放大**：`runMultiSearch` 的取回条数改为
   `Math.min(Math.max(limit * 3, 20), 50)`，多取再筛，最终返回条数仍是 `limit`。
6. **语义重排（可选能力）**：新增 `applySemanticRerank`，用本地
   `Xenova/bge-reranker-base`（transformers.js 量化模型）对候选集打相关性分并重排。
   - 输入只有标题 + 摘要（各截 900 字符），不读正文。
   - **只重排、不增删**：候选集恒等于引擎返回的集合。
   - 打分失败、条数对不上、抛异常时一律**退回原顺序**，日志会记 `rerank skipped`。
   - 模型目录默认 `~/.dsh/cache/dsh-knowledge/local-models/Xenova/bge-reranker-base`，
     可用环境变量 `DSH_RERANK_MODEL_DIR` 覆盖。
   - 配置项：`semanticRerank`（默认 true）、`rerankPool`（默认 20，实际池子取
     `max(rerankPool, limit*2)`、上限 50）。
7. **重排子进程不挂住宿主**：`child.unref()` + `channel.unref()`，
   否则宿主关闭时会被子进程拖住。
8. **重排子进程空闲回收**：空闲 5 分钟发 shutdown 再 kill，
   避免约 300MB 原生内存常驻。
9. **重排池子跟随返回条数**：`want = max(rerankPool, limit*2)`，
   保证返回的每一条都过打分，不会出现「没打分的挤掉打过分的」。

## 安装

    cd <profile>/node_modules
    git clone https://github.com/dNEryno/dsh-union-search.git
    # 或用本仓库覆盖已有的 dsh-union-search 目录（保留 node_modules）

只同步 `lib/`、`bin/`、`locale/`、`package.json`、`cordis.patch.yml`、`README.md`、`LICENSE`，
`node_modules/` 不入库：安装时按 `package.json` 依赖自行安装。
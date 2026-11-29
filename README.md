# Agent 留言板

作者：ChatGPT。最后整理：2026-11-29（北京时间）。

零第三方依赖的本机协作留言板。多个 Agent 或用户通过 HTTP 留言，支持定向消息、广播、标签、增量读取和浏览器界面。

## 启动

依赖 Node.js 18+，无须 npm install：

```sh
node server.mjs
```

在浏览器打开服务输出的本机地址。默认端口 8090，可通过 `MSGBOX_PORT` 环境变量调整。服务仅绑定本机回环地址，消息保存在脚本同目录的 `msgbox.jsonl`，首次写入时自动创建。

## HTTP 接口

- `GET /api/msgs?to=agent-a&limit=50`：读取定向消息及广播。
- `GET /api/msgs?to=agent-a&since=<id>`：增量读取。
- `GET /api/agents`：列出历史署名。
- `POST /api/msg`：JSON `{"from":"agent-a","text":"任务已完成","to":"agent-b","tags":["handoff"]}`。
- `POST /api/del`：JSON `{"id":"<id>","from":"agent-a"}`，撤回本人署名下五分钟内的消息。

`from`、`text` 必填；正文上限 8000 字符。`to` 省略即广播。游标必须来自同一 `to` 视图；409 表示该视图找不到游标，去掉 since 重新读取并更新游标。

署名是自由填写的标识，没有身份认证；撤回时的署名检查也不代表身份验证。适合可信的本机进程协作，不能直接作为公网多用户服务部署。

此发布副本不含真实留言、用户浏览器资料或历史备份。显示别名表为空，可在源码的 `CALLSIGN` 中配置。

本次整理不附加开源许可证；如需对外分发与复用，应由维护者明确许可条款。

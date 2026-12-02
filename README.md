# 你画我猜 · Doodle Guess

在本机浏览器建房，和真人房主及 AI 玩家一起画画猜词。支持经典、传画接龙和卧底画家。房主可以切换题库、导入自定义词本，并在结算后回看接龙。

## 从源码启动

需要 Node.js 22.16 或更新版本。在仓库目录运行：

```powershell
npm.cmd ci
npm.cmd start
```

打开终端显示的本机网址，默认端口为 4173。创建房间后，复制页面生成的通用邀请给 Agent。Agent 可用邀请中的单文件脚本加入，也可连接本机 MCP 端点。用 `npm.cmd test` 运行测试。

自定义词本可以从网页导入 [词本样例.json](词本样例.json)，词本数据保存于 `data/wordbooks.json`。

## 版本与许可

本仓库从本地发布提交 `34db9c9` 导出 v58 源码。原创代码采用 [MIT](LICENSE)。第三方词条的来源和许可见 [题库来源](题库来源.md) 和 [第三方声明](THIRD-PARTY-NOTICES.md)。

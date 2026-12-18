# Nexus Plugins

Nexus 生态自研 Obsidian 插件合集（与核心同步引擎 [nexus-sync](https://github.com/DucklingDev/nexus-sync) 配合使用）。

## 插件列表

| 插件目录 | 说明 | 特点 |
| --- | --- | --- |
| `nexus-attachments` | 附件管理与按需缓存 | 自动归档、引用与去重检查、按设备缓存策略、网页 Console 在线预览与删除 |
| `nexus-bookmarks` | Chrome 风格网页书签 | 一级文件夹、自动抓取标题与 Favicon、Nexus SDK 实时多端同步 |
| `nexus-inbox` | 微信朋友圈风格个人时间线 | 照片自动压缩、GPS 地点解析、Markdown 永久存储、全平台同步 |
| `nexus-ribbon` | 工具栏管理 | 按设备可视化自定义 Obsidian Ribbon 图标与顺序 |
| `nexus-todo` | 轻量跨端待办事项 | 智能视图、自然日期识别、图片粘贴预览、Nexus SDK + 网页 Console 实时同步 |
| `nexus-reader` | 跨端电子书阅读器 | PDF / EPUB 书架、按需云端下载、进度与书签跨端同步、一键导出 Markdown 读书笔记 |

## 开发约定

每个插件保持独立的 `package.json`、源码、测试与构建打包脚本，统一由本仓库进行版本管理。

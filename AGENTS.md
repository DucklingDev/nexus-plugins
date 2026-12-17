# 插件开发约定

每个新插件都在 plugins/ 下新建独立文件夹开发，与 nexus、nexus-bookmarks、nexus-inbox 同级。源码、测试、构建配置和发布包都放在各自的插件目录里。除非用户明确要求修改 Nexus Sync，否则通过现有 SDK 或接口集成，不把新插件的代码写进 nexus/。

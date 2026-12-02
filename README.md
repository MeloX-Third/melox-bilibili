# MeloX Bilibili

访客试用版提供视频搜索、音轨解析和分 P 页面。从歌曲菜单或播放器菜单打开「视频分 P」，选择一项播放。媒体地址受清单内的 CDN 域名限制。

`npm test` 运行模拟接口测试，`npm run build` 生成 `dist/melox-bilibili-0.1.4.0.melox-plugin`。在 MeloX 的音乐源插件页导入。

在支持单域名 Cookie 的宿主中，可通过插件账号页导入自己账号的 `SESSDATA` 值。插件可读取本人创建及收藏的收藏夹和合集。收藏夹详情按视频分页，部分视频的分 P 可通过歌曲菜单完整查看。扫码登录、歌词关联、定向流量和旧数据接管仍待迁移。需要在真实设备上验证平台接口及 CDN 覆盖范围。

插件源码使用 GPL-3.0-only。打包脚本许可见 `BUILD-SCRIPT-LICENSE`。

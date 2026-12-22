# 相对上游 v1.0.2 的定制功能

本仓库是 [maotoumao/MusicFree](https://github.com/maotoumao/MusicFree) 的个人定制分支（分支 `upgrade/v1.0.2`）。
基线 = 上游 master `5567ef4`（**v1.0.2**，完全重写版：RN 0.88 / 新架构 / jotai + react-query / 自研播放器 / 分层 depcruise）。
下面列出相对上游**新增或改造**的功能，每个功能对应一个 commit，上游发新版时按同一顺序 cherry-pick 即可。

> 仅 Android，已在本机 arm64 release 包上验证。`android/gradle.properties` 的堆内存调整与
> `android/build_direct.bat` 属于本机构建适配，不是功能。

## 功能一览

| # | 功能 | commit | 要点 |
|---|---|---|---|
| 1 | 切歌自动跟随 | `b26c309` | 换歌时当前曲不在可视区才滚；点歌不触发（被点的行必然在可视区）。歌单/集合详情、本地音乐、下载已完成启用 |
| 2 | 长按标题回到顶部 | `b26c309` | 歌单/集合标题 350ms 长按 → 列表滚到顶；三语 a11y 文案 |
| 3 | 点源标签换源 | `0bee5f1` | 源标签（View responder 接管，避开外层行点击）→ `SwitchSourcePanel`：自动搜「歌名 歌手」、行=试听、行尾=原地替换。`core/playlist` 的 `replaceMusicInLocalPlaylist` 保位置 / 加入时间，撞键不重复 |
| 4 | 横屏分屏双栏首页 | `343ec8f` | 横屏首页拆成首页栏 + 歌单栏；`row` / `row-reverse` 对调左右（不交换子树，避免丢滚动）；歌单栏记忆（`app.lastSplitSheetId`）与左右方向（`app.splitPlaylistOnLeft`）沿用旧键；启动恢复自动定位到正在播放那行 |
| 5 | 横屏歌单栏收尾 | `7823a30` | 左栏底部按迷你播放条高度垫底（不再被车机 dock / 手势条盖住）；标题栏「批量管理」入口 → `MusicSelection`；横屏行高「超密档」（`ListItem` / `MusicRow` 的 `compact`）；横屏首页入口压成图标条与 Tab 同行；首页歌单点播时**没有本地文件才自动下载** |
| 6 | 本地下载文件索引与角标 | `d7f2d6c` | `core/songFiles` 扫下载目录（宽匹配：文件名含规范化歌名，兼容 1.0.x `歌名 - 歌手` / 0.6.x `源@id@歌名@歌手` / 裸歌名）；行上数字角标 → `DownloadFilesPanel`（点行试听、行尾图标指定该歌使用哪个文件、删除、TagLib 实测时长）；「指定使用文件」存 MMKV `App.SongFileOverride`，键 = `mediaKey` |
| 7 | 播放同名兜底 + 自动关联 | `c24e2a8` | 本地锚点全部失效时，按歌名（+歌手）在下载目录找同名文件播放，命中即写回播放锚点 + 指定使用文件；找不到才走联网解析 |
| 8 | 下载侧兜底 | `a95c71e` | 下载解析顺序 = 本插件按音质回退 → 内嵌音源 / 直链 → 其他启用插件的相似歌换源（开关复用 `basic.tryChangeSourceWhenPlayFail`，与播放侧同口径）；失败记录再次点播会重新排队（不再永久钉死）；下载入账成功后 toast「下载成功：{歌名}」 |
| 9 | 歌曲 WebDAV 备份 / 恢复 | `7c38a85` | 与通用备份的 WebDAV 配置相互独立（`songBackup.webdav.*`，默认目录 `/MusicFree/SongBackup`）；按磁盘完整文件名精确比对差异：备份只传远端没有的，恢复只下本地缺或大小不一致的；原生流式下载（>4MB 走 Range 分片）、可取消（删半成品）、限速/速度计；进度面板 + 设置面板 + 备份恢复页入口 |
| 10 | 装配与三语 i18n | `1b81248` | `app/container.ts` 注入 `songFiles` / `songBackup` / 下载完成回调；`zh-CN` / `zh-TW` / `en-US` 文案补齐 |
| 11 | 测试超时放宽 | `50fd0b3` | `legacyDownload.batch.test.ts` 的规模用例（1 万文件 + 2000 旧命名）本机单跑 ≈29.9s，超时 30s → 60s，断言未改 |

## 上游 v1.0.2 已自带（**未**重复做）

定位当前播放、已下载标记、下载管理（失败重试 / 完成面板）、通用「备份与恢复」（文本数据）、
播放失败自动换源、下载文件名规则 `歌名 - 歌手`（`core/download/transfer/identity.ts`）、
0.6.x 旧命名迁移（`core/localMusic/legacyDownload.ts`）等。

## 主要新增 / 修改位置

- 新增：`src/core/songFiles/`、`src/core/songBackup/`、`src/infra/songWebdav.ts`、`src/utils/songFileMatch.ts`、
  `src/widgets/overlays/{SwitchSourcePanel,DownloadFilesPanel,SongWebdavPanel,SongBackupProgressPanel}.tsx`、
  `src/pages/home/components/SplitPlaylistPane.tsx`
- 修改（core）：`core/player/sourceResolver.ts`、`core/download/transfer/{source,scheduler}.ts`、
  `core/download/index.ts`、`core/playlist/{index,musicCollection,types}.ts`、`core/config/types.ts`、`core/localMusic/index.ts`
- 修改（UI）：`pages/home/index.tsx`、`pages/home/components/HomeEntries.tsx`、`pages/backupRestore/index.tsx`、
  `widgets/MusicRow.tsx`、`widgets/overlays/MusicItemOptionsPanel.tsx`、`components/ui/{MediaList,ListItem}.tsx`、
  `components/ui/locateCurrent/useLocateCurrent.ts`、`widgets/musicCollectionDetail/{CollectionHeader,CollectionSidePane,MusicCollectionDetail}.tsx`、`i18n/locales/*.json`、`app/container.ts`

## 约束（改这些代码时注意）

- **分层**：`core/` 不能 import UI（depcruise 强制）；toast 之类副作用接在 `app/container.ts`。
- `core` 单例通过 `instance.ts` 的 live-binding + `provideXxx()` 装配（测试里未装配需能退化不抛）。
- 浮层统一 `definePanel`（`@/components/overlay`）+ 导出 `showXxxPanel`，放 `src/widgets/overlays/` 即生效。
- 行内小按钮（源标签 / 数字角标）要用底层 responder 接管点击，否则会被外层行点击吃掉。
- 新增图标名必须存在于 `src/components/ui/icons.generated.ts` 的 `IconName`，否则 `iconMap[name]` 为 undefined，启动即崩。
- 新增 i18n 文案必须 `zh-CN` / `zh-TW` / `en-US` 三语同步。
- 歌曲备份比对口径 = **磁盘完整文件名精确相等**（不做模糊匹配）；`infra/songWebdav.ts` 的 `fileUrl()` 传**未编码原始路径**（webdav 库会统一编码，自己再编一次就成双重编码 → 404）。
- 改完跑：`npx tsc --noEmit`、`npx eslint src`、`npx depcruise src`、`npx jest`。

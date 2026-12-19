# 桌面仪表盘（GNOME Shell 50 扩展）

![桌面仪表盘截图](docs/images/desktop-widget.png)

一个原生 GNOME Shell 桌面挂件：把**时钟、系统状态、日程和便签**直接放在桌面层。
它不会常驻任务栏，也不会抢占焦点；打开普通应用窗口时会自动让位。

## 功能亮点

- **时钟**：当前时间、日期与星期
- **系统状态**：CPU、内存、根分区磁盘占用（进度条 + 数值）
- **日程**：读取 `.ics` 日历，显示今天剩余及未来几天的安排，支持新建、编辑、删除与重复日程
- **便签**：桌面即时便签，点击即可用系统默认文本编辑器修改，保存后挂件自动刷新
- **原生轻量**：GJS/ESM 编写，无 Electron、无后台常驻服务，数据全部保存在本地
- **可定制**：拖动定位、四角停靠、隐藏区块、调整刷新间隔、切换日程来源

<p align="center">
  <img src="docs/images/desktop-widget-closeup.png" width="406" alt="桌面挂件细节">
</p>

> 截图中的日程和便签为演示数据。

扩展 UUID：`desktop-widget@local`，使用 ESM/GJS 编写。

> **兼容范围**：目前仅在 Ubuntu 26.04 LTS、GNOME Shell 50.1、Wayland 会话下测试；
> 其他 Ubuntu / GNOME Shell 版本未验证。日程编辑窗口需要 GTK4、libadwaita 与 Python GI
> （Ubuntu GNOME 桌面默认已安装）。

## 下载

- [下载最新版本（.zip 安装包）](https://github.com/Goodluckcat/desktop-widget/releases/latest)
- 或者克隆仓库后运行 `./install.sh`（见下文）

使用发布包安装：

```bash
gnome-extensions install --force desktop-widget@local.shell-extension.zip
# 注销并重新登录后启用（或运行下一行）
gnome-extensions enable desktop-widget@local
```

## 安装与启用

```bash
git clone https://github.com/Goodluckcat/desktop-widget.git
cd desktop-widget
./install.sh
```

`install.sh` 会：

1. 把扩展复制到 `~/.local/share/gnome-shell/extensions/desktop-widget@local/`
2. 把 `desktop-widget@local` 写入 `org.gnome.shell enabled-extensions`
3. 如果当前 Shell 已识别该扩展，尝试重新加载；否则提示注销重登

> **Wayland 注意**：GNOME Shell 50（Wayland）不会在运行中扫描新加入的扩展。
> 首次安装后需要 **注销并重新登录**，挂件才会自动出现；之后更新代码时，
> 若 `install.sh` 提示无法热重载，同样注销重登即可。

登录后验证：

```bash
gnome-extensions info desktop-widget@local     # 应显示 State: ENABLED
journalctl --user -b -g desktop-widget -o cat  # 排查运行日志
```

## 使用

| 操作 | 说明 |
| --- | --- |
| 拖动挂件 | 按住卡片空白处（标题、指标、分区分隔处）拖动；位置会保存到配置，且不会超出可用工作区 |
| 打开设置 | `gnome-extensions prefs desktop-widget@local` |
| 编辑日程 | 点击日程右侧“编辑”打开“日程管理”窗口：可新建、编辑、删除日程（标题、日期、全天、起止时间、重复：不重复/每天/每周/每月/每年） |
| 编辑便签 | 点击便签区域或“编辑”按钮，用默认应用（通常是“文本编辑器”）打开 `notes.txt`；保存后挂件自动更新 |
| 切换日程来源 | 在设置里填写自定义 `.ics` 文件路径，或留空自动选择 |
| 隐藏区块 | 在设置中关闭“系统状态 / 日程 / 便签”开关 |
| 重置位置 | 设置中“重置位置”，或切换“停靠角落” |

挂件与桌面图标（DING）同层但位于其上方，普通应用窗口出现时会自动盖住挂件，
不会抢占应用窗口的焦点或点击。

## 配置文件与数据位置

所有数据位于 `~/.local/share/desktop-widget/`（首次运行时自动创建）：

| 文件 | 用途 |
| --- | --- |
| `config.json` | 挂件配置 |
| `notes.txt` | 便签内容（纯文本，前 90 个字符显示在挂件中） |
| `schedule.ics` | 内置示例日程；留空日程来源时若没有真实日历则显示它 |

`config.json` 示例：

```json
{
  "x": null,
  "y": null,
  "corner": "top-right",
  "refresh": 2,
  "showMetrics": true,
  "showSchedule": true,
  "showNotes": true,
  "schedulePath": ""
}
```

- `x` / `y`：拖动后保存的坐标；为 `null` 时按 `corner` 停靠
- `corner`：`top-right` / `top-left` / `bottom-right` / `bottom-left`
- `refresh`：指标刷新间隔（秒，1–10）
- `showMetrics` / `showSchedule` / `showNotes`：各区块显示开关
- `schedulePath`：自定义 `.ics` 文件路径（留空表示自动）

配置、便签与日程文件在外部修改后会被文件监听自动加载，立即生效；
另有一个 15 秒的兜底刷新。

## 日程来源

优先级从高到低：

1. **自定义 `.ics` 路径**：设置中的“自定义 ICS 文件路径”。文件不存在时挂件显示
   “找不到自定义日程文件”；文件创建后会自动开始显示。
2. **Evolution 日历**：留空时读取
   `~/.local/share/evolution/calendar/system/calendar.ics`（仅当其中包含日程时）。
3. **内置示例**：`~/.local/share/desktop-widget/schedule.ics`，首次运行会生成两条示例日程
   （“团队晨会（示例日程）”“项目周会（示例日程）”），可直接编辑或删除后换成真实日历。

`.ics` 支持 `VEVENT`、`DTSTART`/`DTEND`（含全天 `VALUE=DATE`）、`SUMMARY`、`EXDATE`、
`RRULE`（DAILY / WEEKLY + BYDAY / MONTHLY / YEARLY）以及常见时区。

Evolution 日历为空时，在 Evolution 中新建日程后（写入 `calendar.ics`），挂件会自动切换过去。

**编辑日程**：

- 日程右侧“编辑”按钮会打开独立的 GTK4/Adw“日程管理”窗口。
- 当前使用本地示例/本地日程时，修改会写回 `~/.local/share/desktop-widget/schedule.ics`；
  设置了自定义 `schedulePath` 时写回该自定义文件（保留文件中其他日历属性与组件）。
- 若当前显示的是 Evolution 日历，点击“编辑”会提示改在 Evolution 中编辑，避免破坏 Evolution 数据。
- 编辑器写入采用临时文件原子替换，挂件监听到重命名事件后会立即刷新。

## 更新与卸载

```bash
# 更新代码（保留配置、便签与示例日程）
./install.sh

# 卸载扩展，保留 notes.txt / config.json
./uninstall.sh

# 卸载并删除全部数据
./uninstall.sh --purge
```

卸载后同样需要注销重登，运行中的 Shell 才会彻底释放已移除的扩展。

## 排查

- **扩展未出现**：确认已注销并重登；运行 `gnome-extensions info desktop-widget@local` 查看状态。
- **查看错误**：
  ```bash
  journalctl --user -b --no-pager -g 'desktop-widget|JS ERROR' -o cat
  ```
- **便签打不开编辑器**：确认已安装默认文本编辑器（如 `gnome-text-editor`）；
  也可直接编辑 `~/.local/share/desktop-widget/notes.txt`。
- **CPU 显示 0% 或跳动**：CPU 占用为两次采样间的差值，需要运行一个刷新周期后才有读数。
- **开发验证**：开发时通过 `gnome-shell --headless --wayland` 加临时截图扩展进行无头测试，
  测试脚本不包含在发布仓库中。

## 打包发布

可使用 GNOME 自带工具打包扩展（需在安装了 GNOME Shell 的环境中运行）：

```bash
gnome-extensions pack \
  --extra-source=ics.js \
  --extra-source=schedule_editor.py \
  --out-dir=dist desktop-widget@local
```

> `gnome-extensions pack` 默认只会自动打包部分入口文件，`ics.js` 与 `schedule_editor.py`
> 必须通过 `--extra-source` 显式加入，否则安装后会缺少模块。

生成在 `dist/` 中的 zip 可用于手动安装或提交到 [extensions.gnome.org](https://extensions.gnome.org/)。

## 许可证

本项目采用 **GPL-3.0-or-later** 许可证，详见 [LICENSE](LICENSE)。

## 项目结构

```
desktop-widget/
├── LICENSE
├── .gitignore
├── install.sh
├── uninstall.sh
├── README.md
├── docs/
│   └── images/             # README 截图
└── desktop-widget@local/
    ├── metadata.json      # 扩展元信息（UUID、shell-version: ["50"]）
    ├── extension.js       # 主实现：指标、时钟、日程、便签、拖动、堆叠、监听
    ├── ics.js             # .ics 解析与事件格式化
    ├── prefs.js           # Adw/Gtk4 首选项窗口
    ├── schedule_editor.py # GTK4/Adw 日程管理窗口（新建/编辑/删除）
    └── stylesheet.css     # 挂件样式
```

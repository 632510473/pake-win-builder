# pake-win-builder

基于 **Tauri v2（Pake 同款轻量内核）+ WiX Toolset (`zh-CN`)** 的 Windows `.msi` 安装包自动化构建仓库。

通过 GitHub Actions `workflow_dispatch` 接口接收业务参数，自动编译生成轻量 `.msi` 安装包（约 3~5 MB，内置 WebView2 自动引导），发布到 **GitHub Release**，并回调通知业务后端（后端下载后转存至自有对象存储如七牛云）。

> **零外部密钥依赖**：本仓库采用「GitHub Release + 回调后端转存七牛云」方案，**无需在 GitHub 配置任何七牛云 AK/SK**。

---

## 目录结构

```text
pake-win-builder/
├── .github/workflows/build-msi.yml   # Windows MSI 打包工作流（workflow_dispatch）
├── scripts/
│   ├── generate-default-icon.mjs     # 默认蓝白渐变多尺寸 .ico 图标生成脚本
│   ├── prepare-config.mjs            # 参数校验、版本号清洗、WiX UpgradeCode 与图标准备
│   ├── collect-msi.mjs               # 收集 .msi、重命名为 ASCII 安全文件名、计算 SHA256
│   ├── publish-release.mjs           # 创建 GitHub Release 并上传 .msi，记录资产 ID/URL
│   └── notify-callback.mjs           # 成功/失败均回调后端（可选 HMAC-SHA256 签名）
├── template/                         # 固定依赖的 Tauri v2 工程模板（最大化 Rust 缓存命中）
│   ├── package.json
│   ├── package-lock.json
│   ├── dist/index.html
│   └── src-tauri/
│       ├── Cargo.toml
│       ├── build.rs
│       ├── app-config.json
│       ├── tauri.conf.json
│       ├── icons/icon.ico
│       └── src/{main.rs, lib.rs}
└── README.md
```

---

## 关键特性

- **极速缓存编译**：`Cargo.toml` 在不同软件之间保持完全静态，配合 `Swatinem/rust-cache@v2`，首次约 6~8 分钟，后续通常 **2~3 分钟**出包。
- **中文兼容**：窗口标题、安装包展示名、桌面/开始菜单快捷方式、发布者均支持中文，WiX 安装向导为简体中文（`zh-CN`）。
- **独立升级码**：基于 `software_id` 生成确定性 WiX `UpgradeCode`：
  - 不同 `software_id` 可在同一台电脑**并行安装**不冲突；
  - 同一 `software_id` 再次打包更高版本可**平滑覆盖升级**。
- **版本号自动规范化**：自动将 `V1.0` / `v2.3` 等格式转为 WiX 合规的 `1.0.0` / `2.3.0`。
- **安全防注入**：所有外部参数均通过 `env:` 传给 Node.js 脚本校验处理，杜绝 Shell 命令注入。
- **公私仓库均兼容**：回调同时返回 `download_url`（公开仓库直下）和 `asset_api_url` / `asset_id`（转私有仓库后用 Token 下载）。

---

## 一、触发打包接口（后端 → GitHub Actions）

### 请求地址

```http
POST https://api.github.com/repos/632510473/pake-win-builder/actions/workflows/build-msi.yml/dispatches
```

### 请求头

```http
Authorization: Bearer <GITHUB_PAT>
Accept: application/vnd.github+json
X-GitHub-Api-Version: 2022-11-28
User-Agent: gzwmdy-backend
Content-Type: application/json
```

> 成功时 GitHub 返回 **`HTTP 204 No Content`**。

### 请求体

```json
{
  "ref": "main",
  "inputs": {
    "software_id": "12345",
    "software_name": "工地多维度人员设备监测管理系统",
    "target_url": "https://vip.gzwmdy.cn/#/login/xxxxxxxxxxxx",
    "version": "V1.0",
    "publisher": "肇庆市赫蚁网络科技有限公司",
    "callback_url": "https://www.gzwmdy.cn/home/pake/callback",
    "icon_url": "",
    "window_width": "1280",
    "window_height": "800",
    "hide_menu": "true",
    "user_agent": ""
  }
}
```

| 参数 | 必填 | 默认值 | 说明 |
| :--- | :---: | :--- | :--- |
| `software_id` | 是 | - | 软件唯一 ID（建议传数据库 `software_info.id`） |
| `software_name` | 是 | - | 软件中文名称（用于标题、快捷方式、安装名） |
| `target_url` | 是 | - | 业务端访问地址（仅支持 `http/https`） |
| `version` | 否 | `1.0.0` | 版本号（自动提取数字规范为 `major.minor.patch`） |
| `publisher` | 否 | `gzwmdy` | 发布者 / 著作权人 |
| `callback_url` | 否 | 空 | 回调地址；为空则跳过回调（便于手动测试） |
| `icon_url` | 否 | 空 | 自定义 `.ico` 或 `.png` 图标 URL，失败自动回退默认图标 |
| `window_width` | 否 | `1280` | 窗口初始宽度（640~3840） |
| `window_height` | 否 | `800` | 窗口初始高度（480~2160） |
| `hide_menu` | 否 | `true` | 是否隐藏原生菜单栏 |
| `user_agent` | 否 | 空 | 自定义 User-Agent |

---

## 二、回调契约（GitHub Actions → 后端）

无论打包成功还是失败，都会向 `callback_url` 发送 `POST` JSON（失败时自动重试最多 3 次）。

### 请求头

```http
Content-Type: application/json
X-Pake-Timestamp: 1735626000
X-Pake-Signature: sha256=<HMAC_SHA256(timestamp + "." + raw_body, CALLBACK_SECRET)>
```

> 若仓库尚未配置 `CALLBACK_SECRET` Secret，则不附带 `X-Pake-Signature`（日志会打印 warning）。**转私有仓库正式上线时，强烈建议配置 `CALLBACK_SECRET` 并在后端验签。**

### 成功回调体

```json
{
  "software_id": 12345,
  "status": "success",
  "software_name": "工地多维度人员设备监测管理系统",
  "version": "1.0.0",
  "file_name": "pake-app-12345-v1.0.0.msi",
  "file_size": 3456789,
  "sha256": "e3b0c44298fc...",
  "repo": "632510473/pake-win-builder",
  "release_id": 12345678,
  "release_tag": "pkg-12345-v1.0.0-9876543210",
  "release_url": "https://github.com/632510473/pake-win-builder/releases/tag/pkg-12345-v1.0.0-9876543210",
  "asset_id": 87654321,
  "asset_api_url": "https://api.github.com/repos/632510473/pake-win-builder/releases/assets/87654321",
  "download_url": "https://github.com/632510473/pake-win-builder/releases/download/pkg-12345-v1.0.0-9876543210/pake-app-12345-v1.0.0.msi",
  "github_run_id": "9876543210",
  "github_run_url": "https://github.com/632510473/pake-win-builder/actions/runs/9876543210",
  "error_message": ""
}
```

### 失败回调体

```json
{
  "software_id": 12345,
  "status": "failed",
  "software_name": "工地多维度人员设备监测管理系统",
  "version": "1.0.0",
  "file_name": "",
  "file_size": 0,
  "sha256": "",
  "repo": "632510473/pake-win-builder",
  "release_id": null,
  "release_tag": "",
  "release_url": "",
  "asset_id": null,
  "asset_api_url": "",
  "download_url": "",
  "github_run_id": "9876543210",
  "github_run_url": "https://github.com/632510473/pake-win-builder/actions/runs/9876543210",
  "error_message": "MSI build failed. Check logs: https://..."
}
```

---

## 三、后端下载 Release 产物并转存七牛云（重要：兼容私有仓库）

当仓库保持 **Public** 时，后端可直接 GET `download_url`。
当仓库转为 **Private** 后，`download_url` 无法匿名下载，**必须改用 `asset_api_url` 并附带 Token 和 `Accept: application/octet-stream`**（建议从一开始就按私有方式写，公私通吃）：

```bash
curl -L \
  -H "Authorization: Bearer <GITHUB_PAT>" \
  -H "Accept: application/octet-stream" \
  -H "User-Agent: gzwmdy-backend" \
  -o /tmp/app.msi \
  "<asset_api_url>"
```

下载校验完 `sha256`（可选）后，调用后端现有的 `QiniuStorage::uploadFile($localPath, "archive/installers/{$softwareId}/{$fileName}", 'archive')`，把返回的七牛云 HTTPS 地址写入 `software_info.installation_package_url` 并将 `installation_package_status` 置为 `2`。

前端工作台点击「下载安装包」时会自动按 URL 后缀保存为 `${software_name}安装包.msi`，无需改动前端。

---

## 四、转私有仓库清单（推荐正式上线前操作）

由仓库所有者（`632510473`）在 GitHub 网页操作：

1. **转为私有**：`Settings → General → Danger Zone → Change visibility → Make private`
   - 保护客户 `software_name`、著作权人及 `vip.gzwmdy.cn/#/login/...` 链接不对外公开；
   - GitHub 免费版 Private 仓库每月含 **2000 分钟**（Windows 按 2 倍计费 = **1000 分钟/月**），按每月几十个包计算（每个约 2.5 分钟），**完全免费且 100% 合规**。
2. **添加回调签名密钥**：`Settings → Secrets and variables → Actions → New repository secret`
   - Name: `CALLBACK_SECRET`
   - Value: 与后端一致的随机字符串（例如 `openssl rand -hex 32`）
3. **如未来月打包量超过 400 个**：可挂一台 Windows 自托管 Runner，仅需将 `build-msi.yml` 中 `runs-on: windows-latest` 改为 `runs-on: self-hosted`。

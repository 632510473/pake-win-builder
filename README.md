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

## 三、后端拉回 Release 产物并存本机磁盘（省七牛云费用）

当仓库保持 **Public** 时，`download_url` 可直接匿名下载；但国内服务器直连 `github.com` 极易卡死（实测 `0 KB/s`），单线程拉 `release-assets.githubusercontent.com` 也只有约 `25~36 KB/s`。
**推荐做法（公私仓库通吃、零代理、零七牛云费用）**：
1. 先用 `api.github.com` 的 `asset_api_url`（带 `Authorization: Bearer <GITHUB_PAT>` + `Accept: application/octet-stream`，**禁用自动跟随重定向**），约 `0.5s` 拿到 `302 Location`（指向 `release-assets.githubusercontent.com` / Azure Blob 的临时签名 URL）。
2. **去掉 `Authorization` 头**（Azure Blob 带 GitHub Token 会报 `400/403`），强制 `HTTP/1.1` + IPv4，用 **4 并发 `Range` 分片下载**并按分片单独重试。
   - 国内服务器实测 `1.53 MB` MSI：单线程 30s 超时 → **4 并发 `Range` 16.59s 完整下完 + SHA256 校验通过**。
3. 校验完 `sha256` 后直接**落盘到服务器静态目录**（例如 `public/uploads/installers/{YYYY}/{MM}/{file_name}`，**不进 git**、避免部署覆盖），把 `https://你的域名/uploads/installers/{YYYY}/{MM}/{file_name}` 写入 `software_info.installation_package_url` 并置 `installation_package_status = 2`。
4. **容量与清理策略**：单个 MSI 约 `1.5 MB`，100 个也仅 `150 MB`；加一条定时清理（例如删除 90 天前的 `.msi`，并顺手将对应记录状态重置为 `0` 以便需要时按 `id` 重新打包）。

前端工作台点击「下载安装包」时会自动按 URL 后缀保存为 `${software_name}安装包.msi`，无需改动前端。

---

## 四、后端 PHP 接入参考（Yaf + ThinkPHP5 Db）

> 以下代码按当前后端规范整理，**不会自动修改后端仓库**，请由你自行合并到后端项目中。

### 1. 改造 `GeneratesoftController::POST_installationPackageStatusEditAction()`

关键点：
- 兼容历史数据：优先取 `software_info.url`（新数据为 `https://vip.gzwmdy.cn/#/login/{md5(fl_id)}`）；若为空且存在 `fl_id`，回退为 `https://vip.gzwmdy.cn/#/login/{fl_id}`。
- 用 `where('installation_package_status', 0)` 防并发重复点击。
- 调用 GitHub `workflow_dispatch` 返回非 `204` 时，立即把状态回滚为 `0`。

```php
public function POST_installationPackageStatusEditAction()
{
    $validate = new Validate([
        'id' => 'require|number',
    ]);
    $validate->message([
        'id.require' => '请输入软件id!',
    ]);

    $request = $this->request;
    $method = $request->getMethod();
    $data = $GLOBALS['_' . $method];
    if (!$validate->check($data)) {
        $this->error($validate->getError());
    }

    $id = (int) $data['id'];
    $info = Db::name('software_info')
        ->where('id', $id)
        ->field('id,software_name,version_number,copyright_owner,url,fl_id,installation_package_status')
        ->find();

    if (empty($info)) {
        $this->error('未找到该软件记录');
    }
    if ((int) $info['installation_package_status'] === 1) {
        $this->error('申请中,请耐心等候');
    }
    if ((int) $info['installation_package_status'] === 2) {
        $this->error('已经申请过了');
    }

    // 兼容历史明文 fl_id 与现网 md5(fl_id) 两种链接
    $targetUrl = trim((string) ($info['url'] ?? ''));
    if ($targetUrl === '' && !empty($info['fl_id'])) {
        $targetUrl = 'https://vip.gzwmdy.cn/#/login/' . $info['fl_id'];
    }
    if ($targetUrl === '') {
        $this->error('请先生成软件访问链接后再申请安装包');
    }

    // 原子抢占状态 0 -> 1
    $affected = Db::name('software_info')
        ->where('id', $id)
        ->where('installation_package_status', 0)
        ->update(['installation_package_status' => 1]);
    if (!$affected) {
        $this->error('申请中,请耐心等候');
    }

    // 建议将 token 放到配置/环境变量，勿硬编码提交到公开仓库
    $githubToken = getenv('GITHUB_PAKE_TOKEN') ?: '';
    $dispatchUrl = 'https://api.github.com/repos/632510473/pake-win-builder/actions/workflows/build-msi.yml/dispatches';
    $payload = [
        'ref' => 'main',
        'inputs' => [
            'software_id'   => (string) $info['id'],
            'software_name' => (string) $info['software_name'],
            'target_url'    => $targetUrl,
            'version'       => (string) ($info['version_number'] ?: 'V1.0'),
            'publisher'     => (string) ($info['copyright_owner'] ?: 'gzwmdy'),
            'callback_url'  => 'https://www.gzwmdy.cn/home/pake/callback',
            'icon_url'      => '',
        ],
    ];

    $ch = curl_init($dispatchUrl);
    curl_setopt_array($ch, [
        CURLOPT_POST           => true,
        CURLOPT_POSTFIELDS     => json_encode($payload, JSON_UNESCAPED_UNICODE),
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => 10,
        CURLOPT_HTTPHEADER     => [
            'Authorization: Bearer ' . $githubToken,
            'Accept: application/vnd.github+json',
            'X-GitHub-Api-Version: 2022-11-28',
            'User-Agent: gzwmdy-backend',
            'Content-Type: application/json',
        ],
    ]);
    $respBody = curl_exec($ch);
    $httpCode = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $curlErr  = curl_error($ch);
    curl_close($ch);

    if ($httpCode !== 204) {
        // 触发失败，立即回滚状态允许前端重新申请
        Db::name('software_info')
            ->where('id', $id)
            ->update(['installation_package_status' => 0]);
        $this->error('触发打包失败: ' . ($curlErr ?: "HTTP {$httpCode} {$respBody}"));
    }

    $this->success('已提交打包任务，预计 2~3 分钟生成', 1);
}
```

### 2. 新增免登录回调控制器：`application/modules/Home/controllers/Pake.php`

注意：继承 `BaseController`（不走登录态校验），用 `file_get_contents('php://input')` 验签，4 并发 `Range` 下载 Release 产物并校验 `SHA256` 后，直接落盘到服务器 `public/uploads/installers/`（零七牛云费用）。

```php
<?php

use think\Db;

class PakeController extends BaseController
{
    public function POST_callbackAction()
    {
        $rawBody   = file_get_contents('php://input');
        $timestamp = $_SERVER['HTTP_X_PAKE_TIMESTAMP'] ?? '';
        $signature = $_SERVER['HTTP_X_PAKE_SIGNATURE'] ?? '';
        $secret    = getenv('PAKE_CALLBACK_SECRET') ?: '';

        // 正式上线建议强制要求配置 $secret 并启用验签
        if ($secret !== '') {
            if ($timestamp === '' || abs(time() - (int) $timestamp) > 300) {
                http_response_code(403);
                $this->error('回调时间戳无效');
            }
            $expected = 'sha256=' . hash_hmac('sha256', $timestamp . '.' . $rawBody, $secret);
            if (!hash_equals($expected, $signature)) {
                http_response_code(403);
                $this->error('回调签名校验失败');
            }
        }

        $payload = json_decode($rawBody, true);
        if (!is_array($payload) || empty($payload['software_id'])) {
            http_response_code(400);
            $this->error('无效的回调参数');
        }

        $softwareId = (int) $payload['software_id'];
        $status     = $payload['status'] ?? 'failed';

        // 幂等保护：已生成则直接返回，避免重试回调重复下载
        $currentStatus = Db::name('software_info')
            ->where('id', $softwareId)
            ->value('installation_package_status');
        if ((int) $currentStatus === 2) {
            $this->success('已处理');
        }

        if ($status !== 'success') {
            Db::name('software_info')
                ->where('id', $softwareId)
                ->update(['installation_package_status' => 0]);
            $this->success('已记录失败并回滚状态');
        }

        $assetApiUrl = trim((string) ($payload['asset_api_url'] ?? ''));
        $fileName    = preg_replace('/[^a-zA-Z0-9._-]/', '', (string) ($payload['file_name'] ?? "pake-app-{$softwareId}.msi"));
        $expectedSha = strtolower(trim((string) ($payload['sha256'] ?? '')));
        $fileSize    = (int) ($payload['file_size'] ?? 0);
        if ($assetApiUrl === '') {
            Db::name('software_info')->where('id', $softwareId)->update(['installation_package_status' => 0]);
            $this->error('缺少 asset_api_url');
        }

        // 先快速响应 GitHub Actions（notify-callback.mjs 超时为 15s），避免触发无意义重试
        ignore_user_abort(true);
        set_time_limit(240);
        if (function_exists('fastcgi_finish_request')) {
            header('Content-Type: application/json; charset=utf-8');
            echo json_encode(['status' => 1, 'msg' => '已接收回调，后台转存中'], JSON_UNESCAPED_UNICODE);
            fastcgi_finish_request();
        }

        $tmpFile     = sys_get_temp_dir() . DIRECTORY_SEPARATOR . uniqid('pake_', true) . '_' . $fileName;
        $githubToken = getenv('GITHUB_PAKE_TOKEN') ?: '';

        try {
            // 第一步：api.github.com 拿 302 签名地址；第二步：4 并发 HTTP/1.1 Range 分片下载
            $this->downloadGithubAssetParallel($assetApiUrl, $githubToken, $tmpFile, $fileSize, 4, 3);

            if ($expectedSha !== '' && strtolower(hash_file('sha256', $tmpFile)) !== $expectedSha) {
                throw new \Exception('MSI SHA256 校验不一致');
            }

            // 直接落盘到服务器静态目录（零七牛云费用，建议将该目录加入 .gitignore 且确保 Nginx 可直接下载）
            $subDir   = 'uploads/installers/' . date('Y/m');
            $baseDir  = rtrim(getenv('PAKE_LOCAL_DIR') ?: (APP_PATH . '/public'), '/');
            $saveDir  = $baseDir . '/' . $subDir;
            if (!is_dir($saveDir) && !mkdir($saveDir, 0755, true) && !is_dir($saveDir)) {
                throw new \Exception("无法创建保存目录: {$saveDir}");
            }
            $savePath = $saveDir . '/' . $fileName;
            if (!@rename($tmpFile, $savePath)) {
                if (!@copy($tmpFile, $savePath)) {
                    throw new \Exception("保存 MSI 到目录失败: {$savePath}");
                }
                @unlink($tmpFile);
            }

            $baseUrl   = rtrim(getenv('PAKE_PUBLIC_BASE_URL') ?: 'https://www.gzwmdy.cn', '/');
            $publicUrl = $baseUrl . '/' . $subDir . '/' . $fileName;

            Db::name('software_info')
                ->where('id', $softwareId)
                ->update([
                    'installation_package_url'    => $publicUrl,
                    'installation_package_status' => 2,
                ]);

            if (!function_exists('fastcgi_finish_request')) {
                $this->success('成功', ['url' => $publicUrl]);
            }
        } catch (\Exception $e) {
            Db::name('software_info')
                ->where('id', $softwareId)
                ->update(['installation_package_status' => 0]);
            error_log("[pake callback] software_id={$softwareId} failed: " . $e->getMessage());
            if (!function_exists('fastcgi_finish_request')) {
                $this->error($e->getMessage());
            }
        } finally {
            if (is_file($tmpFile)) {
                @unlink($tmpFile);
            }
        }
    }

    /**
     * 通过 api.github.com 获取 302 临时签名 URL，再以 4 并发 HTTP/1.1 Range 分片下载（含分片重试）
     */
    private function downloadGithubAssetParallel($assetApiUrl, $githubToken, $destPath, $fileSize = 0, $workers = 4, $maxRetries = 3)
    {
        // 1. 请求 api.github.com 获取 302 Location（禁止自动跟随重定向）
        $ch = curl_init($assetApiUrl);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HEADER         => true,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_TIMEOUT        => 15,
            CURLOPT_HTTP_VERSION   => CURL_HTTP_VERSION_1_1,
            CURLOPT_IPRESOLVE      => CURL_IPRESOLVE_V4,
            CURLOPT_HTTPHEADER     => [
                'Authorization: Bearer ' . $githubToken,
                'Accept: application/octet-stream',
                'User-Agent: gzwmdy-backend',
            ],
        ]);
        $resp     = curl_exec($ch);
        $httpCode = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $curlErr  = curl_error($ch);
        curl_close($ch);

        if ($curlErr) {
            throw new \Exception('请求 GitHub API 失败: ' . $curlErr);
        }
        if (!in_array($httpCode, [301, 302, 307, 308], true)) {
            throw new \Exception("GitHub Asset API 未返回重定向: HTTP {$httpCode}");
        }
        if (!preg_match('/^location:\s*(\S+)/im', $resp, $m)) {
            throw new \Exception('未从 GitHub API 响应中解析到 Location 头');
        }
        $signedUrl = trim($m[1]);

        // 2. 若回调未传 file_size，用 HEAD 获取 Content-Length（不带 GitHub Authorization）
        if ($fileSize <= 0) {
            $ch = curl_init($signedUrl);
            curl_setopt_array($ch, [
                CURLOPT_NOBODY         => true,
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_TIMEOUT        => 15,
                CURLOPT_HTTP_VERSION   => CURL_HTTP_VERSION_1_1,
                CURLOPT_IPRESOLVE      => CURL_IPRESOLVE_V4,
                CURLOPT_HTTPHEADER     => ['User-Agent: gzwmdy-backend'],
            ]);
            curl_exec($ch);
            $fileSize = (int) curl_getinfo($ch, CURLINFO_CONTENT_LENGTH_DOWNLOAD);
            curl_close($ch);
        }
        if ($fileSize <= 0) {
            throw new \Exception('无法获取 MSI 文件大小');
        }

        // 3. 计算分片范围（小于 256KB 直接单段）
        $workers = $fileSize < 262144 ? 1 : max(1, min(8, (int) $workers));
        $chunk   = (int) ceil($fileSize / $workers);
        $ranges  = [];
        $partFiles = [];
        for ($i = 0; $i < $workers; $i++) {
            $start = $i * $chunk;
            $end   = min($fileSize - 1, ($i + 1) * $chunk - 1);
            if ($start > $end) {
                break;
            }
            $ranges[$i]    = [$start, $end];
            $partFiles[$i] = $destPath . '.part' . $i;
        }

        try {
            $pending = array_keys($ranges);
            for ($attempt = 1; $attempt <= $maxRetries && !empty($pending); $attempt++) {
                $mh      = curl_multi_init();
                $handles = [];
                $fps     = [];

                foreach ($pending as $i) {
                    list($start, $end) = $ranges[$i];
                    $fp = fopen($partFiles[$i], 'wb');
                    if (!$fp) {
                        throw new \Exception("无法创建分片文件: {$partFiles[$i]}");
                    }
                    $ch = curl_init($signedUrl);
                    curl_setopt_array($ch, [
                        CURLOPT_FILE           => $fp,
                        CURLOPT_FOLLOWLOCATION => false,
                        CURLOPT_CONNECTTIMEOUT => 10,
                        CURLOPT_TIMEOUT        => 60,
                        CURLOPT_HTTP_VERSION   => CURL_HTTP_VERSION_1_1,
                        CURLOPT_IPRESOLVE      => CURL_IPRESOLVE_V4,
                        CURLOPT_RANGE          => "{$start}-{$end}",
                        // 严禁携带 GitHub Authorization 头给 Azure Blob 签名地址
                        CURLOPT_HTTPHEADER     => ['User-Agent: gzwmdy-backend'],
                    ]);
                    curl_multi_add_handle($mh, $ch);
                    $handles[$i] = $ch;
                    $fps[$i]     = $fp;
                }

                $running = null;
                do {
                    $status = curl_multi_exec($mh, $running);
                    if ($running) {
                        curl_multi_select($mh, 1.0);
                    }
                } while ($running > 0 && $status === CURLM_OK);

                $failed = [];
                foreach ($handles as $i => $ch) {
                    $err      = curl_errno($ch);
                    $code     = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
                    curl_multi_remove_handle($mh, $ch);
                    curl_close($ch);
                    fclose($fps[$i]);

                    list($start, $end) = $ranges[$i];
                    $expectedLen = $end - $start + 1;
                    $actualLen   = is_file($partFiles[$i]) ? filesize($partFiles[$i]) : -1;
                    $codeOk      = ($code === 206) || (count($ranges) === 1 && $code === 200);

                    if ($err !== 0 || !$codeOk || $actualLen !== $expectedLen) {
                        $failed[] = $i;
                    }
                }
                curl_multi_close($mh);

                $pending = $failed;
                if (!empty($pending) && $attempt < $maxRetries) {
                    sleep($attempt);
                }
            }

            if (!empty($pending)) {
                throw new \Exception('部分分片重试后仍下载失败: ' . implode(',', $pending));
            }

            // 4. 顺序拼接所有分片
            $out = fopen($destPath, 'wb');
            if (!$out) {
                throw new \Exception("无法创建目标文件: {$destPath}");
            }
            foreach (array_keys($ranges) as $i) {
                $in = fopen($partFiles[$i], 'rb');
                stream_copy_to_stream($in, $out);
                fclose($in);
            }
            fclose($out);
        } finally {
            foreach ($partFiles as $pf) {
                if (is_file($pf)) {
                    @unlink($pf);
                }
            }
        }
    }
}
```

### 3. 定时清理旧安装包（示例：保留 90 天，需要时按 `id` 重打）

- 每个 `.msi` 仅约 `1.5 MB`，100 个也只占 `150 MB`；按月分目录保存（`uploads/installers/YYYY/MM/`），建议加入 `.gitignore`，防止部署覆盖。
- 定时任务（Crontab）清理 90 天前的物理文件时，同步将对应 `software_info` 记录的 `installation_package_status` 置为 `0`、`installation_package_url` 清空，这样前端按钮会自动恢复为「申请安装包」，随时可按 `id` 重新生成：

```bash
# 示例：每月 1 号清理 90 天前的 MSI 文件（先用 ls 核对路径，再改为 -delete）
0 3 1 * * find /你的项目路径/public/uploads/installers -type f -name "*.msi" -mtime +90 -delete
```

> 若同时想让数据库状态自动回滚为 `0`，建议写一个小的 PHP CLI 定时脚本：扫出文件已不存在或超期的 `installation_package_status = 2` 记录，删除磁盘文件并更新 `installation_package_status = 0, installation_package_url = ''`。

---

## 五、转私有仓库清单（推荐正式上线前操作）

由仓库所有者（`632510473`）在 GitHub 网页操作：

1. **转为私有**：`Settings → General → Danger Zone → Change visibility → Make private`
   - 保护客户 `software_name`、著作权人及 `vip.gzwmdy.cn/#/login/...` 链接不对外公开；
   - GitHub 免费版 Private 仓库每月含 **2000 分钟**（Windows 按 2 倍计费 = **1000 分钟/月**），按每月几十个包计算（每个约 2.5 分钟），**完全免费且 100% 合规**。
2. **添加回调签名密钥**：`Settings → Secrets and variables → Actions → New repository secret`
   - Name: `CALLBACK_SECRET`
   - Value: 与后端一致的随机字符串（例如 `openssl rand -hex 32`）
3. **如未来月打包量超过 400 个**：可挂一台 Windows 自托管 Runner，仅需将 `build-msi.yml` 中 `runs-on: windows-latest` 改为 `runs-on: self-hosted`。

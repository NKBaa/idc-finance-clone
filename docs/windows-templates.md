# Windows Server 2022 模板

Windows Server 2022 模板在安装应答文件中启用 RDP 和远程桌面防火墙组。首次登录脚本再次确认端口规则与 Remote Desktop Services 状态，发布前通过全新克隆核对第一次启动的 RDP 状态。

构建文件保存在 `tools/windows-server-2022`。运行 `pwsh -File tools/windows-server-2022/apply-build-inputs.ps1` 会将安装应答文件、首次登录脚本和 ISO 构建脚本同步至学校节点和物理节点的本地 `tools` 目录。将这三个文件同步到 PVE 构建机后，运行 `bash build-media.sh` 创建新的自动应答安装 ISO。构建脚本直接从所在目录读取最新文件，并自动生成强随机管理员临时密码写入安装 ISO。需要指定构建密码时，可通过 `WINDOWS_TEMPLATE_BUILD_PASSWORD` 环境变量传入。

安装应答文件在 Windows specialize 阶段设置 `fDenyTSConnections` 为 `false`，并为所有网络配置文件启用 Windows 自带远程桌面防火墙组。首次登录脚本还会启用系统自带的 TCP 和 UDP 3389 入站规则，创建显式 3389 端口规则，启动 Remote Desktop Services，并写入初始化完成标记。RDP 配置失败会终止脚本，构建机以完成标记确认初始化成功。

每次构建会生成新的临时 Windows 安装密码，避免模板构建复用凭据。不要将产物安装 ISO 上传到 GitHub Release。

安装版本由 `Autounattend.xml` 中的 `/IMAGE/INDEX` 指定。构建脚本将首次登录脚本注入 `install.wim` 的所有映像，Core 与 Desktop Experience 使用相同的 RDP 初始化配置。

通过 Windows 模板完成首次开机后，核对 `TermService` 状态、防火墙规则和 TCP 3389 监听，然后关机转换为发布模板。重新发布时更新 PVE 模板归档、分卷清单、发布版本、`src/windows-release-templates.mjs` 和 `test/fixtures/windows-release` 中对应的信任锚点。已绑定节点需要在「计算节点 → 模板与组件 → 系统模板」重新绑定新发布的 Core 与 Desktop Experience，原商品系统别名保持不变，已经创建的订单继续使用其已固定版本。

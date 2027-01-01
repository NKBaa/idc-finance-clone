# 共享公网 IPv4 的域名端口映射评估

2027-01-01 · IDC 基线 `3ff871c` · 面向 PVE、iKuai 和 Linux IPv4 网络

## 1. 推荐决策

**先把透明网关放到租户的回程路径，再上线 TCP 80 和 TCP 443。UDP 443 单独试点，原版 quic-sni-router v0.1.0 不直接用于相互不信任的租户。**

| 交付项 | 做法 | 对用户的承诺 |
|---|---|---|
| TCP 80 | HAProxy 3.4 LTS，TCP 模式仅读首个 HTTP/1.x 请求的 Host | 原始字节流到 VPS:80，HTTP-01、WS 由用户服务器处理 |
| TCP 443 | 同一 HAProxy，按可见 ClientHello SNI 选路，后端连接用透明源地址 | 用户持有证书和私钥，TLS、ALPN、HTTP/2、WSS、mTLS 端到端 |
| UDP 443 | 独立 Linux 进程。以修订后的 quic-sni-router 为候选，与 Veer 的 UDP 路径对测 | 仅对通过验收的精确域名开放。标准 QUIC v1/v2、可见 SNI，迁移尽力支持 |
| 其余映射与普通上网 | 保留 iKuai 现有 DNAT、出口 SNAT 与 WAN 策略 | 原端口和计费方式保持，按协议预留共享入口 |
| 控制面 | 复用 IDC 的账号、实名、IPAM、TXT 验证、版本下发和任务队列 | 一条域名绑定指向一台实例，重装后按实例重新核对，无需租户 Agent |

这里的“端口使用权”指**新连接的首个可见域名决定目标实例**。没有可见、有效且已授权的名字就不新建转发。网关不读取后续 HTTP 事务，不代签、不做 301、不写请求头。若要求每次 HTTP 请求都严格匹配白名单，这一要求与 TLS 透传及任意用户服务器同时成立有冲突。强隔离需求应给独立 IPv4 或独立 IPv6，并由用户服务器控制虚拟主机。

### 证据边界

- **本地验证**。在 IDC 基线上执行 `node --test test/nat-service.test.mjs test/web-gateway.test.mjs test/websites.test.mjs`，69 项通过。另用内存断言确认 TCP 443 不占 UDP 443，UDP 443 和覆盖它的 TCP+UDP 范围会冲突，现有域名函数拒绝 `*.example.com` 并正规化大写与尾点。这些只验证现有面板逻辑。
- **源码核对**。读取下列发布版实现、项目文档和协议。HAProxy 3.4.11 官方源码包 SHA-256 已比对。Veer、quic-sni-router 当日 main 与下列发布提交一致。项目测试文件和性能数字均属于上游材料。
- **待验证**。本次没有在真实 iKuai、Linux 透明套接字、PVE 网桥或公网 CA 上联调。拓扑、资源、时延和验收数字均为设计或建议门槛。没有改动部署、业务代码或任何端口规则。

## 2. 方案比较与改变选型的源码细节

| 方案 | 能力和差距 | 判断 |
|---|---|---|
| A · HAProxy 3.4 | 原始 TCP 检视、透明源地址、Map 事务。官方 H3 前端是协议端点，未找到可直接替代本需求的透明 UDP SNI 路由 | 首选 TCP，单独交付所有必选协议 |
| B · HAProxy + quic-sni-router | UDP 可以保留源 IP 和端口，但存在多后端复制、路由数及迁移限制 | 适合试点，需改造后才能跨租户上线 |
| C · Veer 0.8.1 | 一个项目涵盖三端口、API、NAT 和回流。80 走 HTTP 反代，改写头部，域名不接受通配符 | 愿意维护 Rust 分支时可选，重点借鉴 UDP 歧义处理和回流。避免同时让 Veer 和 iKuai 管理同一 NAT |
| NGINX Stream | `ssl_preread` 加 `proxy_bind $remote_addr transparent` 可做 TCP 443。源码有跨 TLS record 的状态机，80 需另写或接入首请求解析，通用 UDP 代理不解析 QUIC Initial | 若跨 record 兼容性成为硬门槛，优先在 443 单独对测，避免串接两个代理 |
| Envoy / Caddy-L4 | Envoy Original Source 也要求强制回程。Caddy-L4 有 HTTP/TLS/QUIC matcher，但所查版本的普通 `LocalAddr` 设置无法证明透明回源能力 | 可做专项验证，未发现免改造满足全部要求的组合 |
| IPVS、nftables、TC/XDP、SOCKMAP | 适合已有四层键的流量和选路后的加速。普通 SYN 无 Host/SNI，NAT 首包已经确定映射 | 保留给普通映射、限流和可测的性能瓶颈 |

在本次核对的公开项目中，**没有发现同时满足三端口、原始 HTTP、透明真实 IPv4、零用户配合、严格跨租户隔离和热迁移的成熟单体**。相关性检索并非穷举。另查到 [shared-ip 的 UDP 回源](https://github.com/kelvinzer0/shared-ip/blob/e91703b2493e31e76b07aa7ee15624165bc52838/internal/proxy/udp.go#L157) 使用普通 `DialUDP`，[TCP 有非透明回退](https://github.com/kelvinzer0/shared-ip/blob/e91703b2493e31e76b07aa7ee15624165bc52838/internal/proxy/transparent.go#L81)。[sni-router](https://github.com/Ashteeer/sni-router/tree/011381d90a74b3a7581471dfff7637089e66dd01) 声明 QUIC 透传，但未确认透明回源。[SNIProxy](https://github.com/dlundquist/sniproxy#status-deprecated) 已声明弃用。

### HAProxy 的边界

[官方版本表](https://www.haproxy.org/) 在核查日列出 3.4.11，3.4 分支维护至 2031 年第二季度。部署选该分支当时最新维护版。[3.4.11 源码包](https://www.haproxy.org/download/3.4/src/haproxy-3.4.11.tar.gz) 中，`src/http_fetch.c:258–281` 在 RAW 模式解析请求头，`src/payload.c:775` 起是 SNI 取值逻辑。TCP 分段可以等待收齐，但该函数按连续 ClientHello 解析，看不到通用的多 TLS record 拼接逻辑。[RFC 8446 §5.1](https://www.rfc-editor.org/rfc/rfc8446#section-5.1) 允许跨 record 分片。扩大缓冲区只解决容量问题，不能代替重组。请把两种分片分开验收。

参考 [HAProxy 配置](https://docs.haproxy.org/3.4/configuration.html#req.ssl_sni)、[透明代理说明](https://www.haproxy.com/documentation/haproxy-configuration-tutorials/proxying-essentials/client-ip-preservation/transparent-proxying/)、[NGINX 预读实现](https://github.com/nginx/nginx/blob/master/src/stream/ngx_stream_ssl_preread_module.c#L132-L205)、[NGINX 透明绑定](https://nginx.org/en/docs/stream/ngx_stream_proxy_module.html#proxy_bind)、[Envoy Original Source](https://www.envoyproxy.io/docs/envoy/latest/configuration/listeners/listener_filters/original_src_filter)、[Caddy-L4 v0.1.3](https://github.com/mholt/caddy-l4/tree/v0.1.3/modules)。

### UDP 组件的生产准入条件

**quic-sni-router v0.1.0**（Apache-2.0，2026-12-24）

1. [透明套接字](https://github.com/peinser/quic-sni-router/blob/v0.1.0/src/udp.c#L1219-L1276) 会绑定客户端地址与端口，按流建立 connected UDP socket。要求返回包到同一网关。开启透明模式需要重启，绑定冲突应失败并计数，不能静默改用网关 IP。
2. [转发选择](https://github.com/peinser/quic-sni-router/blob/v0.1.0/src/udp.c#L1515-L1565) 和 [forward_to_all](https://github.com/peinser/quic-sni-router/blob/v0.1.0/src/udp.c#L1453-L1464) 表明，当同一客户端端点关联多后端，非 Initial 报文未命中已知 CID 时，可以复制到该端点的所有候选流。[项目协议说明](https://github.com/peinser/quic-sni-router/blob/v0.1.0/docs/protocol-notes.md#session-pinning-flows-and-rebinding) 也写明了这个取舍。密文送到其他租户仍然违反交付边界。**这项行为直接阻止原版上线。**
3. [编译期限制](https://github.com/peinser/quic-sni-router/blob/v0.1.0/include/qsr/common.h#L21-L31) 为 1,024 条路由、8,192 字节 ClientHello 缓冲和 1,500 字节数据报。[每端点](https://github.com/peinser/quic-sni-router/blob/v0.1.0/include/qsr/flow_table.h#L40-L43) 最多 4 条后端流。[路由查找](https://github.com/peinser/quic-sni-router/blob/v0.1.0/src/route_table.c#L179-L199) 是精确比较。1,024 个名字并不等于 1,024 台 VPS，多别名会消耗多条。
4. [热更新](https://github.com/peinser/quic-sni-router/blob/v0.1.0/src/runtime.c#L287-L361) 按后端地址集合淘汰会话。删掉最后一个指向某地址的域名可以中断旧流；该地址若仍服务其他域名，也不会按已删除的单个名字清除旧流。配置替换原子性不保证域名级排空。
5. **拟改动**。每个连接记录入口、已确认后端、绑定代次和已学习 CID。新 Initial 按新版本选路，非 Initial 仅转到唯一可信目标。歧义或缺失则丢弃并计数，禁用跨后端复制，禁止映射到已复用的地址。将已撤销路由与仅供存量流使用的后端分离。暴露运行版本、摘要和各代活跃流数。泛域名和扩容需独立开发及压测，在此之前只开放精确域名并设硬配额。不能保证兼容所有 CID 轮换。

**Veer v0.8.1**（MIT，2026-12-27）

- [HTTP 实现](https://github.com/Unicode01/veer/blob/v0.8.1/crates/veer-app/src/shared_proxy_http.rs#L1-L23) 会移除和替换部分转发头。[TLS 预读](https://github.com/Unicode01/veer/blob/v0.8.1/crates/veer-app/src/shared_proxy_tls.rs#L71-L104) 拼接握手供解析，并保留原记录转发。要用作一体化底座，需要另加 TCP 80 首包选路模式，不能仅关闭证书选项。
- [UDP 路由](https://github.com/Unicode01/veer/blob/v0.8.1/crates/veer-app/src/shared_proxy_quic.rs#L324-L353) 对多会话歧义返回无匹配，单会话可按端点回退。[透明 UDP 拨号](https://github.com/Unicode01/veer/blob/v0.8.1/crates/veer-app/src/worker/shared.rs#L36-L47) 使用源 IP 加端口 0，未承诺保留源端口。[同网段回流](https://github.com/Unicode01/veer/blob/v0.8.1/crates/veer-app/src/userspace_transparent_dial.rs#L1-L23) 允许使用宿主机地址。
- [API 约束](https://github.com/Unicode01/veer/blob/v0.8.1/docs/API.zh-CN.md#L1449-L1457) 明确不接受通配符，QUIC 依附启用的 HTTPS 后端。比较时用独立地址或网络命名空间，避免和 HAProxy 抢 TCP 443。其 TC/XDP 转发能力不代表共享站点走全内核路径。

## 3. 在现有 PVE 与 iKuai 上部署

### 推荐拓扑：iKuai 保留公网，Linux VM 成为租户下一跳

~~~text
公网客户端 C = 198.51.100.27                 共享公网 P = 203.0.113.10
       │
       ▼
iKuai WAN P   ── 普通上网 SNAT、其他端口 DNAT、原 WAN 选择
       │ 172.31.255.1/30        静态路由 10.0.0.0/24 via 172.31.255.2
       │ 独立 transit bridge / VLAN
       ▼ 172.31.255.2/30 = T
Linux 网关 VM                           独立管理网或 PVE 宿主管理通道
  HAProxy T:80/tcp、T:443/tcp            本地 Runtime socket
  QUIC    T:443/udp（试点）              版本化下发与监控
  内侧 10.0.0.1/24 = G                  不做第二次通用 SNAT
       │ 受控 NAT bridge / VLAN
       ├── A 10.0.0.101   默认网关 G
       ├── B 10.0.0.102   默认网关 G
       └── C 10.0.0.103   默认网关 G
~~~

地址均为示例。若原来的 10.0.0.1 属于 iKuai，切换时让 Linux 接管原网关 IP，并把 iKuai 移至互联段。保持原租户地址、掩码和网关不变，更新平台 IPAM、DHCP、Cloud-Init 和重装模板。切换需维护窗口、地址唯一性检查及邻居缓存刷新，严禁两个设备同时宣告 G。已有多网卡、双出口或自定义路由的客户要逐台核对回程。

**上线前置条件**是该型号、固件和 WAN 策略下的 iKuai 同时支持保源入站 DNAT、租户段静态路由、路由后网段的普通端口映射和出口 SNAT。三项服务之外的流量也经过新下一跳，需覆盖整段峰值。若不支持，优先让 Linux 直接持有共享 IP 并迁移该 IP 的 NAT 规则，或单独划试点地址池。若必须保留现网网关，只有能在第一次 SNAT 前强制把对应回复送回透明节点的受控策略路由或内联桥方案才值得试验。**把新 VM 接在租户同一个网桥、只把 80/443 映射给它，无法自动获得对称回程。**

### 一次公网 TCP 443 连接的四个观测点

| 位置 | 期望报文 | 解释 |
|---|---|---|
| iKuai WAN | 198.51.100.27:53100 → 203.0.113.10:443 | 访客连接共享地址 |
| 网关外侧 | 198.51.100.27:53100 → 172.31.255.2:443 | iKuai 只改目的地址，网关可直接监听 T |
| 网关内侧与 A | 198.51.100.27:41020 → 10.0.0.101:443 | HAProxy 以访客 IP 建第二条 TCP 连接，41020 为示例临时端口 |
| A 回复 | 10.0.0.101:443 → 198.51.100.27:41020，经 G 本地递交 | Linux 找到透明 socket；前侧连接再经 iKuai 逆向 NAT，以 P:443 回访客 |

这里保持的是双向 TCP **字节流**。两条连接的握手、序列号、MSS、分段、拥塞控制和 FIN/RST 时序互相独立。后端应用直接读取 socket 对端地址。普通桥接 Docker 端口发布与用户自行部署的七层代理需分层验收，平台能保证的边界是 VPS 网卡及直接监听的 socket。用户反代链、CDN、其他应用网关之后的地址由对应组件决定。UDP 保留单个数据报载荷和边界，IP/UDP 头及校验和可以改变。

### Linux 路由和隔离约束

1. **入口**。T 已是本机地址，前侧直接监听即可，不必再对所有入站流量套 TPROXY。只有目标地址不属于本机且需要截获时，才评估 TPROXY。透明回源依靠后侧 socket 的 `IP_TRANSPARENT`。HAProxy 选 `source 0.0.0.0 usesrc clientip`，不默认用 `usesrc client`，避免强求复制源端口。用 `haproxy -vv` 核实构建能力、最小权限和实际 bind 成功，失败不能改为普通代理。
2. **回程**。开启必要的 IPv4 路由转发。仅在租户侧 PREROUTING、合法实例源地址、TCP 源端口 80/443 或 UDP 源端口 443 上查找透明 socket。命中 `socket transparent 1 socket wildcard 0` 后，保留其他标志位并设置独占 fwmark 位。按掩码匹配的策略路由指向独立表中的 `local 0.0.0.0/0 dev lo`，确保进入 INPUT；其余流量仍按主表走 FORWARD。传统规则中的 `accept` 不保证后续其他基链放行，须审计实际 nftables、PVE 规则和计数器。禁止仅靠源端口拦截所有回包。
3. **NAT 与连接跟踪**。公网 DNAT 的前侧连接和后侧透明连接是不同状态。后侧出向租户不得做 MASQUERADE，普通出网 SNAT 只在 iKuai 发生。透明连接的回包如果因进程退出而失去对应 socket，也不能作为普通出网流量漏至 WAN。按透明进程和出口方向给该连接单独标记，回程未匹配时丢弃并告警。不要全局禁用 conntrack 或反向路径检查。逐接口验证 `rp_filter` 的 all/接口有效值、`src_valid_mark`、策略路由、旧 mark 与多 WAN 冲突。仅在确有非对称需求时调整，保留明确的来源过滤。透明回程路径排除 flowtable、硬件旁路和未经验证的快速转发。
4. **PVE 特有事项**。网关内侧合法发出的源 IP 是访客 IP，网关 vNIC 上只允许自身 IP 的过滤会误杀。给受信路由器接口单独建受限策略，限定桥、方向、目标租户和服务端口，另行允许必要的普通路由流量。租户 TAP 继续执行 MAC/IP 绑定、防伪造与租户间二层隔离。限制客户直达其他租户、宿主机、网关管理口和基础设施；仅放行授权业务和必需网络服务。网关不可与租户共用管理平面。
5. **公网来源真实性边界**。有 CDN 时只能看到 CDN 节点。若上游已做 SNAT，后续透明代理无法恢复原地址。UDP 数据报源地址在端点验证前不能作为已验证身份；做入口源地址过滤和按入口、来源、租户的握手预算，不替后端做 QUIC 认证。

依据为 [Linux 透明代理](https://docs.kernel.org/networking/tproxy.html)、[nftables socket 与 NAT](https://netfilter.org/projects/nftables/manpage.html)、[IPv4 sysctl](https://docs.kernel.org/networking/ip-sysctl.html)、[Netfilter flowtable](https://docs.kernel.org/networking/nf_flowtable.html)、[PVE 防火墙和 IP filter](https://pve.proxmox.com/pve-docs/pve-firewall.8.html)。不同 PVE 防火墙后端的 hook 和桥接路径须按实际版本抓包核查。

### NAT 内网回流

| 发起方与目标 | 推荐路径 | VPS 看到的对端 |
|---|---|---|
| 外部直连 | 按上述透明路径 | 公网访客 IP |
| A 访问另一独立路由子网的 B | G 在发往 iKuai 之前，仅对目的为 P 的共享端口做本机 DNAT 到专属监听地址；按同一域名表选路，B 必须经 G 返回 | 可保留 A 的私网 IP |
| A 与 B 在普通同一 /24 | 走专用内网监听和普通后端连接，使用 G 或独立回流地址 | 回流地址，避免 B 直接 ARP 回 A |
| A 访问自身域名 | 同样走独立回流源地址，避免目标和源同时为 A | 回流地址，不能承诺 A 的原私网 IP |

推荐虚拟机间使用受控路由子网或 /32 路由，并由平台配置实际下一跳。单纯 bridge 端口隔离只会阻止直连，不能自动修正回程。内部请求单独选监听地址和后端源策略，UDP 若需不同透明开关就拆进程。若需区分同段来源，可研究每台 VPS 对应唯一回流别名；它仍是映射地址。分离 DNS 只是可选优化，不能依赖用户使用平台 DNS。

## 4. 连接选路与协议限制

### TCP 入口处理顺序

- 两个独立 `mode tcp` 监听。检查时间可从 3–5 秒起测，匹配完成立即转发。对单连接缓冲、每来源未完成连接、总等待连接和超时设上限。超时、缺名、格式错误、未绑定、禁用或版本过期时直接关闭，无默认租户和默认 HTTP 响应。
- 80 仅读到首个完整 HTTP/1.x 请求头，校验 `req.proto_http`、单一有效 Host、合法域名和可选 `:80`。拒绝矛盾 authority、重复或歧义 Host、IP 字面量、非预期端口和不支持的请求形式。保守策略只收 origin-form，可单独支持合法的 `OPTIONS *`。解析器可能正规化重复字段，部署前须对照原始报文验证，若原生取值不足，再加入只读预解析器。明文 h2c prior knowledge 不带 HTTP/1 Host，首期不支持。
- 443 等完整可解析的 ClientHello，使用 `req.ssl_sni`，监听不加 `ssl`，回源不加 `ssl` 或 PROXY 头。保留原始缓存内容和后续字节。不针对 ACME 路径、HTTP Upgrade 或 ALPN 做内容改写。配置长连接双向闲置超时，覆盖 WS/WSS、H2、gRPC 和大文件。
- 把路由结果固定为连接变量，只查一次。Map 值只能是预编译的后端标识，后端固定到实例授权地址的相应端口。不要把 Host/SNI 当成上游地址交给 DNS，也不要让未知名字落入默认后端。

### 不能仅靠网关解决的情况

| 情形 | 能力边界和处置 |
|---|---|
| HTTP/1.1 持久连接换 Host | 首次选中 A 后，后续字节仍到 A。要逐请求改道就需要 HTTP 层处理。相同 TCP 连接不会切换到 B |
| HTTP/2 与 HTTP/3 合并连接 | 客户端可能在证书和权威性条件满足时跨域复用。避免将同一多 SAN 或泛域证书覆盖的站点拆到不同 VPS，尽量同机绑定。正确配置的源站可返回 421，客户端可能重试。网关不能代发 421，也无法保证第三方客户端重试 |
| 无 SNI、裸 IP、ECH | 没有可用名字就拒绝。ECH 只能看到外层名，不能按隐藏名分租户。共享池默认不发布指向共享掩护名的 ECH 配置，检查 HTTPS/SVCB 记录。不要仅因出现 ECH 扩展就拒绝，GREASE 也可能携带它。显式 Host/SNI 即使连接 IP 是手填的也可命中，无法证明客户端曾进行 DNS 查询 |
| HTTP-01 与自动续签 | 用户服务器必须在 80 处理挑战，网关原样送达，用户侧重定向由用户负责。A 记录全路径要一致，错误 AAAA、CDN 或 HTTPS 记录可能绕过入口。HTTP-01 不签泛域证书，需用户用 DNS-01。TLS-ALPN-01 有可见 SNI 时可透传到支持的服务器 |
| 重装与 Docker | 平台重建网络和绑定，不恢复租户应用、证书及数据。直接监听、标准 DNAT 发布的容器与用户态容器代理分别验收，不能承诺所有用户层代理都保源 |

协议依据为 [RFC 9112 §3.2](https://www.rfc-editor.org/rfc/rfc9112#section-3.2)、[RFC 9113 §9.1.1](https://www.rfc-editor.org/rfc/rfc9113#section-9.1.1)、[RFC 9114 §3.3](https://www.rfc-editor.org/rfc/rfc9114#section-3.3)、[RFC 9110 §15.5.20](https://www.rfc-editor.org/rfc/rfc9110#section-15.5.20)、[RFC 9849](https://www.rfc-editor.org/rfc/rfc9849)、[RFC 9848](https://www.rfc-editor.org/rfc/rfc9848)、[Let’s Encrypt 验证方式](https://letsencrypt.org/docs/challenge-types/)与 [IPv6 优先策略](https://letsencrypt.org/docs/ipv6-support/)。

### QUIC 的额外边界

QUIC Initial 也有包保护。标准路由器必须按版本处理 Initial 并重组 CRYPTO 帧以读取可见 ClientHello。这不要求网站私钥，不终止 TLS，也不解开后续 1-RTT 应用数据。如果连 Initial 的标准解析都不允许，就不能按 QUIC SNI 分流。保留原始数据报，处理跨包、乱序、重传、合包、Retry 和早期数据；目标未确认前仅有界暂存，不能猜测后端。

同一 UDP 五元组可以承载多条连接，连接也能更换五元组。短首部没有通用的自描述 CID 长度，握手后下发的新 CID 位于加密帧内。只能尽力追踪可见 CID，遇到无法归属的新路径就丢弃。保持 worker 和节点归属稳定，不能把 SO_REUSEPORT 当成迁移支持。[QUIC-LB 草案](https://datatracker.ietf.org/doc/draft-ietf-quic-load-balancers/) 需要后端按约定生成 CID，与任意用户软件零配置有冲突。HTTP/3 由租户的 Alt-Svc 或 HTTPS 记录宣告。停用 UDP 时无法由网关注销已缓存的宣告，客户端回退 TCP 的时间和成功率需要实测。

参见 [RFC 9000 §5、§8、§9](https://www.rfc-editor.org/rfc/rfc9000#section-9)、[RFC 9001 §5.2](https://www.rfc-editor.org/rfc/rfc9001#section-5.2)、[RFC 9369](https://www.rfc-editor.org/rfc/rfc9369) 和 [RFC 9114 §3.1](https://www.rfc-editor.org/rfc/rfc9114#section-3.1)。

## 5. IDC 对接、域名归属与配置发布

### 现有代码的复用边界

| 当前实现 | 建议变更 |
|---|---|
| [web-gateway.mjs](../src/web-gateway.mjs#L477) 的 0.3.3 网关在 iKuai 注册 TCP 80、443。注释名按网关加端口生成，远端核对写死 TCP | 按路由器、WAN、公网地址、协议和端口统一登记。新增 UDP 443 必须同时改远端查重、命名、接管、删除及重试逻辑，保留旧 TCP 规则归属。不能只向端口数组加一个 443 |
| [nat-service.mjs](../src/nat-service.mjs#L25) 有路由器范围判断和协议范围重叠检查 | 复用 `natRulesOverlap`。明确多节点共享 iKuai 的唯一入口，别按 PVE 节点重复创建，检查路由器已有规则、TCP+UDP 区间、WAN 侧本机服务和来源过滤。已分配端口先迁移，不能覆盖 |
| [website-routes.mjs](../src/website-routes.mjs#L129) 校验实例、身份、IP 分配和网关同子网 | 新服务复用归属校验，新建“互联地址、租户路由域、允许的网段和节点”模型。现有 `websiteOrigin` 的同网段和同节点约束不支持直接拿 transit 地址替代旧网关地址。跨节点或重叠私网需分 VRF/网络命名空间，禁止裸 IP 全局寻址 |
| [website-sync.mjs](../src/website-sync.mjs#L64) 已校验运行中 NIC、VM 身份、TXT、generation 和地址占用 | 复用核对及变更队列；透明映射用独立类型和配置结构，不经过证书、头部、内容抽样与 Caddy 渲染。现有 `_idc-verify` 和 6 小时重检可作为起点。原业务若要求内容审核，需要另行明确准入条件 |
| [routes.go](../tools/web-gateway/routes.go#L164)、[main_linux.go](../tools/web-gateway/main_linux.go#L22) 渲染和重载 Caddy | 保留原有托管网站产品。新网关独立版本、镜像和探针。旧部署探测依赖 HTTP 80，透明入口拒绝无名请求，需改为控制面健康探针加已验证测试域名的端到端探测 |

**同一公网 IP 的同一协议端口只能有一个首跳。** 最低风险是新建试点 IP 或隔离测试 WAN。只有一个公网 IP 时，统一首跳按域名将旧站点交给内网旧 Caddy、新域名交给 VPS。旧 Caddy 的网关证书、审核、真实 IP 和 ACME 仍按旧产品验收，旧站点不能标成透明服务。旧 Caddy 的回程同样要经过新网关，或沿用独立的旧站回源策略。TCP 443 与 UDP 443 必须对同名指向一致，不得在未知域名时兜底旧 Caddy。

### 建议 API 与状态

以下是拟议接口，路径以 `/api/v1` 为前缀。租户不能传回源 IP、端口、网桥、任意 URL 或 HAProxy 配置。

~~~http
POST /api/v1/instances/101/domain-bindings
Content-Type: application/json

{"hostname":"www.example.com","http3":false,"requestId":"bind-www-101-001"}
~~~

| 操作 | 语义 |
|---|---|
| POST 创建 | 返回 bindingId、TXT 名和值、解析目标、到期时间、generation。未验证不下发，短期挑战不永久占名 |
| POST /domain-bindings/{id}/verify | 核对当前用户仍持有实例、TXT 和 IPAM。验证成功后事务性抢占域名并排队发布 |
| GET /domain-bindings/{id} | 返回 desiredRevision、appliedRevision、每协议状态、验证时间、失败原因和 DNS 可达性提示 |
| PATCH /domain-bindings/{id} | 使用 If-Match 代次，迁移前重新授权目标实例，域名变更重新验权。变更不接管现存连接 |
| DELETE /domain-bindings/{id} | 撤销新连接，排空并确认，再释放地址。必要时支持管理员立即关闭，记录原因 |

1. **归属证明**。先发与租户、规范化名字、绑定 ID 和期限对应的随机 TXT 挑战。A/CNAME 指向共享 IP 只表示可达，不能证明控制权。用户自行管理 DNS 时，首次证明至少需要一次 TXT、委派或经授权的 DNS API 自动化。“只改 A 记录”与可靠多租户验权不能同时承诺。允许 TXT 先验证，再切 A，避免迁移中断。保留持续验证记录，换租户或域名转移时改用新挑战；旧 TXT 不能无限代表新持有人。区分权威否定与解析超时，设置有限宽限期和告警。隔离无主绑定，禁止过期后自动落入别的租户。
2. **名称空间**。统一 IDNA A-label、小写、尾点和标签长度。旧托管站、新映射、别名及通配规则共用一套冲突检查。协议组整体分配，禁止将同名 80 和 443 交给不同租户。首期精确名；后续只支持单层 `*.example.com`，不匹配根或多层名字。核验父域授权，查 Public Suffix List，拒绝公共后缀、平台保留域及跨租户重叠。存在正式子域委派时应排除或显式授权；无法可靠控制时不开泛域。相同持有人精确优先。租户的泛域证书是另一项独立授权。
3. **下发**。控制面把已验证对象编译成不可变快照，含入口 ID、路由域、后端 ID、实例身份、IP 分配代次、协议、版本、摘要。代理只收平台生成的静态目标。管理接口在隔离管理网或 UNIX socket 上，最小权限，拒绝旧版本覆盖，持久化最近成功版本。重启先核对有效期与当前授权，过期快照不提供新连接。
4. **原子性与迁移**。为 TCP 两入口共用一个域名到实例标识 Map，端口由监听器确定。用 [HAProxy Runtime API](https://docs.haproxy.org/3.4/management.html#9.3) 的 `prepare map → add map @版本 → commit map` 原子替换单表并回读校验。Map 不创建 server，对新后端先生成定义、校验配置、平滑 reload，再切表；将持久化配置与内存版本对账。UDP 候选文件先验收再原子替换，并等待实际版本确认。两进程没有共同事务，跨租户迁移先撤旧、两侧确认及隔离、再启新；宁可短暂不可用。未完成不能标成全部生效。
5. **地址回收**。正常新增和无关更新保持连接。计划迁移仅影响新连接，旧 TCP/UDP 有界排空。账户停用、确认失权、实例销毁、转租或 IP 回收优先隔离，关闭匹配旧连接、清除旧流及转发表，所有投递节点确认前 IPAM 持续占用。节点离线时隔离其数据路径再回收。重装后重新核对 VM 身份、地址和网桥，验证通过再恢复。无法同时提供无限期不断连与立即安全回收。

## 6. 性能、可用性和自研取舍

| 成本 | 估算和优化 |
|---|---|
| TCP 新建 | 相比 DNAT 增加解析、调度和一次网关到 VPS 的建连，通常约一个后端 RTT 加处理时间，端到端差异取决于链路。检查窗口是超时上限。关注新建速率、长尾时延和慢首包 |
| TCP 常驻 | N 条活动代理连接约需 2N 个数据 socket，另算监听、管道、日志与余量。5 万连接起码约 10 万个数据 FD。按单侧 16 KiB、双向均占缓冲估算，5 万连接仅此项约 1.53 GiB，非实际常驻量或总内存上限。另计 TCP 内存、conntrack、队列和应用状态 |
| 热点客户端 | `clientip` 受同一源 IP 到同一后端目的组合的临时端口、TIME_WAIT 和资源上限影响。应单测 CDN、企业出口和 CGNAT 的少源高并发，不能用全局 65,535 条估算整机容量 |
| UDP | 新建需要解析 Initial，稳定流仍有逐包 I/O、CID 查找和流表成本。v0.1.0 透明模式默认 maxSessions 250,000，按[实现](https://github.com/peinser/quic-sni-router/blob/v0.1.0/src/runtime.c#L417-L439)配置的流容量约 62,500，每流一后端 socket，不能承诺等量活跃连接。单进程单数据面线程，先看单核和丢包，不能只看总 CPU |
| 转发 | 先测 virtio 多队列、RSS、NUMA、本机软中断和内核 socket 丢包，再对照测试 HAProxy 默认转发与 Linux splice。对没有数据面证据的零拷贝优化不预设收益。UDP 观察批处理与 GRO/GSO 对数据报边界的影响。最小化逐包日志，按入口、租户和方向记流量，避免前后腿重复计费 |

**建议试点**用独立 Linux VM、两张数据 virtio 网卡及独立管理通道，4 vCPU、8 GiB 起测，版本固定、资源隔离。不要照搬旧 Caddy 网关的小规格。独立 VM 易于回滚和限制特权，但增加虚拟交换成本；仅当瓶颈确认在虚拟化路径时对比宿主机独立网络命名空间。该 VM 也承载普通流量，正式投产需把单点风险计入容量和维护计划。

**高可用**可用主备 Linux 网关配合双侧浮动地址、iKuai 静态路由指向互联侧 VIP、租户使用内侧 VIP。切换前校验配置版本、回程和防双主，iKuai 自身仍需冗余。切换能恢复新连接，不能复制已建立 TCP socket 或保证现有 QUIC 流延续。扩容优先按公网 IP 或独立 NAT 池分片，同一 IP 后面随机加 worker 不会自动扩大域名表或共享 CID 状态。

**自研边界**。先用现有 Node.js 控制面和 Go 网关管理程序做下发、确认、回滚、审计。TCP 采用 HAProxy。UDP 优先小范围维护上游 C 补丁并争取合并；若多核、域名规模或排空需求长期超过其设计，再评估单独的 Rust/Tokio 路由服务或提取 Veer 路径。Go 易于和现有管理工具共用，须实测 GC 和 PPS。没有证据支持先自研 C/C++ TCP 栈。

[IPVS](https://manpages.debian.org/unstable/ipvsadm/ipvsadm.8.en.html) 按服务地址、协议、端口或 mark 调度。[BPF SK_LOOKUP](https://docs.kernel.org/bpf/prog_sk_lookup.html) 介入本地 socket 查找，[SOCKMAP](https://docs.kernel.org/bpf/map_sockmap.html) 可用于建连后的流重定向。它们不能让普通 SYN 提前带上 SNI。TC/XDP 适合在解析前做明确的四层过滤和计数。QUIC 若直接缓存五元组 DNAT 会丢失同一端点跨后端复用信息。内核首包分类加后续快路径可以研究，但需证明迁移、回程与隔离语义，首期没有必要。

## 7. 上线与验收清单

### 先做最小可行性试验

1. 备份 iKuai DNAT、路由、WAN 策略、PVE 网桥和现有网关版本。先在隔离 WAN 或额外试点 IP 上放两台不同租户 VPS、一台外部客户端和一台 Linux VM。旧网关保持可还原。
2. 先只走一个精确域名、TCP 443，按第 3 节四点观测。检查公网入口是否提前 SNAT、网关内侧是否被 PVE IP filter 拦截、回包是否命中正确 socket、前侧是否由原 WAN 返回。**任一条件不成立，先修路由，不上线收费业务。**
3. 接入 80、第二租户、TXT 验权和版本发布，再测 HTTP-01、原端口与回流。旧站点按域名切换。单公网 IP 更换 DNAT 时预留维护窗口，已建立连接可能仍使用旧 NAT 状态。旧节点保留到排空，不能用清空全部 conntrack 的方式切换。
4. TCP 稳定后再做 UDP 隔离试验。先只开受控域名，同时在所有候选 VPS 观察实际到包，确认歧义不复制。UDP 独立开关、独立回滚，不影响 TCP。
5. 发生错投、原地址丢失、出口异常或版本漂移，冻结新发布并停用受影响路由。按上一个确认版本回滚，核对旧绑定仍有效，禁止恢复已撤销的域名。若需恢复网络，成对还原 WAN 映射、租户下一跳、路由和邻居状态，避免双主。旧站点可恢复原服务，新透明站点不得自动交给托管证书入口。

### 验收矩阵

| 项目 | 试验 | 通过条件 |
|---|---|---|
| 真实 IP | 公网两地、同一 NAT 出口多客户端；分别直连 Nginx、Caddy、宝塔/1Panel 站点、Docker 发布端口 | 外网直连在 VPS 网卡和直接监听 socket 看到正确 IPv4 的比例 100%。不使用额外请求头、PROXY 协议或租户代理程序。另记录容器内应用实际所见 |
| 字节一致性 | 在受控测试站分别比对前后 TCP 字节流重组结果和 UDP 每个数据报的载荷；HTTP 请求、响应、上传、WS 帧和 TLS 握手 | 不引入、删改任何字节，无额外 301 或转发头。TCP 分段可不同，UDP 对被转发的数据报逐个比对，不要求网络零丢包 |
| 选路和租户隔离 | 至少两租户并发，测试大小写、端口、尾点、别名、无名、非法、未知、冲突和撤销；同一包在各候选 VPS 交叉核对 | 合法受支持样本全部到唯一目标，未知新连接到租户数为 0，跨租户复制为 0。另演示同一 HTTP/1 连接换 Host 和 H2/H3 合并的边界，不将其计为逐请求授权 |
| TLS 与长连接 | TLS 1.2/1.3、会话恢复、大 ClientHello、TCP 分段和跨 TLS record 分片、ALPN h2、WS/WSS 及双向长连接 | 证书指纹与直连用户服务器一致，正常客户端组合通过。跨 record 样本若无法兼容，改测 NGINX 预读或明确排除，禁止猜测路由 |
| ACME | 两台 VPS 各用自己的客户端访问 Let’s Encrypt staging，独立首次签发和强制续签，包含 80 跳转到 HTTPS 场景 | 两站均成功，网关没有用户证书、账户密钥、挑战内容和私钥，重装后网络和原绑定可恢复 |
| 现网共存 | 原 SSH、高端口 TCP/UDP、端口范围、普通出网、多个 WAN、同网段回流、跨子网回流和自访问 | 原规则仍有效，出口地址和策略未变；每种回流符合第 3 节地址约定；新增共享规则与已占用端口不能同时生效 |
| 动态更新 | 持续 WS/H2 传输中完成 100 次无关增删；模拟无效快照、重复提交、控制面中断、网关重启和地址回收 | 无关 TCP 连接中断 0，坏版本保持上个有效配置，幂等请求不重复分配；建议已验权变更至实际生效 p99 ≤ 5 秒。旧 IP 未排空不可重分配 |
| QUIC 准入 | 强制 H3，无 TCP 兜底；v1/v2、Retry、Initial 分片、乱序、合包、0-RTT、同端点多后端、CID 更新、NAT 换端口、网络迁移、删除最后路由、超过配额 | 支持组合在无损测试下成功且保源。迁移成功率单列，不能唯一归属时丢弃、不复制、不投其他租户。普通浏览器另测 UDP 不可用时的 TCP 回退并记录延时 |
| HA 与故障 | 主备切换、管理网失联、过期配置、故障回滚 | 无双主、无错投，建议新连接恢复 ≤ 30 秒。现存连接中断率单独报告 |

### 性能对照方法

同一台后端、同一线路、MTU、虚拟 CPU、证书与站点，分三组测量。第一组是现有直达 DNAT，第二组是经过新 Linux 下一跳的普通 DNAT，第三组是同一拓扑下的透明转发。分别计算第二组减第一组的路由成本、第三组减第二组的代理成本。H3 对照组也必须使用相同的 H3 客户端和服务器。

以预期峰值的 0.5、1、1.5 倍逐档测试，若无历史量则先测饱和点再确认售卖容量。固定短请求、持续下载、长连接、并发建连、少源热点和多租户混合负载；每档预热后跑 15 分钟、重复三次，目标峰值连续观察 24 小时。记录连接/秒、活跃连接、首字节 p50/p95/p99、有效吞吐、UDP PPS、每核 CPU、软中断、RSS、socket 内存、FD、端口使用、conntrack、丢包和每租户公平性。

**试点建议门槛，未实测**。同机房、网关与后端 RTT 小于 1 毫秒，目标峰值时成功率 ≥ 99.9%，第三组相对第二组的 TCP p99 首字节增量 ≤ 3 毫秒，大流有效吞吐 ≥ 直达 DNAT 的 85%，最忙核持续利用率 ≤ 75%，FD、内存和 conntrack 各留至少 30% 余量。UDP 另报新建与稳态 PPS、内核丢包、流淘汰及 H3 成功率。隔离与保源是硬条件，性能再好也不能抵消错投。上游[合成基准](https://github.com/peinser/quic-sni-router/blob/v0.1.0/docs/benchmarks.md)不能直接用于承诺 IDC 容量。

## 8. 最终交付顺序

- **第一阶段**：验证 iKuai 保源、对称路由、PVE 防火墙与普通 NAT，确认独立回滚通道。
- **第二阶段**：精确域名、TCP 80/443、TXT、API、热更新和回流。达到必选能力后即可推出域名端口映射。
- **第三阶段**：隔离合格的 UDP 443 灰度。泛域名单独验收，未支持前面板显式展示协议范围，禁止把 TCP 泛域绑定误报成三协议全部生效。
- **第四阶段**：根据实测决定主备、分片和内核优化。只有可重复的瓶颈证明值得时，才扩大自研数据面的范围。

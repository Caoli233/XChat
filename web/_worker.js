/**
 * XChat 云端版 —— Cloudflare Workers + D1
 *
 * 为什么不用 Durable Objects：DO 必须在命令行里创建（wrangler migrations），
 * 手机浏览器部署不了。D1（Cloudflare 的免费 SQLite 数据库）可以在网页后台创建和绑定，
 * 所以这个版本只依赖 D1 + 定时同步，全程在浏览器里就能部署。
 *
 * 部署前只需要改下面 CONFIG 里的邀请码。
 */

// 界面站点地址：如果之后把界面挪到别处，改这一行即可
const UI_ORIGIN_DEFAULT = ''; // 可选：界面站点地址，例如 https://chat.example.com

const CONFIG = {
  INVITE_CODE: '', // 留空表示由后台「邀请码」设置决定；源码里不写死任何邀请码
  MAX_USERS: 0,                 // 最多几个账号；0 = 不限制注册人数
  AUTO_FRIEND: false,          // 关掉自动加好友，需要在联系人里手动搜索添加
  // 星星助手（AI 机器人）：恒定显示在线；收到发给它的私信时 /kick 实时唤醒机器人 Worker（另有每分钟 cron 兜底）
  BOT_USER_ID: 0, // 可选：机器人账号的用户 ID；0 表示不启用机器人唤醒
  BOT_KICK_URL: '', // 例如 https://your-bot.workers.dev/kick
  BOT_KICK_SECRET: '', // 与机器人 Worker 的 KICK_SECRET 保持一致
  PBKDF2_ITERATIONS: 12000, // 免费版 Worker 单次请求 CPU 只有 10ms，迭代次数不能太高
  ONLINE_WINDOW_MS: 30000,
  MESSAGE_TTL_DAYS: 30,   // 服务端只留 30 天内已读消息，过期自动删除
  PURGE_INTERVAL_MS: 60 * 60 * 1000,     // 30 秒内有同步就算在线
  TYPING_WINDOW_MS: 4000,
  VERSION: '4.19.6',
  RECALL_WINDOW_MS: 2 * 60 * 1000,
  APP_VERSION: '4.19.6',
  APP_VERSION_CODE: 142,
  APP_DATE: '2026-12-26',
  // 客户端只显示这一句：完整更新日志只留在服务端（app_changelog 表，后台可编辑）
  APP_NOTES: ["界面文案调整"],
  // 完整更新日志（只存在服务端，后台「更新与推送」可编辑；客户端永远只显示「修复了一些问题」）
  APP_CHANGELOG_SEED: [
    { code: 142, version: '4.19.6', notes: '4.19.6：界面文案调整。' },
    { code: 141, version: '4.19.5', notes: '4.19.5：修复了一些问题。' },
    { code: 140, version: '4.19.4', notes: '4.19.4：安全更新——针对荣耀手机安装时报毒/被拦截做权限与行为收敛：①删除 REQUEST_INSTALL_PACKAGES 权限，移除应用内下载安装 APK 的全套原生流程（DownloadManager 下载到私有目录、UpdateFileProvider 共享、拉起系统安装器、等待「安装未知应用」授权），「立即更新」改为用系统浏览器打开下载页 download.html，下载后由系统安装器安装；②删除 REQUEST_IGNORE_BATTERY_OPTIMIZATIONS 权限，「不受电池优化限制」改为打开系统的电池优化列表页让用户手动选 XChat；③清单里删掉用于查找系统安装器的 queries 与 UpdateFileProvider 声明，并删除该类。功能不受影响，只是更新方式改为浏览器下载。修复了一些问题。' },
    { code: 139, version: '4.19.3', notes: '4.19.3：UI/界面更新——官方助手（id 354，昵称 XChat）改为所有用户的默认好友：①新用户注册时服务端自动写入双向好友关系，并把之前发给助手的待处理好友申请清掉；②老账号每次拉取联系人时服务端自动补一条助手好友关系（幂等），所以升级后首次打开联系人就能看到；③联系人列表里助手固定排在第一位，删除按钮隐藏，服务端 DELETE /contacts/354 也会直接拒绝；④好友主页里助手的「删除好友」按钮一并去掉。修复了一些问题。' },
    { code: 138, version: '4.19.2', notes: '4.19.2：UI/界面更新——①emoji 分类：1924 个 emoji 按 Unicode 分组拆成 笑脸(168)/人物(385)/动物(153)/食物(135)/旅行(218)/活动(85)/物品(262)/符号(223)/旗帜(295) 九个类别，面板里加一排可横滑的分类胶囊，每类显示数量，点一下只显示这一类，默认进入「笑脸」；「全部」仍可一次看全，按 96 个一屏分批加载。②面板分区重排：常用（最近使用 + 24 个常用贴纸）/ 表情（分类 emoji）/ 贴纸（静态 24 + 动态 12 合并一栏）/ 我的（自定义表情），原「动态」不再单独占一格。③搜索框重做：换成 iOS 风格的胶囊输入框（左侧放大镜、聚焦时描边并高亮图标、右侧圆形清空键、右端「取消」按钮），回车收起键盘；搜索结果按「表情 / 贴纸」两段展示，并给出命中分类的数量胶囊，点胶囊可在结果里继续按类别筛；没搜到时空状态给出「猫 / 哭 / 心 / 火 / 花 / 狗 / 爱 / 雨」可点推荐词。④搜索索引换成 emojibase 的中文名称 + 标签 + 所属分类，搜「笑脸」「动物」这类类别词也能命中，点一下仍插入输入框、可连续挑多个。修复了一些问题。' },
    { code: 137, version: '4.19.1', notes: '4.19.1：UI/界面更新——①聊天表情面板重排：面板顶部新增搜索框，内置 1958 个 emoji 的中文名称/标签索引，输入「猫」「哭」「心」「火」等关键词即可筛出表情，点一下插入输入框，可连续挑多个；②分区调整：常用（最近使用 + 24 个常用表情，点了直接发送）/ 全部表情（1958 个，按 160 个一屏分批加载）/ 动态（动态贴纸，点了直接发送）/ 我的（自定义表情 + 添加）；③密度调整：贴纸格由 4 列改为 6 列、表情格 8 列，格子内边距与圆角同步收小，表情字形 21px、贴纸填充 3px，一屏显示数量约为原来的两倍；聊天里收到的表情包同步收到 98px；④百宝箱去掉上一版新增的笔顺字典、拼音标注、世界时钟、表情搜索、万年历五个独立工具（表情搜索改为面板内搜索），只保留便签、纪念日、计算器、导出、换机搬家、加密备份。修复了一些问题。' },
    { code: 136, version: '4.19.0', notes: '4.19.0：UI/界面更新——①机器人「星星助手」改名「XChat」，头像换成应用图标（深色圆角 X 星标），签名改为「随时在线 · 能看图 · 能听语音 · 会画图」，bot Worker 提示词自称同步改为 XChat；②机器人聊天页只保留它真正支持的功能：输入区隐藏表情按钮，加号面板只剩图片/拍摄 + 提示文案（文字、图片、按住说话、让它画图），更多菜单隐藏悄悄话与密文模式，好友主页隐藏亲密关系；③百宝箱新增 5 个完全离线的工具：笔顺字典（3500 常用字，SVG 逐笔动画、上一笔/下一笔/播放/暂停，带拼音与画数）、拼音标注（整段中文转带声调/不带声调拼音，可复制）、世界时钟（内置 7329 个全球城市的离线库搜索，8 个默认城市实时跳秒、显示与北京的时差，可增删并记住选择）、表情搜索（1958 个 emoji 的中文名称/标签离线检索，点按复制）、万年历（公历农历互换、干支生肖、节气、宜忌、冲煞、星宿、节日）；④前端构建改为 esbuild 打包：离线汉字笔顺数据（9.4MB）、城市时区数据（1.7MB）、emoji 中文数据（0.6MB）与 pinyin-pro、lunar-javascript 一起打进 app.js，首次用到才解析，不拖慢启动；web/app.js 体积约 13.6MB。修复了一些问题。' },
    { code: 135, version: '4.18.0', notes: '4.18.0：安全更新 + UI/界面更新——①多节点故障转移：新增两台 Cloudflare 账号上的中转节点（relay2.example.com / relay3.example.com），客户端 API 层按「主线 → 备用A → 备用B → 直连」顺序自动切换，前一个节点超时或返回 5xx 立刻换下一个，并把可用的节点记下来下次先用；②节点自检：设置 › 隐私防护 里的「中转节点」列表实时显示三个节点是否可达与往返延迟，可手动重新检测（半小时自动检测一次）；③星星助手会画图了：说「画一只猫」这类话，机器人用 flux-1-schnell 生成图片并以 x2 端到端加密的图片消息发过来，画图能力接在多账号 AI 池里自动选可用额度；④中转节点代码改进：剥离真实来源头、区分 text/media 附加数据、SSE 透传不缓冲。' },
    { code: 134, version: '4.17.0', notes: '4.17.0：安全更新 + UI/界面更新——①群投票：群管理面板可发起单选/多选投票、实时看票数占比、发起人或群主可结束投票，数据全部端到端加密（/api/groups/:id/polls）、②群文件：群管理面板列出群内文件，可一键下载并自动解密（/api/groups/:id/files）、③发图前编辑：选完图片先进入编辑器，支持裁剪 / 马赛克 / 涂鸦 / 撤销，并生成 24px 缩略图作加载占位、④关注词提醒：通知隐私里设置关注词（逗号分隔），消息命中时单独提醒，免打扰聊天也提醒；星星助手全面升级：能看图片、能听懂语音转写、有长期记忆、支持定时提醒、多账号 AI 池自动切换（GLM-4.7-Flash 主模型 + qwen3.8-27b 兜底）、⑤加密备份：百宝箱新增「加密备份」，PBKDF2 150000 次派生 + AES-GCM 加密导出全部本机设置与端到端密钥，换机导入同一口令即可恢复、⑥长连接唤醒：新增 SSE /api/stream 实时推送，前台用长连接替代纯轮询、公共 TURN 兜底、切回前台自动恢复、⑦消息列表加载改为骨架屏、⑧服务端群公告置顶、群文件元数据存储。' },
    { code: 133, version: '4.16.3', notes: "4.16.3：安全更新——修复「机器人消息解密失败」：根因是同一条 X3DH 棘轮密文被重复解密（消息列表预览 toast/previewWarm 与聊天页各自跑了一遍；棘轮单向，第二条必败，而失败分支还会 x3ForgetPeer 把和对方的全部会话一起抹掉，于是之后每条回复都解不开、每次发消息都重新协商）。①新增 e2eePendingDecrypt + e2eeInflight 在途合并表：聊天页、列表预览、通知预览共用同一次解密，结果写回明文缓存并落盘（x3PlainPut），预览也能直接显示正文，不再停在「新消息」；②e2eeDecrypt 失败不再 x3ForgetPeer，只重拉公钥重试一次，仍失败仅标记 stale，下次发消息新建会话，旧会话与其他会话原样保留；③自己发的棘轮消息（x1/x2）一律走本机明文缓存，任何入口都不再拿它去硬解；④手动「重新协商」改为只重置该条消息所属的那一段会话（x3DropSession），不再清空全部会话。" },
    { code: 132, version: '4.16.2', notes: "4.16.2：安全更新——端到端加密协商加固：①服务端 publishPrekeys 不再删除用户未使用的旧预密钥，也不再覆盖同 keyId 的公钥（INSERT OR IGNORE），已经下发出去、消息还在路上的 OPK 不会因为一次重登就失效；②客户端预密钥 keyId 改为时间戳基址（原来固定 1..8，换设备/重装后会把服务器上同 id 的旧公钥覆盖掉，对端据此加密的消息永久解不开）；③重建预密钥时保留旧的一次性私钥（最多 32 把），旧消息仍可解；④取消「只有用户 id 小的一方能发起 X3DH」的限制，id 大的一方不再被退回旧的 e1 静态方案，避免两端 x1/e1 格式混用。另修复中转节点 relay.example.com 的 CORS：允许 X-App-Version / X-App-Platform 请求头，浏览器与 iOS 版首次打开不再被 preflight 拦成「无法连接服务器」。修复了一些问题。" },
    { code: 131, version: '4.16.1', notes: "4.16.1：UI/界面更新——恢复在线状态与「正在输入」：①服务端 touchPresence() 恢复为 8 秒节流的 INSERT … ON CONFLICT（presence 表 last_seen），/api/typing 恢复落库（typing 表 user_id+peer_id，isTyping=false 即删），/api/sync 恢复查询并下发 presence:{userIds} 与 typing:[{senderId}]；②客户端 sendTyping() 恢复 socket.emit('typing',{toUserId,isTyping})（保留 typingSent 去重，离开会话时补发 false）；③聊天顶栏单聊副标题恢复：对方正在输入显示「正在输入…」（蓝色，2.2s 无新事件自动回落）、在线显示「在线」（绿色）、否则「离线」，由新函数 presenceText()/refreshPeerStatus() 生成，presence:list / presence:update / typing 三个 socket 事件都会即时刷新，不再需要重进会话；④通讯录联系人行预览恢复「在线 / 离线 · 签名」，由 presenceLine() 生成、refreshPresenceIndicators() 统一刷新；⑤仍不恢复 4.15.27 删掉的「已核对」等标识，顶栏只多这一行状态。修复了一些问题。" },
    { code: 130, version: '4.16.0', notes: "4.16.0：安全更新 + UI/界面更新——①位置消息端到端加密：一次性位置不再把经纬度/精度写进 meta，坐标 JSON 走 e2eeSealMedia 放进 media 列（meta 只有 {v:2}），渲染层 locPlainOf() 解出后再画卡片，旧版明文位置消息仍兼容。②实时共享位置加密：发起时生成随机 AES-256-GCM 会话密钥（随首条加密位置消息带走），每次 POST /api/live-location 只发 l1: 开头密文（enc 列），服务端 lat/lng 恒写 0；GET 返回 enc 由本机解密；live_locations 新增 enc 列（建表 + ALTER 幂等）。③元数据最小化：touchPresence() 改为空操作、/api/typing 不再落库、/api/sync 不再查/回 presence 与 typing（恒为空数组），客户端 sendTyping() 不再 emit；在线点与输入状态只由本机判断。④通话健壮性：ICE 列表支持本地自定义 TURN（localStorage xingxing.turn）；PeerConnection 加 iceCandidatePoolSize:4、bundlePolicy:max-bundle、rtcpMuxPolicy:require；talking 时 disconnected/failed 不再 8 秒直接挂断，改为 ICE 重启（iceRestart offer 走新信令 renegotiate，对端重设远端描述并回 answer），连续 3 次失败才结束；online 事件自动触发重连；answer 不再重置通话时长。⑤应用锁指纹/系统凭证解锁：安卓 MainActivity 新增 bioAvailable/bioHasPin/bioEnable/bioDisable/promptBio（AES-GCM 加密 PIN 存本地，KeyguardManager.createConfirmDeviceCredentialIntent 验证后回传 PIN 走原 guardOpen），锁屏新增「用指纹 / 锁屏密码解锁」按钮，应用锁设置新增开关（NativeBridge 与 CloudBridge 同步暴露）。⑥消息编辑：服务端 kind 新增 edit，校验 meta.editOf 指向本人未撤回消息且同会话（仅 text/location），前端本人文字消息菜单新增「编辑文字」面板，保存时重新端到端加密发送 kind:edit，渲染层把最新 edit 覆盖到原消息并显示「已编辑」，edit 行不单独显示，会话列表最后一条与未读数排除 edit。⑦群管理：group_members 新增 muted_until 列（建表 + ALTER 幂等）；新增 POST /groups/:id/mute（群主，10 分钟~30 天或 0 解禁）与 /groups/:id/transfer；被禁言成员发群消息被服务端拒绝；成员列表返回 mutedUntil，群信息面板显示「已禁言」与禁言/解禁/转让按钮。⑧气泡图片加 loading=lazy decoding=async。⑨已知限制：R2 媒体存储未开通、Durable Objects 未绑定、无公共 TURN 凭据（支持自定义）；sealed sender 涉及协议级改造，暂未实施。" },
    { code: 129, version: '4.15.27', notes: "4.15.27：UI/界面更新——①聊天顶栏：单聊不再渲染「在线/离线 · ✅已核对」这行副标题，胶囊只留头像 + 昵称（一行高度，胶囊更短），群聊副标题去掉「点这里看群信息」，只留「N 人的群聊」；e2eeStatusSuffix() 统一返回空串，顶栏不会再拼任何核对后缀。②通讯录：联系人行去掉「· 在线/离线」，只留签名/@用户名，在线状态改由头像上的小圆点表示（原本就有）。③安全码页：标题不再挂「姓名 · 已核对/待核对」标签，状态信息只留在页内的「核对状态」一栏与好友列表的核对标记里；密钥变更的轻提示文案改为「可在聊天设置 › 安全码核对 里比对」，不再让用户去点已经不存在的顶部标识。④聊天更多菜单：删掉与设置页重复的「端到端加密」入口，只保留「安全码核对」这一个加密相关入口。协议与解密链未改动，仅界面层删标识。" },
    { code: 128, version: '4.15.26', notes: "4.15.26：UI/界面更新——①聊天页顶栏自适应状态栏：.chat-header 的 padding-top 与 min-height 都改成 calc(… + var(--safe-top))，原来是 6px 固定内边距 + env(safe-area-inset-top)（WebView 里恒为 0），三枚胶囊被压在 30dp 状态栏下面；顶栏高度不再写死 51px，改由 JS syncChatHeadVar() 实测 getBoundingClientRect 写入 --xc-head-h，消息区上内衬与顶部渐隐都跟着它走，状态栏/转屏/刘海一变立即重算（bindChatFootFade 的 ResizeObserver 同时观察 .chat-header，原生 __xxInsets 与 syncNativeInsets 下发安全区后也补一次重排）。②底部不再留大片空白：#message-list 的 padding-bottom 由 --xc-foot-h + 26px 收到 + 10px，--xc-foot-fade 由 + 24px 收到 + 9px，滚到底时最后一条消息离输入条只有 10px；输入条底部外边距从 env(safe-area-inset-bottom)（WebView 恒为 0，会和手势条/三键导航重叠）改成真实下发的 var(--safe-bottom)，同时把固定空隙从 8px 压到 4px，既不压导航区也不再空一截。③点位置消息不再直接跳出应用：原来 [data-loc-lat] 直接调 XingxingNative.openUrl + window.open 拉起外部高德，返回键走不到聊天页（window.xingxingBack 不认识这条路径，安卓 MainActivity.onBackPressed 拿不到 true 就 moveTaskToBack），表现为「返回直接回桌面」；新增 openLocationInMap() 应用内浮层（毛玻璃面板 + 3×3 地图瓦片 + 名称/经纬度/精度），面板里再给「在高德地图中打开」「在浏览器中打开」两个按钮，只有主动点按钮才 launchExternalMap() 离开应用；同时把 .xc-media-mask（视频全屏 / 位置详情）纳入 window.xingxingBack，返回键先关浮层、再退聊天页，顺序不再错。④加号面板改 8 + 4：第一页 图片/拍摄/视频/文件/位置/共享位置/语音通话/视频通话（两排四列），第二页 拍一拍/亲密关系/时光胶囊/密文转译（一排）；群聊隐藏只有单聊才有的语音通话/视频通话/亲密关系；两页按实测 scrollHeight 撑成同一高度，翻页时面板不跳。" },
    { code: 127, version: '4.15.25', notes: '4.15.25：UI/界面更新——①表情包底色：4.13.12 的实色气泡底色规则（.chat-screen .message-row.theirs .bubble 的 background-color，特异性 (0,6,1)）排在 4.13.x 的 bubble-sticker 透明规则之后，同特异性后写者胜，导致发送方/接收方的表情包都挂着一块雾紫圆角底；新增 body:not(#__x) 版本的同规则把 background/background-color/background-image/border/box-shadow/padding/border-radius 全部清成透明无边框，表情包只剩贴纸本身。②聊天页「最新消息」悬浮按钮整条功能删除（DOM、scroll 同步、点击回到最新、CSS 与 4.15.24 的 bottom 偏移规则一并移除，滚动逻辑其余部分不变）。③星星兽功能整体删除：聊天更多菜单「养星星兽」、好友主页入口、扩展动作路由、邀请卡片与 data-invite-join-pet 绑定、会话预览、消息高度估算、ADM 概览统计项，以及 openPetPicker/openPetScreen/inviteToPet 全部整段移除（服务端 /api/pets 接口与 pets 表保留未删，不影响老数据）。④加号面板左右翻页：.plus-pager 改为 scroll-snap-type: x mandatory 的横向容器，两页各占 100%（第一页 图片/拍摄/视频/文件，第二页 位置/共享位置/语音通话/视频通话/拍一拍/亲密关系/时光胶囊/密文转译），下方补两粒指示点，随滚动切换。⑤新增视频消息：相册选片，≤440KB 直接发；更大则用 HTMLMediaElement.captureStream + MediaRecorder 重录成「前 10 秒 / 480p / 240kbps」的小视频（带进度提示），仍超限就提示换更短的。气泡是 16:10 缩略图 + 中央播放键 + 时长，点开全屏播放器。⑥新增文件消息：任意类型，≤440KB，气泡显示文件图标、文件名（省略号）与大小，点一下直接下载。⑦新增位置消息：定位后发一次性位置卡片，OSM 瓦片铺 3×3 缩略图 + 定位针 + 经纬度与精度，点卡片用高德 URI 在外部地图打开；瓦片加载不出来时用渐变兜底。⑧新增共享位置：生成随机 session，先把位置作为一条 location 消息发进聊天，之后每 20 秒把最新位置 upsert 到新表 live_locations（session+user 复合主键），卡片每 10 秒拉一次 /api/live-location，显示双方标记、实时距离与更新时间，发送方卡片上有「停止共享」。⑨服务端：messages 表新增 media 列（ALTER 幂等补齐），kind 白名单加 video/file/location，media 走与图片相同的端到端加密（e2eeSealMedia，落到 900000 字符上限），publicMessage 带 media；新增 GET/POST /api/live-location。⑩发现页新增留言板卡片：用 /api/guestbook/<我> 的最新留言 id 与本地 xingxing.gbSeen 比对算出未读数，底栏「发现」同步红点，进入自己留言板即标记已读；启动时拉一次、之后每 60 秒刷新。⑪安卓端：AndroidManifest 增加 ACCESS_FINE/COARSE_LOCATION，WebView 打开 setGeolocationEnabled 并实现 onGeolocationPermissionsShowPrompt（先要系统权限再放行网页），onShowFileChooser 改为按 accept 类型打开选择器（视频/文件不再被强制成图片选择器）。' },
    { code: 126, version: '4.15.24', notes: '4.15.24：UI/界面更新——①聊天页底部渐隐：与顶栏完全对称的写法，--xc-foot-h（视口底到第一个底栏元素顶的实测高度，ResizeObserver 监听输入条/引用条/正在输入 + window/visualViewport resize，输入框长高、引用条出现、键盘弹起都重新量；CSS 留 66px 兜底）把 .message-wrap 用负 margin 一路铺到屏幕最底，#message-list 的 padding-bottom 补足这个高度（滚到底时最后一条仍在输入条上方），纵向 mask 由「顶栏渐隐 + 输入条渐隐」合成（#000 → calc(100% - 输入条高度 - 10px) 后淡到 100%），消息滑到输入条玻璃下面渐渐淡出、下滑渐渐显现，不再在输入条上沿被直线切断；有群公告条时只保留底部渐隐；「回到最新消息」按钮上移到底栏上方，不会被玻璃盖住。②底部导航顶部那条横线：4.15.23 给底栏加的 ::before 折射亮线在 9999px 圆角上被拉成一根横贯整条的细椭圆，端点冲出圆角挂在外面（overflow:visible 也不裁），看起来就是顶边多出一条直横线；本次整条去掉，顶边只留 1px rgba(255,255,255,.38) 发丝描边 + 很淡的 inset 上沿落光（.26），跟左右下三边同一条线，圆角处不再有直线外挂。' },
    { code: 125, version: '4.15.23', notes: '4.15.23：UI/界面更新——玻璃统一：把聊天输入条（.composer.tg-composer）实测到的胶囊光学抽成变量 --xc-g-*，消息页会话胶囊、联系人页联系人胶囊、底部导航三处共用：①填充 rgba(255,255,255,.28)，backdrop-filter blur(40px) saturate(210%) brightness(1.04)，与输入条完全同参；②1px rgba(255,255,255,.46) 亮描边，内侧上沿 .55 白亮线、下沿 .07 暗线、左右 .20 侧光，外侧 0 10px 26px rgba(16,18,24,.12) 投影 + 0 0 12px 白色环境光；③顶部只留一层极淡落光（.13→0，62% 处收干），去掉了原先 4.15.20 盖满 48% 高度的白色高光雾，胶囊表面变平、通透；④上沿补一条 1.5px 的细折射亮线，左右用透明度自然淡出（不做硬断口，两端不留白），交给胶囊圆角裁切；⑤底部导航同款玻璃 + 同款描边，未选中图标/文字提到 #f4f5f8 保证亮玻璃上的可读性，选中项改成 rgba(41,151,255,.52) 蓝玻璃胶囊 + 白图标白字 + 上沿高光 + 蓝色外发光；⑥会话预览与时间文字提到 rgba(255,255,255,.80)。' },
    { code: 124, version: '4.15.22', notes: '4.15.22：UI/界面更新——聊天页顶栏改为「空心」：①顶栏容器不再占文档流，消息区用 margin-top:-var(--xc-head-h) 上移顶到屏幕最上，顶栏高度（51px + safe-area-top）转成 #message-list 的顶部内衬（padding-top: 顶栏高 + 12px），滚到最顶时首条消息位置与之前一致；②#message-list 加纵向 mask（transparent 0 → transparent safe+4px → #000 顶栏底+8px），消息上滑掠过顶栏在 51px 范围内渐隐、下滑渐显，不再在顶栏下缘被直线截断；③渐隐只作用在 #message-list 自己的 mask 上，顶栏容器、三枚胶囊（返回圆钮/昵称胶囊/更多圆钮）及其灰色投影一个像素都没动，投影仍压着消息完整显示；④顶栏空白处 pointer-events:none、三枚胶囊 auto，空白与胶囊间隙都能直接拖动消息列表；⑤群公告条可见时（#group-banner:not([hidden])）消息区回到原布局（不叠顶栏、不加 mask、不加顶部内衬），公告条仍排在顶栏下方。' },
    { code: 123, version: '4.15.21', notes: '4.15.21：修复群聊自身消息不显示、不解密——①解密路径按消息类型分流：新增 e2eeDecryptMessage()，message.groupId 存在时走 e2eeGroupOpen（g1: 文本 / g2: 媒体，AAD 带群号），不再把群密文丢进单聊 e2eeDecrypt 里必然返回 null；渲染侧因此不会再停在空白占位条或「无法解密」按钮上。②群密钥本机留底：新增 xx.e2ee.groupkeys.<uid> 加密存储（secureWrite），群主分发时把自己的那份直接落本地（服务器只收其他成员的包裹），e2eeGroupKey 先吃本地留底再拉服务器包裹，同版本去重按版本升序，最新版永远在末位；成员拿到手的每一版密钥也一并留底。③分发不再要求至少一个成员包裹：单人建群也能拿到可用群密钥，POST 失败不再吞掉本地密钥。④自己发的群消息明文加密落盘（x3PlainPut），重进群、切页、换机后自己的消息直接显示正文，会话列表预览同步正常。⑤「无法解密 · 点这里重新协商」对群聊可用：丢掉本群内存密钥后从本地留底 + 服务器包裹重新还原再解一次。⑥棘轮单向链保护只作用于单聊，群聊不再被这条保护短路。⑦渲染签名升级：xcMsgSig 加入解密状态（未解/失败/已解+长度）与媒体解密状态，异步解出来的正文不会再被“内容没变化”短路吞掉重绘。⑧群成员换公钥后旧包裹作废：/api/groups/:id/key 的 coverage 附带 keyAt/wrapAt，群主打开群时自动对“包裹早于现用公钥”的成员按同版本补发；会话列表最后一条密文也会在后台解出正文预览。' },
    { code: 122, version: '4.15.20', notes: '4.15.20：UI/界面更新——①通讯录页胶囊统一材质：GL 的形状来源 SHAPES 置空，着色器只负责页面底色（背景 blit 照旧，玻璃绘制分支因 rects 为空直接跳过，过绘制归零），消息页与会话页的列表胶囊全部由 CSS 普通毛玻璃接管，两页光学参数一致（rgba(20,22,30,.32) 底 + 纵向白渐变 .145/.060/.026/.048，backdrop blur(22px) saturate(180%) brightness(1.15)，1px rgba(255,255,255,.09) 描边，inset 1.5px 上缘亮边 .42）。②两端留白修掉：顶部 specular 伪元素由 left/right 9px 内缩改为 left:0/right:0 + border-radius:inherit，高光弧直接铺进胶囊两端圆角、由 overflow:hidden 与圆角裁切，不再在两端留出断开的白隙；同时 .list-card.chats-list 与 .contact-row 的左右 padding 强制 0、胶囊 width:100% 且 margin 左右 0，胶囊顶到列宽两缘（外侧仅保留 8px 页面边距与标题对齐）。③gl-glass 下把列表高光清成 0 的旧规则用更高特异性（叠加 :not(#__x) 与三 id）整段对冲，消息页与通讯录页都不会再被吃掉高光。修复了一些问题。' },
    { code: 121, version: '4.15.19', notes: '4.15.19：UI/界面更新——①消息页胶囊退出 WebGL，改回普通渲染 + 普通毛玻璃：会话列表的 .list-card 加 chats-list 标识，GL 的形状来源 SHAPES 由「#tab-content .list-card .list-item / .contact-row .list-item」收窄为「#tab-content .list-card:not(.chats-list) .list-item / .contact-row .list-item」，消息页胶囊不再由着色器绘制，也不再被 strip() 内联清空背景；通讯录页等其他胶囊仍走原 GL 管线。②CSS 普通毛玻璃：胶囊底色 rgba(20,22,30,.32) + 纵向白色渐变（顶部 .145 → 中部 .06 → 底部 .048），backdrop-filter blur(22px) saturate(180%) brightness(1.15)，1px rgba(255,255,255,.09) 描边；厚度用 inset 1.5px 上缘亮边 .42、-1px 下缘 .05、上方 22px 内发光 .30、下方内阴影 .38 与外侧 0 12px 26px -16px 落影；顶部 specular 用 ::before 贴住上沿 46% 高度的高光弧（.34 → .105 → 0，左右各内缩 9px，圆弧 999px/86%），并补一条 gl-glass 下把该伪元素清成 0 的旧规则的对冲规则，保证高光不被吃掉；按压只做 scale(.985) 轻微内收，浅色主题另留一套兜底。③背景去线条：背景着色器 FS_BG 原来用两条 sin 叠加做斜向细纹（sin((x*.85+y*.85)*.26) 与 sin((x*.31-y*.27)*.62)），在深色下会看出明显的斜向「线条」，改为无方向的高频 hash 抖动（fract(sin(dot(gl_FragCoord.xy, vec2(12.9898,78.233)))*43758.5453)），只用于消除渐变色带，视觉上不再有纹路。修复了一些问题。' },
    { code: 120, version: '4.15.18', notes: '4.15.18：UI/界面更新——①无限历史游标：Worker 单聊 GET /api/messages/:peerId 与群聊 GET /api/groups/:id/messages 支持 before=<消息id>&limit=<1..100>（默认100），内部按 id DESC 多取 1 条判定 hasMore 后裁回并按 ASC 返回，同时返回 hasMore 与 oldestId，复用现有 idx_messages_pair 与主键，不新增表/索引、不做 D1 迁移。前端聊天滚到顶部（scrollTop ≤ 120）时自动请求 limit=60&before=<当前已加载最小消息id>，mergeMessages 合并去重后按锚点消息恢复滚动位置，顶部显示「正在加载更早的消息…」，无更多时不再请求，失败 4 秒冷却避免反复重试；引用消息与聊天内搜索跳转若目标不在已加载范围会连续翻页（最多 12 页）查找后再滚动并高亮。②长会话虚拟滚动：已加载消息超过 140 条时只渲染当前视口附近的窗口（贴底 90 条、滑动窗口上限 140 条、距边缘 520px 时每次向上下扩展/平移 50 条），窗口外上下用 .msg-spacer 占位撑高，占位高度来自已测量行高缓存（每行含日期分隔约 9px 间距，未测过的按类型估算），消息行挂 ResizeObserver 在图片/媒体加载后更新缓存；窗口平移时按当前最上方可见消息做锚点恢复 scrollTop，不跳动、不重播入场动画；「回到最新消息」与键盘贴底会先把窗口拉回尾部；引用/搜索跳转会先把窗口移到目标附近再滚动。DOM 内 .message-row 节点数稳定在 140 左右，不再随历史条数增长。修复了一些问题。' },
    { code: 119, version: '4.15.17', notes: '4.15.17：UI/界面更新——①View Transitions 共享头像转场：支持 document.startViewTransition 的设备在会话列表/联系人/搜索结果与聊天页之间切换时，列表头像与顶栏头像使用同一 view-transition-name（xc-avatar）做位置与大小的平滑 morph（0.38s，cubic-bezier(.32,.72,0,1)），root 整页 0.2s 淡出/0.32s 淡入；进入时只给列表行头像打标、退出时只给顶栏头像打标，覆盖 openChat/openGroup 的全部入口（会话列表、联系人、搜索、深链、通知），closeChat 的 loadChats 延后到转场 finished 后执行，并加 700ms 单次兜底避免 finished 不 resolve 时列表不刷新；不支持 View Transitions 的老 WebView、系统减弱动态效果、?vt=0 或 localStorage xxp.vt=off 时静默走原来的即时切换。②WebGL 玻璃降分辨率：原来帧耗 >34ms 直接从 2x 降到 1x，现改为 2x→1x→0.75x 三档逐级降，每档 resize()+refresh(true) 后 300ms 复测；持续 >42ms 才整段退回 CSS 玻璃。原有 32ms 采集节流、rAF+140ms 兜底与滚动/Mutation 防抖不变。修复了一些问题。' },
    { code: 118, version: '4.15.16', notes: '4.15.16：UI/界面更新——①锁死深色主题、不再开放浅色：index.html 首屏内联强制 data-theme=night 并写入存储，normalizeTheme 无条件返回 night，历史浅色存储与设置面板的深浅卡片全部归一，设置/加号入口文案统一为「玻璃配色」；顺带修正内联脚本里 root 在 accent 读取之后才赋值导致自定义配色首屏不生效的问题（root 声明提前）。②聊天顶栏：完整玻璃模式的 .chat-header 由 overflow:hidden 改为 overflow:visible 并设 relative+z-index，三枚胶囊（返回、昵称、更多）的 box-shadow 不再被顶栏裁切，可完整向下蔓延到消息区，padding-bottom 增至 8px。③联系人列表：.contact-row 补 position:relative，右侧主页/备注/删除操作按钮不再相对更上层容器定位而错位或溢出。④切页分层：#tab-content 的 xcPageIn 去掉 translateY 只保留淡入，子项 xcItemIn 上浮由 10px 降到 6px，减少父级 transform 与子项 backdrop-filter 叠加造成的合成层重影。修复了一些问题。' },
    { code: 117, version: '4.15.15', notes: '4.15.15：UI/界面更新——聊天页顶栏三枚控件（返回圆钮、昵称胶囊、更多圆钮）原来的边缘色散只压了顶部高光与底边短冷线，左右侧面中段没有描边、底部灰蓝边在半途中断。本次改为 border-box 双层渐变描边（内层纵向玻璃渐变 + 外层 168deg 灰蓝渐变环），配合顶部 1px 内高光与底部内阴影，让整圈描边连续闭合、底部冷灰边延伸到左右两侧；浅色用中性灰蓝（去掉上一版偏紫），夜间用冷蓝收口，外投影与玻璃底色不变。修复了一些问题。' },
    { code: 116, version: '4.15.14', notes: '4.15.14：UI/界面更新——浅色模式白边修复：着色器在描边之前统一压住颜色上限（0.968），倒角高光在浅色模式降到 40%、玻璃体加白量从 0.22 降到 0.14，去掉了「高光顶满 → 后面只剩乘法 → 边界被 clamp 成纯白 1px 线」这条链路；GL 模式下关闭胶囊顶部那层 CSS 白色 specular，避免与着色器高光叠加成白雾；日间底部导航从纯白不透明改成半透明玻璃并减弱外投影。夜间参数未动。修复了一些问题。' },
    { code: 115, version: '4.15.13', notes: '4.15.13：UI/界面更新——消息页与联系人页的列表胶囊改为 WebGL2 实时折射：背景先渲染成贴图，胶囊内按 SDF 轮廓算出倒角高度与法线，再做双界面折射（IOR 1.46）与三路采样，倒角处才出高光、中心保持平整，胶囊里的背景斜纹会被真实弯折；边缘补 1px 方向性描边与外侧 30px 落影，日间夜间两套参数。页面底色改由着色器绘制，六套玻璃配色与深浅主题照常生效。低端机按实测帧率自动降级：先降到 1x 渲染，仍不足则本会话切回 CSS 玻璃。修复了一些问题。' },
    { code: 110, version: '4.13.22', notes: '4.13.19：UI/界面更新——卡片玻璃重做：中心 24px 模糊做正面采样，倒角用上缘亮线与紧贴边框的内侧挤压暗边还原边缘弯曲，左右两缘各一缕互补色做色散，高光只给左上受光一侧不再整圈发白；夜间玻璃跟着背景压深（联系人页同样生效），不再出现灰白色差；取消每张卡不同色调。进入聊天先用本地快照秒开并显示骨架气泡，消息列表不再随重绘重播入场动画，内容没变化时直接跳过渲染。修复了一些问题。' },
    { code: 106, version: '4.13.17', notes: '4.13.17：UI/界面更新——发送消息不再闪：消息列表改成最小改动渲染，实测发一条消息时 82 个消息行里 81 个原节点直接复用、14 张图 13 张不动，只有新消息和它前面那行会重建；新气泡也不再从透明淡入。会话卡片做成真正两端半圆的胶囊，底色只留 30% 半透明、模糊 34px、饱和度 205%，每张卡带一层极淡的粉/蓝/青/橙玻璃色，边缘是 1px 双界面亮边加底部冷色色散；低端机保留 18px 轻玻璃不再变白块。修复了一些问题。' },
    { code: 105, version: '4.13.16', notes: '4.13.16：UI/界面更新——发送消息不再闪：消息列表改成真正的最小改动渲染，没变化的气泡一个都不重建，新气泡入场也不再从透明开始，只做微弹；会话卡片换成真玻璃，底色降到 30% 半透明、模糊加到 34px、饱和度 205%，列表背后垫了粉紫青三层光斑让玻璃有东西可折，边缘补了 1px 双界面亮边与底部冷色色散；低端机不再一刀切关掉模糊，卡片保留 18px 轻玻璃。修复了一些问题。' },
    { code: 104, version: '4.13.15', notes: '4.13.15：UI/界面更新——聊天页闪动彻底修掉：消息列表不再每次都整块重建，改成按消息逐条复用旧节点，只有真变化的那几条重建，图片与头像不再重新加载闪一帧；同时给重绘后的按钮绑定加了防重复保护，避免监听器叠加导致点击触发多次。消息页与联系人页的会话行全部改成独立的圆角玻璃胶囊，一行一张卡，去掉连体卡片和行间分隔线，按下有回弹，长按菜单与原有功能不变。修复了一些问题。' },
    { code: 103, version: '4.13.14', notes: '4.13.14：UI/界面更新——聊天页不再闪：整页与列表的入场动画改成只在真正切换页面时播一次，消息重绘不再整屏重播，消息行间距改用统一外边距去掉负边距造成的布局跳动；顶栏好友头像改为胶囊内部的独立一块，不再被玻璃背景盖住或裁掉，名字过长自动省略。修复了一些问题。' },
    { code: 102, version: '4.13.13', notes: '4.13.13：UI/界面更新——气泡粉紫在夜间/深色模式下保持原亮度不再发暗，气泡内文字强制深色；修掉「切主题后气泡变灰」的问题。修复了一些问题。' },
    { code: 101, version: '4.13.12', notes: '4.13.12：UI/界面更新——聊天气泡改用樱粉（自己）与雾紫（对方）渐变配深字，尾角收成 7px 更贴合对话方向，阴影改成同色相柔光；消息条内边距、行高、字重统一，同一人连续消息收得更紧、换人时自动拉开；时间与已读状态统一到 11px 第二层灰。动效接入 GitHub star 最高的 animate.css（83.1k），新消息气泡弹入、切页淡入上浮、列表逐条错开、点开聊天轻推、按钮与列表按压回弹，并遵循系统「减少动态效果」设置。修复了一些问题。' },
    { code: 100, version: '4.13.11', notes: '4.13.11：UI/界面更新——聊天气泡换色，自己发的是亮黄渐变配深字，对方是亮青渐变配深字，两种都高饱和更醒目，深色模式同样生效；气泡内引用块、语音按钮、链接跟着换深色。修复了一些问题。' },
    { code: 99, version: '4.13.10', notes: '4.13.10：UI/界面更新——聊天顶栏降成 48px 并让出状态栏安全区，返回键、好友信息、更多按钮拆成三块独立玻璃；玻璃底色降到 26% 半透明、模糊加到 40px、饱和度 210%，只保留 1px 边缘高光与底部冷色折射边，去掉之前那条假白亮线和成片白雾；输入区同样改成单层透明玻璃。修复了一些问题。' },
    { code: 98, version: '4.13.9', notes: '4.13.9：UI/界面更新——聊天页顶栏和底部输入区改成左右留边的两端半圆玻璃岛，四角全圆、不再贴边直角，玻璃上缘加一条折射亮线；自己的气泡蓝加深、对方气泡改实底，时间戳字号与颜色提亮，勾选框边框加粗、选中用实色；深色模式气泡改成暗玻璃配白字。修复了一些问题。' },
    { code: 97, version: '4.13.8', notes: '4.13.8：UI/界面更新——全站按液态玻璃规范重做材质：底栏、顶栏、输入区、弹层改成真玻璃（模糊+饱和度+亮度+边缘高光），卡片和气泡用同几何的等效玻璃；背景加了环境光层，玻璃才有东西可折射；内容层永不参与模糊，文字图标始终清晰。修复了一些问题。' },
    { code: 96, version: '4.13.7', notes: '4.13.7：修复了一些问题。' },
    { code: 95, version: '4.13.6', notes: '4.13.6：UI/界面更新——客户端与管理端彻底拆开，客户端只保留聊天，管理功能只留在 ADM 管理端；设置里不再有「换服务器」入口，服务器固定。修复了一些问题。' },
    { code: 94, version: '4.13.5', notes: '修复了一些问题' },
    { code: 93, version: '4.13.4', notes: '修复了一些问题' },
    { code: 92, version: '4.13.3', notes: '修复了一些问题' },
    { code: 91, version: '4.13.2', notes: '修复了一些问题' },
    { code: 90, version: '4.13.1', notes: '修复了一些问题' },
    { code: 89, version: '4.13.0', notes: '4.13.0：安全更新——换成正式签名证书，移除「安装应用」权限，更新改为下载完由你点「立即安装」，默认禁止明文流量。本版签名变了，需先卸载旧版再安装。' },
    { code: 88, version: '4.12.1', notes: '4.12.1：UI/界面更新——账号与安全、找回密码、管理端邮件服务页面精简为输入框加按钮，去掉说明文字；修复了一些问题。' },
    { code: 87, version: '4.12.0', notes: '4.12.0：设置里新增「账号与安全」，可以绑定邮箱，忘记密码自己在登录页重置；修复了一些问题。' },
    { code: 86, version: '4.11.1', notes: '4.11.1：修复了一些问题。' },
    { code: 85, version: '4.11.0', notes: '4.11.0：管理端 GitHub 改为全功能反代——登录、搜索、看 Issues/PR、点星收藏、评论提交都能在 App 内完成，302 跳转、Cookie、表单提交全部经加速站往返；新增刷新与菜单键，Release 附件可直接下载安装。修复了一些问题。' },
    { code: 84, version: '4.10.9', notes: '4.10.9：管理端内置 GitHub 换成 XChat 加速站——请求走自建反代，不装 VPN、不开代理，点开直接能看到仓库页面和代码；raw 文件、Release 下载全部经加速站出网；保留官方直连与两条镜像线路随时切换。修复了一些问题。' },
    { code: 83, version: '4.10.8', notes: '4.10.8：新增管理端 GitHub 内置浏览器——点「工具 → GitHub」直接在 App 内打开，不用跳外部浏览器；内置官方直连与两条镜像线路，raw、codeload、release 下载自动走加速节点，系统开了全局代理时自动跟随；修复了一些问题。' },
    { code: 82, version: '4.10.7', notes: '4.10.7：安装包改为正式版签名构建，去掉调试标记，降低系统安全扫描误报；管理端完整更新日志改为折叠列表，不再占满屏幕。' },
    { code: 81, version: '4.10.6', notes: '4.10.6：服务端更新——更新推送改为实时下发，管理端点一次推送，在线客户端 10 秒内收到顶部提醒条；推送走同步通道，不依赖冷启动。' },
    { code: 80, version: '4.10.5', notes: '4.10.5：服务端更新——客户端更新日志统一显示「修复了一些问题」，完整日志改由后台维护；新增管理端更新推送，可向所有客户端发一条更新提醒。' },
    { code: 79, version: '4.10.4', notes: '4.10.4：UI/界面更新——设置页和各个设置面板的说明文字全部精简到一句话，去掉了重复解释。修复了一些问题。' },
    { code: 78, version: '4.10.3', notes: '4.10.3：UI/界面更新——管理端用户列表和详情能直接看到每台设备当前的 APP 版本；三键导航的手机上底部输入框、底栏不再被系统导航键压住；聊天页顶部和会话列表不再显示加密字样（加密行为不变）。修复了一些问题。' },
    { code: 77, version: '4.10.2', notes: '4.10.2：安全更新——登录失败 10 分钟内超过 8 次会临时锁定；会话令牌改为哈希存储（旧令牌自动升级，已登录的设备不会掉线）；网页补齐防嗅探、防嵌套、强制 HTTPS 等安全响应头；对端缺少密钥时会明确提示消息以明文发出；修复了一些问题。' },
    { code: 76, version: '4.10.1', notes: '4.10.1：界面更新——图片消息不再显示多余的「无法解密」提示，解密失败可直接点重试；通话头像裁切修正；修复了一些问题。' },
    { code: 75, version: '4.10.0', notes: '4.10.0：界面更新——音视频通话界面全部重做（沉浸式头像背景、圆形控制键、视频画中画）；消息气泡不再显示“端到端加密”字样，仍默认全程加密；加号里的相机改成真实取景拍照，支持翻转镜头、直接发送；修复了一些问题。' },
    { code: 74, version: '4.9.9', notes: '4.9.9：界面更新——给老版本浏览器内核补齐布局兜底（间距、悬浮层、毛玻璃背景全部回退为实色），小屏机型输入栏与列表不再错位；修复了一些问题。' },
    { code: 73, version: '4.9.8', notes: '4.9.8：界面更新——底部导航沉到底部，兼容老版浏览器内核并精简低性能机型的重度特效；修复了一些问题。' },
    { code: 72, version: '4.9.7', notes: '4.9.7：界面更新——录音时去掉白色提示条，语音气泡去掉白底方块，消息列表与底部导航按屏幕宽度重新适配；修复了一些问题。' },
    { code: 71, version: '4.9.6', notes: '4.9.6：界面更新——按住录音时上方弹出读秒圆角框（带弹入动效），语音键和读秒框高亮，界面其余部分轻微模糊；修复了一些问题。' },
    { code: 70, version: '4.9.5', notes: '4.9.5：界面更新——点语音按钮后「按住 说话」直接覆盖输入框与表情按钮，键盘与语音两种模式切换加入层叠过渡动效；修复了一些问题。' },
    { code: 69, version: '4.9.4', notes: '4.9.4：界面更新——表情系统精简为「表情 / 动态 / 我的」三栏，去掉重复表情和多余分类；表情按钮换成线条笑脸，独立放在输入框和加号中间；修复了一些问题。' },
    { code: 68, version: '4.9.3', notes: '4.9.3：界面更新——语音改为点一下切换：麦克风与输入框互换位置，长按“按住 说话”开始录音，松开发送、上滑取消，再点键盘切回打字；修复了一些问题。' },
    { code: 67, version: '4.9.2', notes: '4.9.2：界面更新——聊天页顶部只留“更多”，语音和视频通话收进加号面板；好友主页去掉勋章墙、留言板和星星兽入口；修复了一些问题。' },
    { code: 66, version: '4.9.1', notes: '4.9.1：界面更新——加号面板只留功能宫格；聊天设置去掉所有前置图标，免打扰、置顶、悄悄话、密文模式合并到一处，重复项清理掉；修复了一些问题。' },
    { code: 65, version: '4.9.0', notes: '4.9.0：界面更新——聊天输入栏改成微信式排布（左语音、中间输入框、右加号），发图片、拍摄、语音通话、视频通话全部集中到加号面板；修复了一些问题。' },
    { code: 64, version: '4.8.0', notes: '4.8.0：界面更新——发现页只保留今日一句、今天的心情和长条「我的二维码」；ADM 管理端换成 Apple 界面，新增服务器设置与深色模式。' },
    { code: 63, version: '4.6.0–4.7.0', notes: '4.6.0–4.7.0：修复了一些问题。' },
    { code: 62, version: '4.5.0', notes: '4.5.0：界面更新——安卓 10 及以上全量适配，全屏铺满，挖孔与手势条不再留黑边，网页组件过旧会提示升级。' },
    { code: 61, version: '3.7.0–4.4.0', notes: '3.7.0–4.4.0：安全更新——端到端加密全流程上线：X3DH 协商、双棘轮逐条换钥、图片语音群聊全程加密、私钥存安全区并用口令包裹、流量混淆隐藏真实 IP、服务器只转发密文不留日志；截屏需对方同意，管理员除外。' },
    { code: 60, version: '3.6.0–3.6.9', notes: '3.6.0–3.6.9：界面更新——换成深色星形图标，加入应用锁与后台自动上锁模糊。' },
    { code: 59, version: '3.5.0', notes: '3.5.0 及更早：修复了一些问题。' },
  ],

  // ---- 管理端 ADM 自己的版本线，与 XChat 客户端版本完全分开 ----
  // ADM 从 1.0.0 起单独计数，不再跟着 XChat 的 4.x 走。
  ADM_VERSION: '1.0.5',
  ADM_VERSION_CODE: 6,
  ADM_DATE: '2026-12-22',
  ADM_NOTES: ['修复了一些问题'],
  ADM_CHANGELOG_SEED: [
    { code: 5, version: '1.0.4', notes: '1.0.4：UI/界面更新——管理端顶栏同样改成两端半圆的玻璃岛，和客户端保持一致；卡片与底部导航的边缘高光加强。修复了一些问题。' },
    { code: 4, version: '1.0.3', notes: '1.0.3：UI/界面更新——管理端同步 XChat 的液态玻璃材质：底部导航改成悬浮玻璃胶囊，顶栏和弹层改成玻璃，卡片带边缘高光，背景加环境光。修复了一些问题。' },
    { code: 3, version: '1.0.2', notes: '1.0.2：UI/界面更新——邮件服务收成一行摘要加开关，其余进「高级设置」；XChat 客户端更新日志和 ADM 更新日志一起放到系统页最下面，服务端日志归到服务端通道；合并版（管理+聊天）正式下线，本端就是唯一的管理入口。修复了一些问题。' },
    { code: 2, version: '1.0.1', notes: '1.0.1：UI/界面更新——更新日志卡片滑到底不再压住底部导航；ADM 版本号与 XChat 分开，改为读取本机安装包的真实版本；ADM 有了自己的更新日志与推送。修复了一些问题。' },
    { code: 1, version: '1.0.0', notes: '1.0.0：管理端从 XChat 的版本线里独立出来，版本号单独计。' },
  ],
  ADM_PUSH: [],

  // ---- 服务端（网页 / 管理端）自己的更新通道，与客户端 APP 完全分开 ----
  SERVER_VERSION: '4.13.5-s4',
  SERVER_VERSION_CODE: 18,
  SERVER_DATE: '2026-12-20',
  SERVER_CHANGELOG_SEED: [
    { code: 18, version: '4.13.5-s4', notes: '服务端更新——合并版下线，产品线只剩 XChat 客户端与 ADM 管理端两个包；客户端 4.13.6、ADM 1.0.2 分别推送，地址各自独立。修复了一些问题。' },
    { code: 17, version: '4.13.5-s3', notes: '服务端更新——邮件服务页简化成「摘要 + 开关 + 高级设置」，默认只露一行状态；管理端系统页把 XChat 客户端更新日志和 ADM 更新日志一起放到页面最下面，服务端日志并入服务端更新通道。修复了一些问题。' },
    { code: 16, version: '4.13.5-s2', notes: '服务端更新——管理端 ADM 有了自己独立的更新日志与推送通道，版本号与 XChat 分成两条线；管理端日志卡片下滑不再压住底部导航。修复了一些问题。' },
    { code: 15, version: '4.13.5-s1', notes: '服务端更新——管理端更新日志点开只播换卡动效，列表顺序固定按版本，不再被打乱；客户端底栏光晕改为每项自带，跟随当前页。' },
    { code: 14, version: '4.13.4-s1', notes: '服务端更新——修好应用内「立即安装」点了没反应：补回安装未知应用权限、更新包改用应用自己的 content:// 地址交给系统安装器、缺权限时自动跳设置并在返回后接着装。' },
    { code: 13, version: '4.13.3-s1', notes: '服务端更新——管理端完整更新日志改成堆叠换卡：默认最上面一张是展开的，点哪一张哪一张换到最上层，下面整摞 0.42 秒让位下沉；客户端新增蓄力发送、底栏光标导航光晕、邮箱验证码六格点亮。' },
    { code: 12, version: '4.13.2-s1', notes: '修复换设备后新旧密钥签名不一致导致消息解不开的问题，新增「重新同步会话」。' },
    { code: 11, version: '4.13.1-s1', notes: '修复管理端在 App 内点「重置密码」「改昵称」没有反应的问题（WebView 弹窗支持）。' },
    { code: 10, version: '4.13.0-s1', notes: '服务端更新——三端安装包改用正式签名证书并收紧权限，下载页同步 4.13.0 安装说明。' },
    { code: 9, version: '4.12.2-s1', notes: '服务端更新——邮件服务支持 QQ / 163 邮箱授权码直连发信（Cloudflare TCP，无需注册任何第三方服务），管理端可选 Brevo、QQ、163 或自定义 SMTP，新增 SMTP 连通性检测。' },
    { code: 8, version: '4.12.0-s1', notes: '服务端更新——上线邮箱绑定系统：验证码发信（Brevo）、邮件验证、邮箱登录、忘记密码自助重置（重置后所有设备下线）、绑定审计日志；管理端新增「邮件服务」配置面板、发信测试、用户核验/解绑邮箱、生成临时密码。' },
    { code: 7, version: '4.11.2-s1', notes: '服务端更新——修复联系人搜索搜不到人的问题：请求带随机参数时查询词会被污染（搜「涟漪」实际搜的是「涟漪?_n=…」），现在服务端自动清洗查询词，新旧客户端都能正常搜到好友；聊天记录搜索同步修好。' },
    { code: 6, version: '4.11.1-s2', notes: '服务端更新——GitHub 加速站提速：静态资源与公开页面走边缘缓存（资源 7 天、页面 60 秒），遥测请求直接短路；页面界面按词条替换为中文，登录页、仓库页、议题、搜索的菜单和按钮都显示中文。' },
    { code: 5, version: '4.11.0-s1', notes: '服务端更新——/gh/ 反代升级为全功能：支持 POST/PUT/PATCH/DELETE、Cookie 与登录态透传、302 跳转改写、表单直提，修掉了只输 github.com 就打不开（Not found）的问题。' },
    { code: 4, version: '4.10.9-s4', notes: '服务端更新——新增 /gh/ GitHub 加速站反代：套在同一个已可访问的域名下，App 内不开 VPN 也能浏览仓库、看文件、下 Release。' },
    { code: 3, version: '4.10.8-s3', notes: '服务端更新——管理端「工具」区新增 GitHub 入口；服务端版本与服务端日志跟随本轮部署。' },
    { code: 2, version: '4.10.7-s2', notes: '服务端更新——管理端完整更新日志改成一摞堆叠卡片：默认只露出版本标题条，点一下带弹开动效展开全文，再点收起；服务端与客户端拆成两条更新通道，可以单独推送，互不影响。' },
    { code: 1, version: '4.10.7-s1', notes: '服务端更新——完整更新日志上云，随网页部署即时生效，不需要重新装包。' },
  ],

  // 界面站点地址：如果之后把界面挪到别处，改这里一行即可
  UI_ORIGIN: UI_ORIGIN_DEFAULT
};

const UI_MISSING = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui,sans-serif;padding:24px;line-height:1.8"><h2>界面文件还没放好</h2><p>先部署前端页面（Cloudflare Pages），再把本 Worker 绑定到同一域名。</p><p>后端自检 /api/health</p></body>';

// 界面文件（HTML/JS/CSS）放在另一个免费站点上，这里只做转发，代码因此保持很小，方便手机上粘贴


/* ------------------------------- 小工具 ------------------------------- */

const encoder = new TextEncoder();

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'SAMEORIGIN',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(self), microphone=(self), geolocation=(self)',
  'strict-transport-security': 'max-age=31536000; includeSubDomains'
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type, authorization',
      'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS'
    }
  });
}

function fail(message, status = 400) {
  return json({ error: message }, status);
}

function bytesToHex(bytes) {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  return bytes;
}

function randomHex(size) {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(size)));
}

async function hashPassword(password, saltHex, iterations) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: hexToBytes(saltHex), iterations, hash: 'SHA-256' },
    key,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

function decodeAsset(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function contentType(file) {
  if (file.endsWith('.html')) return 'text/html; charset=utf-8';
  if (file.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (file.endsWith('.css')) return 'text/css; charset=utf-8';
  if (file.endsWith('.svg')) return 'image/svg+xml';
  if (file.endsWith('.jpg') || file.endsWith('.jpeg')) return 'image/jpeg';
  if (file.endsWith('.png')) return 'image/png';
  if (file.endsWith('.webp')) return 'image/webp';
  if (file.endsWith('.ico')) return 'image/x-icon';
  if (file.endsWith('.json')) return 'application/json; charset=utf-8';
  if (file.endsWith('.webmanifest')) return 'application/manifest+json; charset=utf-8';
  if (file.endsWith('.apk')) return 'application/vnd.android.package-archive';
  if (file.endsWith('.woff2')) return 'font/woff2';
  return 'application/octet-stream';
}

/* ------------------------------- 数据库 ------------------------------- */

let schemaReady = null;

function ensureSchema(env) {
  if (!schemaReady) {
    schemaReady = env.DB.batch([
      env.DB.prepare('CREATE TABLE IF NOT EXISTS users ( id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, nickname TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, iter INTEGER NOT NULL DEFAULT 12000, created_at TEXT NOT NULL, avatar TEXT, signature TEXT )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS sessions ( token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created_at TEXT NOT NULL )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS login_attempts ( key TEXT PRIMARY KEY, count INTEGER NOT NULL, first_at TEXT NOT NULL )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS contacts ( user_id INTEGER NOT NULL, contact_id INTEGER NOT NULL, remark TEXT, PRIMARY KEY (user_id, contact_id) )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS messages ( id INTEGER PRIMARY KEY AUTOINCREMENT, sender_id INTEGER NOT NULL, recipient_id INTEGER NOT NULL, text TEXT NOT NULL, client_id TEXT, created_at TEXT NOT NULL, read_at TEXT, group_id INTEGER, image TEXT, reply_to_id INTEGER )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS presence ( user_id INTEGER PRIMARY KEY, last_seen TEXT NOT NULL )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS typing ( user_id INTEGER NOT NULL, peer_id INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY (user_id, peer_id) )'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages(sender_id, recipient_id, id)'),
      env.DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client ON messages(sender_id, client_id) WHERE client_id IS NOT NULL'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS groups (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner_id INTEGER NOT NULL, created_at TEXT NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS group_members (group_id INTEGER NOT NULL, user_id INTEGER NOT NULL, joined_at TEXT NOT NULL, muted_until TEXT, PRIMARY KEY (group_id, user_id))'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS call_signals (id INTEGER PRIMARY KEY AUTOINCREMENT, from_user_id INTEGER NOT NULL, to_user_id INTEGER NOT NULL, kind TEXT NOT NULL, payload TEXT, created_at TEXT NOT NULL)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_call_signals_to ON call_signals(to_user_id, id)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS group_reads (group_id INTEGER NOT NULL, user_id INTEGER NOT NULL, last_read_id INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (group_id, user_id))'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS group_polls (id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL, creator_id INTEGER NOT NULL, question TEXT NOT NULL, options TEXT NOT NULL, multi INTEGER NOT NULL DEFAULT 0, closed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS group_poll_votes (poll_id INTEGER NOT NULL, user_id INTEGER NOT NULL, option_idx INTEGER NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (poll_id, user_id, option_idx))'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS moments (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, text TEXT NOT NULL, image TEXT, created_at TEXT NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS moment_likes (moment_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (moment_id, user_id))'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS moment_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, moment_id INTEGER NOT NULL, user_id INTEGER NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_moments_user ON moments(user_id, id)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_moment_comments ON moment_comments(moment_id, id)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS e2ee_keys ( user_id INTEGER PRIMARY KEY, public_key TEXT NOT NULL, fingerprint TEXT, updated_at TEXT NOT NULL )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS group_keys ( group_id INTEGER NOT NULL, user_id INTEGER NOT NULL, wrapped TEXT NOT NULL, from_user_id INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, PRIMARY KEY (group_id, user_id, version) )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS e2ee_backups ( user_id INTEGER PRIMARY KEY, blob TEXT NOT NULL, salt TEXT NOT NULL, iterations INTEGER NOT NULL, updated_at TEXT NOT NULL )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS e2ee_signed_prekeys ( user_id INTEGER PRIMARY KEY, key_id INTEGER NOT NULL, public_key TEXT NOT NULL, signature TEXT NOT NULL, updated_at TEXT NOT NULL )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS e2ee_prekeys ( user_id INTEGER NOT NULL, key_id INTEGER NOT NULL, public_key TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, PRIMARY KEY (user_id, key_id) )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS announcements (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, created_at TEXT NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS moment_visits (moment_id INTEGER NOT NULL, user_id INTEGER NOT NULL, viewed_at TEXT NOT NULL, PRIMARY KEY (moment_id, user_id))'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS moods (user_id INTEGER NOT NULL, day TEXT NOT NULL, mood TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL, PRIMARY KEY (user_id, day))'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS guestbook (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL, author_id INTEGER NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS live_locations (session TEXT NOT NULL, user_id INTEGER NOT NULL, lat REAL, lng REAL, enc TEXT, active INTEGER DEFAULT 1, updated_at TEXT NOT NULL, PRIMARY KEY (session, user_id))'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS games (id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT, updated_at TEXT NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS pets (pair_key TEXT PRIMARY KEY, name TEXT NOT NULL, exp INTEGER NOT NULL DEFAULT 0, last_fed TEXT, last_pet TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)'),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS admin_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, admin_id INTEGER NOT NULL, action TEXT NOT NULL, target TEXT, detail TEXT, created_at TEXT NOT NULL)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS shot_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, from_id INTEGER NOT NULL, to_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, handled_at TEXT, approved_until TEXT)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS friend_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, from_user_id INTEGER NOT NULL, to_user_id INTEGER NOT NULL, message TEXT, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, handled_at TEXT)"),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_friend_requests_to ON friend_requests(to_user_id, status, id)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_friend_requests_from ON friend_requests(from_user_id, status, id)'),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS relationships (id INTEGER PRIMARY KEY AUTOINCREMENT, user_a INTEGER NOT NULL, user_b INTEGER NOT NULL, type TEXT NOT NULL, level INTEGER NOT NULL DEFAULT 1, points INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending', requester_id INTEGER NOT NULL, created_at TEXT NOT NULL, accepted_at TEXT, updated_at TEXT NOT NULL)"),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_relationships_pair ON relationships(user_a, user_b, status)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS app_changelog ( version_code INTEGER PRIMARY KEY, version TEXT NOT NULL, notes TEXT NOT NULL, updated_at TEXT NOT NULL )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS app_push ( id INTEGER PRIMARY KEY AUTOINCREMENT, version_code INTEGER NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS server_changelog ( version_code INTEGER PRIMARY KEY, version TEXT NOT NULL, notes TEXT NOT NULL, updated_at TEXT NOT NULL )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS server_push ( id INTEGER PRIMARY KEY AUTOINCREMENT, version_code INTEGER NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS adm_changelog ( version_code INTEGER PRIMARY KEY, version TEXT NOT NULL, notes TEXT NOT NULL, updated_at TEXT NOT NULL )'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS adm_push ( id INTEGER PRIMARY KEY AUTOINCREMENT, version_code INTEGER NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL )'),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS email_bindings (user_id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'pending', code_hash TEXT, code_expires_at TEXT, code_attempts INTEGER NOT NULL DEFAULT 0, code_purpose TEXT, created_at TEXT NOT NULL, verified_at TEXT, updated_at TEXT NOT NULL)"),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_email_bindings_email ON email_bindings(email)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS email_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, action TEXT NOT NULL, email TEXT, ip TEXT, detail TEXT, created_at TEXT NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS email_throttle (key TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0, first_at TEXT NOT NULL)')
    ]).then((result) => migrateColumns(env).then(() => seedChangelog(env)).then(() => seedServerChangelog(env)).then(() => seedAdmChangelog(env)).then(() => result)).catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  return schemaReady;
}

/** 首次建库把现存的完整更新日志灌进去，之后由后台维护。 */
async function seedChangelog(env) {
  try {
    const row = await env.DB.prepare('SELECT COALESCE(MAX(version_code), 0) AS mx FROM app_changelog').first();
    // 按最高版本号判断：种子里有比库里更新的版本就补缺（INSERT OR IGNORE，已经改过的不动）
    const latestSeed = Math.max(0, ...CONFIG.APP_CHANGELOG_SEED.map((item) => Number(item.code) || 0));
    if (Number(row && row.mx) >= latestSeed) return;
    const now = new Date().toISOString();
    await env.DB.batch(CONFIG.APP_CHANGELOG_SEED.map((item) => env.DB.prepare(
      'INSERT OR IGNORE INTO app_changelog (version_code, version, notes, updated_at) VALUES (?, ?, ?, ?)'
    ).bind(item.code, item.version, item.notes, now)));
  } catch (error) {}
}

/** 服务端更新通道的种子日志，同样只在缺条时补。 */
async function seedServerChangelog(env) {
  try {
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM server_changelog').first();
    if (Number(row && row.n) >= CONFIG.SERVER_CHANGELOG_SEED.length) return;
    const now = new Date().toISOString();
    await env.DB.batch(CONFIG.SERVER_CHANGELOG_SEED.map((item) => env.DB.prepare(
      'INSERT OR IGNORE INTO server_changelog (version_code, version, notes, updated_at) VALUES (?, ?, ?, ?)'
    ).bind(item.code, item.version, item.notes, now)));
  } catch (error) {}
}

/** 管理端 ADM 自己的更新日志种子。 */
async function seedAdmChangelog(env) {
  try {
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM adm_changelog').first();
    if (Number(row && row.n) >= CONFIG.ADM_CHANGELOG_SEED.length) return;
    const now = new Date().toISOString();
    await env.DB.batch(CONFIG.ADM_CHANGELOG_SEED.map((item) => env.DB.prepare(
      'INSERT OR IGNORE INTO adm_changelog (version_code, version, notes, updated_at) VALUES (?, ?, ?, ?)'
    ).bind(item.code, item.version, item.notes, now)));
  } catch (error) {}
}

/** 管理端 ADM 最近一次推送。 */
let pushAdmCache = { at: 0, value: null };
async function latestAdmPush(env) {
  if (Date.now() - pushAdmCache.at < 20000) return pushAdmCache.value;
  let value = null;
  try {
    const row = await env.DB.prepare('SELECT id, version_code, text, created_at FROM adm_push ORDER BY id DESC LIMIT 1').first();
    if (row) value = { id: row.id, versionCode: row.version_code, text: row.text, at: row.created_at };
  } catch (error) {}
  pushAdmCache = { at: Date.now(), value };
  return value;
}

/** 老库补列：群聊和图片是 2.2.0 新加的，用 ALTER 幂等补齐。 */
let columnsReady = null;
function migrateColumns(env) {
  if (!columnsReady) {
    const statements = [
      'ALTER TABLE messages ADD COLUMN group_id INTEGER',
      'ALTER TABLE messages ADD COLUMN image TEXT',
      'ALTER TABLE messages ADD COLUMN reply_to_id INTEGER',
      'ALTER TABLE messages ADD COLUMN recalled_at TEXT',
      'ALTER TABLE users ADD COLUMN avatar TEXT',
      'ALTER TABLE users ADD COLUMN signature TEXT',
      'ALTER TABLE contacts ADD COLUMN remark TEXT',
      'ALTER TABLE messages ADD COLUMN kind TEXT',
      'ALTER TABLE messages ADD COLUMN voice TEXT',
      'ALTER TABLE messages ADD COLUMN voice_dur INTEGER',
      'ALTER TABLE messages ADD COLUMN burn INTEGER DEFAULT 0',
      'ALTER TABLE messages ADD COLUMN deliver_at TEXT',
      'ALTER TABLE messages ADD COLUMN meta TEXT',
      'ALTER TABLE messages ADD COLUMN burned_at TEXT',
      'ALTER TABLE users ADD COLUMN frame TEXT',
      'ALTER TABLE users ADD COLUMN name_style TEXT',
      'ALTER TABLE users ADD COLUMN banned INTEGER DEFAULT 0',
      'ALTER TABLE groups ADD COLUMN avatar TEXT',
      'ALTER TABLE groups ADD COLUMN announcement TEXT',
      'ALTER TABLE moments ADD COLUMN images TEXT',
      'ALTER TABLE messages ADD COLUMN e2ee INTEGER DEFAULT 0',
      'ALTER TABLE messages ADD COLUMN media TEXT',
      'ALTER TABLE messages ADD COLUMN media_meta TEXT',
      'ALTER TABLE users ADD COLUMN app_version TEXT',
      'ALTER TABLE users ADD COLUMN app_platform TEXT',
      'ALTER TABLE users ADD COLUMN app_version_at TEXT',
      'ALTER TABLE live_locations ADD COLUMN enc TEXT',
      'ALTER TABLE group_members ADD COLUMN muted_until TEXT'
    ];
    columnsReady = Promise.all(statements.map((sql) => env.DB.prepare(sql).run().catch(() => null)))
      .catch(() => null);
  }
  return columnsReady;
}

function publicUser(row) {
  return { id: row.id, username: row.username, nickname: row.nickname, avatar: row.avatar || null, signature: row.signature || '', frame: row.frame || null, nameStyle: row.name_style || null, createdAt: row.created_at };
}

function publicMessage(row) {
  const recalled = Boolean(row.recalled_at);
  return {
    id: row.id,
    senderId: row.sender_id,
    recipientId: row.recipient_id,
    groupId: row.group_id || null,
    kind: row.kind || 'text',
    e2ee: Boolean(row.e2ee),
    // 撤回后连内容一起收回，别人的手机上也看不到原文了
    text: recalled ? '' : row.text,
    image: recalled ? null : (row.image || null),
    media: recalled ? null : (row.media || null),
    voice: recalled ? null : (row.voice || null),
    voiceDur: recalled || !row.voice_dur ? null : row.voice_dur,
    burn: Boolean(row.burn),
    burned: Boolean(row.burned_at),
    deliverAt: row.deliver_at || null,
    meta: recalled ? null : (row.meta || null),
    clientId: row.client_id,
    createdAt: row.created_at,
    readAt: row.read_at,
    replyToId: row.reply_to_id || null,
    recalled,
    recalledAt: row.recalled_at || null
  };
}

/** 时光胶囊还没到点：发送者自己那边只显示一个上锁的占位。 */
function decorateForViewer(row, message, viewerId) {
  if (row.deliver_at && new Date(row.deliver_at).getTime() > Date.now() && Number(row.sender_id) === Number(viewerId)) {
    message.locked = true;
    message.text = '';
    message.image = null;
    message.voice = null;
    message.voiceDur = null;
    message.meta = null;
  }
  return message;
}

/** 给一批消息补上「被引用的那条」的摘要，前端直接用。 */
async function attachReplies(env, messages) {
  const ids = Array.from(new Set(messages.map((item) => Number(item.replyToId)).filter((id) => Number.isFinite(id) && id > 0)));
  if (!ids.length) return messages;
  const placeholders = ids.map(() => '?').join(',');
  const rows = await env.DB.prepare(
    'SELECT m.id, m.sender_id, m.text, m.image, m.e2ee, u.nickname, u.avatar FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.id IN (' + placeholders + ')'
  ).bind(...ids).all();
  const map = new Map();
  for (const row of rows.results || []) {
    map.set(row.id, {
      id: row.id,
      senderId: row.sender_id,
      senderName: row.nickname,
      avatar: row.avatar || null,
      text: row.e2ee ? '🔒 加密消息' : (row.text || ''),
      image: row.image || null
    });
  }
  for (const message of messages) {
    const found = message.replyToId ? map.get(Number(message.replyToId)) : null;
    if (found) message.reply = { id: found.id, senderId: found.senderId, senderName: found.senderName, text: found.text.slice(0, 80), hasImage: Boolean(found.image) };
  }
  return messages;
}

/** 群消息里要显示“谁说的”，所以带上发送者的昵称和头像种子。 */
function publicGroupMessage(row, users) {
  const message = publicMessage(row);
  const sender = users && users.get(row.sender_id);
  message.sender = sender ? { id: sender.id, nickname: sender.nickname, username: sender.username, avatar: sender.avatar || null, frame: sender.frame || null, nameStyle: sender.name_style || null } : null;
  return message;
}


/* --------------------------- GitHub 加速站（全功能反代） --------------------------- */

/* ---- GitHub 页面中文词典（官方无中文界面，这里在页面里做词条替换） ---- */
const GH_I18N_MAP = {
  'Code': '代码', 'Issues': '议题', 'Pull requests': '拉取请求', 'Actions': '操作',
  'Projects': '项目', 'Wiki': '维基', 'Security': '安全', 'Insights': '洞察',
  'Settings': '设置', 'Discussions': '讨论', 'Star': '星标', 'Unstar': '取消星标',
  'Starred': '已星标', 'Fork': '复刻', 'Forks': '复刻', 'Watch': '关注',
  'Unwatch': '取消关注', 'Watching': '正在关注', 'Sponsor': '赞助',
  'Notifications': '通知', 'Sign in': '登录', 'Sign up': '注册', 'Sign out': '退出登录',
  'Sign in to GitHub': '登录 GitHub', 'Sign up for GitHub': '注册 GitHub',
  'Search or jump to...': '搜索或跳转…', 'Search or jump to…': '搜索或跳转…',
  'Type / to search': '输入 / 开始搜索', 'Go to file': '转到文件', 'Find file': '查找文件',
  'Add file': '添加文件', 'Create new file': '新建文件', 'Upload files': '上传文件',
  'Clone': '克隆', 'Download ZIP': '下载 ZIP', 'Download': '下载',
  'Latest commit': '最新提交', 'History': '历史', 'Branches': '分支', 'Tags': '标签',
  'Releases': '发行版', 'Packages': '软件包', 'Contributors': '贡献者', 'Languages': '语言',
  'About': '关于', 'Readme': '自述文件', 'License': '许可证', 'Activity': '动态',
  'Report repository': '举报仓库', 'Public': '公开', 'Private': '私有',
  'Forked from': '复刻自', 'Pinned': '置顶', 'Overview': '概览', 'Repositories': '仓库',
  'Stars': '星标', 'Followers': '关注者', 'Following': '正在关注', 'Follow': '关注',
  'Unfollow': '取消关注', 'Edit profile': '编辑资料', 'Achievements': '成就',
  'Organizations': '组织', 'Your profile': '你的主页', 'Your repositories': '你的仓库',
  'Your stars': '你的星标', 'Your gists': '你的代码片段', 'Your issues': '你的议题',
  'Your pull requests': '你的拉取请求', 'Assigned to you': '指派给你',
  'Mentioned': '提及你', 'Review requested': '请求你审查', 'Upgrade': '升级',
  'Feature preview': '功能预览', 'Help': '帮助', 'Community': '社区', 'Terms': '条款',
  'Privacy': '隐私', 'Docs': '文档', 'Contact GitHub Support': '联系 GitHub 支持',
  'Manage cookies': '管理 Cookie', 'Do not share my personal information': '不要共享我的个人信息',
  'New repository': '新建仓库', 'New gist': '新建代码片段', 'Import repository': '导入仓库',
  'New organization': '新建组织', 'New project': '新建项目', 'Create': '创建',
  'Cancel': '取消', 'Save': '保存', 'Delete': '删除', 'Edit': '编辑', 'Close': '关闭',
  'Comment': '评论', 'Submit': '提交', 'Reply': '回复', 'Subscribe': '订阅',
  'Unsubscribe': '取消订阅', 'Open': '打开', 'Closed': '已关闭', 'Active': '活跃', 'Merged': '已合并',
  'Draft': '草稿', 'All': '全部', 'Author': '作者', 'Label': '标签',
  'Labels': '标签', 'Milestone': '里程碑', 'Milestones': '里程碑', 'Assignee': '指派给',
  'Assignees': '指派给', 'Sort': '排序', 'Filters': '筛选', 'Search': '搜索',
  'Loading': '加载中', 'Loading…': '加载中…', 'Loading...': '加载中…',
  'More': '更多', 'Less': '收起', 'Show more': '显示更多', 'Next': '下一页',
  'Previous': '上一页', 'Commits': '提交', 'Commit': '提交',
  'Files changed': '更改的文件', 'Conversation': '对话', 'Checks': '检查',
  'Review': '审查', 'Approve': '批准', 'Request changes': '请求更改',
  'Merge pull request': '合并拉取请求', 'Create pull request': '创建拉取请求',
  'Compare': '比较', 'Switch branches/tags': '切换分支/标签', 'Go back': '返回',
  'Back': '返回', 'Home': '首页', 'Dashboard': '仪表盘', 'Explore': '探索',
  'Marketplace': '市场', 'Trending': '趋势', 'Topics': '主题', 'Collections': '合集',
  'Events': '活动', 'Feedback': '反馈', 'Copy': '复制', 'Copied!': '已复制',
  'Copy link': '复制链接', 'Permalink': '永久链接', 'Raw': '原始文件', 'Blame': '追溯',
  'Edit this file': '编辑此文件', 'Delete this file': '删除此文件', 'Preview': '预览',
  'Write': '编写', 'Commit changes': '提交更改', 'Description (optional)': '描述（可选）',
  'Repository name': '仓库名称', 'Create repository': '创建仓库',
  'Email address': '邮箱地址', 'Password': '密码', 'Username': '用户名',
  'Forgot password?': '忘记密码？', 'Create an account': '创建账号',
  'New to GitHub?': '初次使用 GitHub？', 'Remember me': '记住我',
  'Continue': '继续', 'Verify': '验证', 'or': '或', 'required': '必填',
  'optional': '可选', 'Quote reply': '引用回复', 'Reference in new issue': '在新议题中引用',
  'Delete comment': '删除评论', 'Report content': '举报内容', 'Block user': '屏蔽用户',
  'Unblock': '取消屏蔽', 'Message': '发消息', 'Set status': '设置状态',
  'Saved replies': '已存回复', 'Done': '完成', 'Try again': '重试', 'Error': '错误',
  'Something went wrong': '出错了', 'Page not found': '页面不存在',
  'Take me home': '回到首页', 'Uh oh!': '哎呀！',
  'This page does not exist': '这个页面不存在', 'Contact support': '联系支持',
  'Add a comment': '添加评论', 'Leave a comment': '留下评论',
  'Add your comment here...': '在此添加你的评论…', 'Attach files': '附加文件',
  'New issue': '新建议题', 'Create issue': '创建议题', 'Submit new issue': '提交新议题',
  'Title': '标题', 'Search all of GitHub': '搜索整个 GitHub',
  'Search repositories': '搜索仓库', 'Users': '用户', 'Advanced search': '高级搜索',
  'Best match': '最佳匹配', 'Most stars': '最多星标', 'Fewest stars': '最少星标',
  'Recently updated': '最近更新', 'results': '条结果', 'Filter': '筛选',
  'Language': '语言', 'Sort by': '排序方式', 'Clear': '清除', 'Apply': '应用',
  'Reset': '重置', 'Product': '产品', 'Solutions': '解决方案', 'Open Source': '开源',
  'Pricing': '价格', 'Enterprise': '企业版', 'Team': '团队', 'Resources': '资源',
  'Support': '支持', 'Menu': '菜单', 'Navigation Menu': '导航菜单',
  'Skip to content': '跳到内容', 'Footer': '页脚', 'Terms of Service': '服务条款',
  'Statement of Rights': '权利声明', 'Contact': '联系', 'Manage cookies': '管理 Cookie',
  'You signed in with another tab or window. Reload to refresh your session.': '你在另一个标签页或窗口登录了，刷新以更新会话。',
  'Submit feedback': '提交反馈', 'Send feedback': '发送反馈', 'Give feedback': '提供反馈',
  'This repository': '此仓库', 'All repositories': '所有仓库', 'Saved': '已保存',
  'Save changes': '保存更改', 'Changes saved': '已保存', 'Discard': '放弃',
  'Discard changes': '放弃更改', 'Switch account': '切换账号',
  'Your account': '你的账号', 'Account settings': '账号设置', 'Appearance': '外观',
  'Accessibility': '无障碍', 'Billing and plans': '账单与套餐',
  'Emails': '邮箱', 'Password and authentication': '密码与身份验证',
  'Sessions': '会话', 'Applications': '应用', 'Developer settings': '开发者设置',
  'Personal access tokens': '个人访问令牌', 'SSH and GPG keys': 'SSH 与 GPG 密钥',
  'Repositories you contribute to': '你参与贡献的仓库', 'Starred repositories': '已星标仓库',
  'Popular repositories': '热门仓库', 'Contribution activity': '贡献动态',
  'contributions in the last year': '过去一年的贡献',
  'Contributing': '参与贡献', 'Custom properties': '自定义属性',
  'Security and quality': '安全与质量', 'Deployments': '部署', 'Environments': '环境',
  'Pages': '页面', 'Graph': '图谱', 'Network': '网络', 'Dependabot': '依赖机器人',
  'Projects': '项目', 'Models': '模型', 'Copilot': 'Copilot', 'All features': '全部功能',
  'Notifications settings': '通知设置', 'Participating': '我参与的',
  'Mentions': '提及', 'Customize': '自定义', 'Filter notifications': '筛选通知',
  'Mark as read': '标记为已读', 'Mark all as read': '全部标为已读',
  'Done': '完成', 'Unread': '未读', 'Saved': '已保存', 'Subscribed': '已订阅',
  'Issues assigned to you': '指派给你的议题', 'Your teams': '你的团队',
  'No results matched': '没有匹配的结果', 'Search syntax tips': '搜索语法提示',
  'Sign in to search code': '登录后可搜索代码', 'Code search': '代码搜索',
  'Repository': '仓库', 'Repositories': '仓库', 'Language:': '语言：',
  'Sort:': '排序：', 'Filters': '筛选', 'Clear filter': '清除筛选',
  'Open in github.dev': '在 github.dev 中打开', 'Edit in place': '原地编辑',
  'Copy raw content': '复制原始内容', 'Download raw file': '下载原始文件',
  'View raw': '查看原始文件', 'View file': '查看文件', 'Expand all': '全部展开',
  'Collapse all': '全部折叠', 'Outline': '大纲', 'Symbols': '符号',
  'Jump to': '跳转到', 'Go to definition': '转到定义', 'Find references': '查找引用',
  'Create a fork': '创建复刻', 'This branch is up to date': '此分支已是最新',
  'commits ahead': '个提交领先', 'commits behind': '个提交落后',
  'Add a README': '添加自述文件', 'Set up a workflow': '设置工作流'
};

/**
 * 把 GitHub 页面翻成中文：官方没有中文界面，这里在 HTML 里注入一层词条替换，
 * 只替换完全匹配的文本节点和 placeholder/aria-label/title/alt，正文和代码不动。
 */
function ghI18nScript() {
  return '<script>(function(){var M=' + JSON.stringify(GH_I18N_MAP) + ';' +
    'var W={};for(var k in M){W[k.toLowerCase()]=M[k];}' +
    'var SKIP={SCRIPT:1,STYLE:1,CODE:1,PRE:1,TEXTAREA:1,NOSCRIPT:1,SVG:1,IFRAME:1};' +
    'var A=["placeholder","aria-label","title","alt"];' +
    'function tr(s){if(!s)return null;var t=s.trim();if(!t||t.length>80)return null;if(t.indexOf(":")>=0)return null;var v=W[t.toLowerCase()];return v===undefined?null:v;}' +
    'function fixA(el){for(var i=0;i<A.length;i++){var a=A[i],v=el.getAttribute&&el.getAttribute(a);if(!v)continue;var r=tr(v);if(r!==null)el.setAttribute(a,r);}}' +
    'function inQuery(el){try{var e=el;for(var i=0;i<6&&e;i++){if(e.id&&/filter|search|query/i.test(e.id))return true;if(e.className&&/filter-input|search-input|token|code-search/i.test(String(e.className)))return true;e=e.parentElement;}}catch(x){}return false;}' +
    'function walk(root){if(!root)return;' +
    'if(root.nodeType===3){var p=root.parentNode;if(!p||SKIP[p.nodeName]||inQuery(p))return;var r=tr(root.nodeValue);if(r!==null)root.nodeValue=root.nodeValue.replace(root.nodeValue.trim(),r);return;}' +
    'if(root.nodeType!==1||SKIP[root.nodeName])return;' +
    'fixA(root);' +
    'var tw=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,null),n,hit=[];' +
    'while((n=tw.nextNode())){var pp=n.parentNode;if(!pp||SKIP[pp.nodeName])continue;if(tr(n.nodeValue)!==null)hit.push(n);}' +
    'for(var j=0;j<hit.length;j++){var t=hit[j],rr=tr(t.nodeValue);if(rr!==null)t.nodeValue=t.nodeValue.replace(t.nodeValue.trim(),rr);}' +
    'var els=root.querySelectorAll("[placeholder],[aria-label],[title],[alt]");' +
    'for(var q=0;q<els.length;q++)fixA(els[q]);}' +
    'function start(){document.documentElement.lang="zh-CN";var pend=[];' +
    'function flush(){var b=pend;pend=[];for(var i=0;i<b.length;i++){try{walk(b[i]);}catch(e){}}}' +
    'if(document.body)walk(document.body);' +
    'var timer=null;try{var mo=new MutationObserver(function(rs){for(var i=0;i<rs.length;i++){var r=rs[i];if(r.type==="characterData"){pend.push(r.target);}else{var ns=r.addedNodes;for(var j=0;j<ns.length;j++)pend.push(ns[j]);}}if(timer)return;timer=setTimeout(function(){timer=null;flush();},180);});mo.observe(document.body||document.documentElement,{childList:true,subtree:true,characterData:true});}catch(e){}' +
    'setTimeout(function(){try{walk(document.body);}catch(e){}},1200);setTimeout(function(){try{walk(document.body);}catch(e){}},4000);' +
    'document.addEventListener("turbo:load",function(){setTimeout(function(){try{walk(document.body);}catch(e){}},120);});' +
    'document.addEventListener("turbo:render",function(){setTimeout(function(){try{walk(document.body);}catch(e){}},120);});}' +
    'if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",start);else start();' +
    '})();</script>';
}


// 允许代理的 GitHub 域名（含官方、静态资源、下载、gist、镜像）
const GH_HOSTS = new Set([
  'github.com', 'www.github.com', 'api.github.com', 'raw.githubusercontent.com',
  'gist.githubusercontent.com', 'gist.github.com', 'codeload.github.com',
  'objects.githubusercontent.com', 'avatars.githubusercontent.com',
  'user-images.githubusercontent.com', 'private-user-images.githubusercontent.com',
  'camo.githubusercontent.com', 'github.githubassets.com', 'media.githubusercontent.com',
  'collector.github.com', 'github-cloud.s3.amazonaws.com', 'github.io',
  'github.blog', 'githubstatus.com', 'uploads.github.com', 'npm.pkg.github.com',
  'maven.pkg.github.com', 'docker.pkg.github.com', 'pages.github.com',
  'kkgithub.com', 'bgithub.xyz'
]);
const GH_CANON = 'github.com';

// 不转发的请求头（逐跳 / Cloudflare 专有 / 需要重写的）
const GH_SKIP_HEADERS = new Set([
  'host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'te', 'trailer',
  'content-length', 'accept-encoding', 'origin', 'referer', 'cf-connecting-ip',
  'cf-connecting-ipv6', 'cf-ipcountry', 'cf-ray', 'cf-visitor', 'cf-worker',
  'cf-ew-via', 'cdn-loop', 'x-forwarded-proto', 'x-forwarded-for', 'x-real-ip',
  'x-forwarded-host', 'true-client-ip'
]);

function ghAllowed(host) {
  const h = String(host || '').toLowerCase();
  if (!h) return false;
  if (GH_HOSTS.has(h)) return true;
  return /(^|\.)(github\.com|githubusercontent\.com|githubassets\.com|github\.io|github\.blog|githubstatus\.com|kkgithub\.com|bgithub\.xyz)$/.test(h);
}

// 把 GitHub 页面里的根相对地址改成带前缀的地址（/login -> /gh/github.com/login）
function ghFixPath(value) {
  try {
    if (!value) return value;
    const s = String(value);
    if (s.charAt(0) !== '/' || s.charAt(1) === '/') return s;
    if (s.indexOf('/gh/') === 0) return s;
    return '/gh/' + GH_CANON + s;
  } catch (e) {
    return value;
  }
}

// 运行时兜底：JS 动态拼出来的地址、fetch/XHR/form 也全部拉回加速站
const GH_SHIM = "<script>(function(){var P='/gh/" + GH_CANON + "';" +
  "function fx(u){try{var s=''+u;if(!s)return u;if(s.indexOf('/gh/')===0)return s;" +
  "if(s.charAt(0)==='/'&&s.charAt(1)!=='/')return P+s;" +
  "var m=/^https?:\\/\\/([a-z0-9.-]+)([\\/?#]|$)/i.exec(s);" +
  "if(m){var h=m[1].toLowerCase();" +
  "if(/(^|\.)pages\.dev$/.test(h)){var rest=s.slice(s.indexOf(m[1])+m[1].length);return rest.indexOf('/gh/')===0?rest:'/gh/" + GH_CANON + "'+(rest||'/');}" +
  "if(/(^|\\.)(github\\.com|githubusercontent\\.com|githubassets\\.com|github\\.io|github\\.blog|kkgithub\\.com|bgithub\\.xyz)$/.test(h))" +
  "return '/gh/'+h+s.slice(s.indexOf(m[1])+m[1].length);}}" +
  "return u;}catch(e){return u;}}" +
  "try{var of=window.fetch;if(of){window.fetch=function(i,o){try{if(typeof i==='string')i=fx(i);" +
  "else if(i&&i.url){i=new Request(fx(i.url),i);}}catch(e){}return of.call(this,i,o);};}}catch(e){}" +
  "try{var xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){try{arguments[1]=fx(u);}catch(e){}return xo.apply(this,arguments);};}catch(e){}" +
  "try{if(navigator.sendBeacon){var sb=navigator.sendBeacon.bind(navigator);navigator.sendBeacon=function(u,d){return sb(fx(u),d);};}}catch(e){}" +
  "try{var sa=Element.prototype.setAttribute;Element.prototype.setAttribute=function(n,v){try{if(typeof v==='string'&&(n==='href'||n==='src'||n==='action'||n==='formaction'||n==='poster'))v=fx(v);}catch(e){}return sa.call(this,n,v);};}catch(e){}" +
  "document.addEventListener('click',function(e){try{var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;if(!a)return;" +
  "if(a.target==='_blank')return;var h=a.getAttribute('href');if(h&&h.charAt(0)==='/'&&h.indexOf('/gh/')!==0&&h.charAt(1)!=='/'){e.preventDefault();location.href=fx(h);}}catch(x){}},true);" +
  "try{var mo=new MutationObserver(function(rs){for(var i=0;i<rs.length;i++){var ns=rs[i].addedNodes;" +
  "for(var j=0;j<ns.length;j++){var n=ns[j];if(!n||n.nodeType!==1)continue;" +
  "var as=n.querySelectorAll?n.querySelectorAll('a[href^=\"/\"]'):[];" +
  "for(var k=0;k<as.length;k++){var h=as[k].getAttribute('href');if(h)as[k].setAttribute('href',fx(h));}," +
  "n.tagName==='A'&&n.getAttribute('href')&&n.setAttribute('href',fx(n.getAttribute('href')));}}});" +
  "mo.observe(document.documentElement,{childList:true,subtree:true});}catch(e){}" +
  "})();</script>";

function rewriteGithubHtml(html) {
  let out = String(html == null ? '' : html);
  const hosts = [
    'github.com', 'www.github.com', 'api.github.com', 'raw.githubusercontent.com',
    'gist.githubusercontent.com', 'gist.github.com', 'codeload.github.com',
    'objects.githubusercontent.com', 'avatars.githubusercontent.com',
    'user-images.githubusercontent.com', 'private-user-images.githubusercontent.com',
    'camo.githubusercontent.com', 'github.githubassets.com', 'media.githubusercontent.com',
    'collector.github.com', 'uploads.github.com', 'github.io', 'github.blog',
    'githubstatus.com', 'kkgithub.com', 'bgithub.xyz'
  ];
  // 先处理根相对链接（此时还没插前缀，不会重复套）
  out = out.replace(/(\s(?:href|src|action|poster|formaction)=)(["'])\/(?!\/)/gi, '$1$2/gh/' + GH_CANON + '/');
  out = out.replace(/<base[^>]*>/gi, '');
  out = out.replace(/<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/gi, '');
  // 再把绝对地址换成代理地址
  for (const h of hosts) {
    out = out.split('https://' + h).join('/gh/' + h);
    out = out.split('http://' + h).join('/gh/' + h);
  }
  // 兜底脚本 + 中文词条替换
  const inject = GH_SHIM + ghI18nScript();
  if (/<head[^>]*>/i.test(out)) out = out.replace(/<head[^>]*>/i, function (m) { return m + inject; });
  else out = inject + out;
  return out;
}

// Set-Cookie 改写：去掉 Domain、Path 固定为 /、补 Secure / SameSite
function ghFixCookie(raw) {
  const parts = String(raw || '').split(';');
  if (!parts.length || !parts[0].trim()) return '';
  const out = [parts[0].trim()];
  let hasPath = false, hasSame = false, hasSecure = false;
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i].trim();
    if (!p) continue;
    if (/^domain=/i.test(p)) continue;
    if (/^path=/i.test(p)) { out.push('Path=/'); hasPath = true; continue; }
    if (/^samesite=/i.test(p)) { out.push('SameSite=Lax'); hasSame = true; continue; }
    if (/^secure$/i.test(p)) { hasSecure = true; out.push('Secure'); continue; }
    out.push(p);
  }
  if (!hasPath) out.push('Path=/');
  if (!hasSecure) out.push('Secure');
  if (!hasSame) out.push('SameSite=Lax');
  return out.join('; ');
}

// 302 跳转地址改写
function ghFixLocation(loc, host) {
  try {
    if (!loc) return loc;
    let s = String(loc);
    if (s.indexOf('//') === 0) s = 'https:' + s;
    const u = new URL(s, 'https://' + host + '/');
    if (ghAllowed(u.hostname)) return '/gh/' + u.hostname.toLowerCase() + u.pathname + u.search + u.hash;
    return loc;
  } catch (e) {
    return loc;
  }
}

async function githubProxy(request, url) {
  const rest = url.pathname.slice(4); // 去掉 /gh/
  let host, path;
  const cut = rest.indexOf('/');
  if (cut < 0) { host = rest ? rest.toLowerCase() : GH_CANON; path = '/'; }
  else if (cut === 0) { host = GH_CANON; path = rest; }
  else { host = rest.slice(0, cut).toLowerCase(); path = rest.slice(cut) || '/'; }
  if (!ghAllowed(host)) {
    return new Response('该域名不在加速范围内', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
  // 遥测打点不代理，直接空返回，省一个往返
  if (host === 'collector.github.com' || path === '/_private/browser/stats') {
    return new Response('', { status: 204, headers: { 'cache-control': 'no-store' } });
  }

  const isAsset = /\.(css|js|mjs|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|eot|map)$/i.test(path || '');
  const cache = caches.default;
  // 缓存版本号：改了 HTML 改写/中文词条逻辑就 +1，让旧缓存失效
  const GH_CACHE_VER = '8';
  const keyUrl = new URL(url.toString());
  keyUrl.searchParams.set('__ghc', host + GH_CACHE_VER);
  const cacheKey = new Request(keyUrl.toString(), { method: 'GET' });
  // 未登录的公开页面和静态资源都吃缓存：资源 7 天，页面 60 秒
  const cacheable = request.method === 'GET' && !request.headers.get('cookie');
  if (cacheable) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const h2 = new Headers(hit.headers);
        h2.set('x-gh-cache', 'HIT');
        return new Response(hit.body, { status: hit.status, headers: h2 });
      }
    } catch (e) {}
  }

  const target = 'https://' + host + (path || '/') + (url.search || '');

  const headers = new Headers();
  for (const [k, v] of request.headers) {
    const key = String(k).toLowerCase();
    if (GH_SKIP_HEADERS.has(key)) continue;
    if (key === 'cookie') { headers.set('cookie', v); continue; }
    headers.set(key, v);
  }
  if (!headers.has('user-agent')) {
    headers.set('user-agent', 'Mozilla/5.0 (Linux; Android 13; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36');
  }
  if (!headers.has('accept')) headers.set('accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8');
  if (!headers.has('accept-language')) headers.set('accept-language', 'zh-CN,zh;q=0.9,en;q=0.8');
  if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'gzip');
  headers.set('origin', 'https://' + host);
  headers.set('referer', 'https://' + host + (path || '/'));

  const method = request.method.toUpperCase();
  const init = { method, headers, redirect: 'manual' };
  if (method !== 'GET' && method !== 'HEAD' && request.body) init.body = request.body;

  const res = await fetch(target, init);
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const out = new Headers();
  out.set('content-type', res.headers.get('content-type') || 'application/octet-stream');
  out.set('cache-control', isAsset ? 'public, max-age=604800' : 'public, max-age=0, s-maxage=30');
  out.set('x-content-type-options', 'nosniff');
  out.set('access-control-allow-origin', '*');
  if (res.headers.get('content-disposition')) out.set('content-disposition', res.headers.get('content-disposition'));
  if (res.headers.get('content-language')) out.set('content-language', res.headers.get('content-language'));

  // 多条 Set-Cookie
  let cookies = [];
  try {
    if (typeof res.headers.getSetCookie === 'function') cookies = res.headers.getSetCookie();
    else {
      const single = res.headers.get('set-cookie');
      if (single) cookies = [single];
    }
  } catch (e) { cookies = []; }
  for (const c of cookies) {
    const fixed = ghFixCookie(c);
    if (fixed) out.append('set-cookie', fixed);
  }

  const authPath = /^\/(login|session|signup|join|password_reset|sessions)/i.test(path || '');
  if (cacheable && res.status === 200 && !authPath && ct.indexOf('text/html') >= 0) {
    out.delete('set-cookie'); // 匿名浏览页不需要这些跟踪 Cookie，去掉才能走边缘缓存
  }
  let canStore = cacheable && res.status === 200 && !out.has('set-cookie');
  out.set('x-gh-cache', cacheable ? (canStore ? 'MISS' : 'BYPASS') : 'NOCOOKIE');

  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location');
    if (loc) out.set('location', ghFixLocation(loc, host));
    return new Response(null, { status: res.status, headers: out });
  }

  if (ct.indexOf('text/html') >= 0) {
    const html = rewriteGithubHtml(await res.text());
    const page = new Response(html, { status: res.status, headers: out });
    if (canStore) {
      try { await cache.put(cacheKey, page.clone()); } catch (e) {}
    }
    return page;
  }
  if (canStore && res.body) {
    try {
      const [give, keep] = res.body.tee();
      await cache.put(cacheKey, new Response(keep, { status: res.status, headers: out }));
      return new Response(give, { status: res.status, headers: out });
    } catch (e) {}
  }
  return new Response(res.body, { status: res.status, headers: out });
}

/* ------------------------------ Worker 入口 ------------------------------ */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-headers': 'content-type, authorization, x-app-version, x-app-platform',
          'access-control-allow-methods': 'GET, POST, OPTIONS'
        }
      });
    }

    // ---- GitHub 加速站：挂在同一个已可访问的域名下，App 里点开就能用 ----
    if (url.pathname.startsWith('/gh/')) {
      try {
        return await githubProxy(request, url);
      } catch (error) {
        return new Response('加速站暂时不可用：' + ((error && error.message) || '未知错误'), { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8' } });
      }
    }

    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url, ctx);
      } catch (error) {
        return fail((error && error.message) || '服务器内部错误', 500);
      }
    }

    // 静态页面：优先用本项目的静态资源（Pages），其次从界面站点转发
    let file = url.pathname === '/' || url.pathname === '' ? 'index.html' : url.pathname.slice(1);
    if (file.includes('..')) return new Response('Not found', { status: 404 });
    // iOS 版入口：/ios 与 /ios/ 都要落到 ios/index.html，不能被下面的“无扩展名回退”吞成首页
    if (file === 'ios' || file === 'ios/') file = 'ios/index.html';
    const ghReferer = String(request.headers.get('referer') || '');
    if (ghReferer.indexOf('/gh/') >= 0) {
      // 加速站页面里漏网的子资源，一律 404，避免把我们的首页 HTML 当资源塞进 GitHub 页面
      return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    if (/^(assets|images|icons|fonts|static|_next|dist)\//i.test(file)) {
      const assetUrl = 'https://assets.local/' + file;
      if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
        try {
          const hit = await env.ASSETS.fetch(new Request(assetUrl));
          const hitType = String(hit.headers.get('content-type') || '');
          // Pages 的 ASSETS 对不存在的文件会回退成首页 HTML，资源路径不能接受 HTML
          if (hit.ok && hitType.indexOf('text/html') !== 0) {
            return new Response(hit.body, { headers: { ...SECURITY_HEADERS, 'content-type': hitType || contentType(file), 'cache-control': 'no-store' } });
          }
        } catch (error) {}
      }
      return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    if (file === 'socket.io.min.js') {
      return new Response('/* cloud mode uses polling, this file is unused */', {
        headers: { 'content-type': 'application/javascript; charset=utf-8' }
      });
    }
    // 文件类路径（有扩展名或静态目录）找不到就 404，绝不回退成 index.html——
    // 否则 GitHub 加速站的子资源一旦 404，就会拿到我们的首页 HTML 被当资源塞进页面
    const fileLike = /\.[a-z0-9]{2,12}$/i.test(file) || /^(assets|images|icons|fonts|static|app|_next|dist|ios)\//i.test(file);
    if (!fileLike) file = 'index.html';

    // 1) Pages 项目里的静态文件
    if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      try {
        const local = await env.ASSETS.fetch(new Request('https://assets.local/' + file));
        if (local.ok) {
          return new Response(local.body, {
            headers: { ...SECURITY_HEADERS, 'content-type': local.headers.get('content-type') || contentType(file), 'cache-control': 'no-store' }
          });
        }
      } catch (error) {}
    }

    // 2) 另一个静态站点上的界面文件
    const uiOrigin = (env && env.UI_ORIGIN) || CONFIG.UI_ORIGIN || UI_ORIGIN_DEFAULT;
    if (uiOrigin) {
      try {
        const base = uiOrigin.replace(/\/+$/, '');
        let assetResponse = await fetch(base + '/' + file, { cf: { cacheEverything: true, cacheTtl: 600 } });
        if (!assetResponse.ok && file === 'index.html') {
          assetResponse = await fetch(base + '/', { cf: { cacheEverything: true, cacheTtl: 600 } });
        }
        if (assetResponse.ok) {
          return new Response(assetResponse.body, {
            headers: {
              ...SECURITY_HEADERS,
              'content-type': assetResponse.headers.get('content-type') || contentType(file),
              'cache-control': 'no-store',
              'access-control-allow-origin': '*'
            }
          });
        }
      } catch (error) {}
      if (file === 'index.html') {
        return new Response(UI_MISSING, { headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      return new Response('Not found', { status: 404 });
    }
    return new Response(UI_MISSING, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
};

/* ------------------------------- API 路由 ------------------------------- */

function tokenOf(request) {
  const header = request.headers.get('authorization') || '';
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return '';
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(String(text)));
  return bytesToHex(new Uint8Array(digest));
}

async function userFromRequest(request, env) {
  const token = tokenOf(request);
  if (!token) return null;
  const hashed = await sha256Hex(token);
  let row = await env.DB.prepare(
    'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?'
  ).bind(hashed).first();
  if (!row) {
    // 兼容旧版：老会话存的是明文令牌，命中后就地换成哈希，用户不用重新登录
    row = await env.DB.prepare(
      'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?'
    ).bind(token).first();
    if (row) {
      try { await env.DB.prepare('UPDATE sessions SET token = ? WHERE token = ?').bind(hashed, token).run(); } catch (error) {}
    }
  }
  if (row) await touchPresence(env, row.id);
  return row || null;
}

/** 任何一次带登录态的请求都算“在线心跳”，最多 8 秒写一次库，省额度。 */
async function touchPresence(env, userId) {
  const now = Date.now();
  await env.DB.prepare(
    'INSERT INTO presence (user_id, last_seen) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET last_seen = excluded.last_seen WHERE presence.last_seen < ?'
  ).bind(userId, new Date(now).toISOString(), new Date(now - 8000).toISOString()).run();
}

/** 客户端每次带 X-App-Version / X-App-Platform 请求，版本变了才写一次库。 */
async function noteClientVersion(request, env, user) {
  try {
    const version = String(request.headers.get('x-app-version') || '').trim().slice(0, 20);
    if (!version) return;
    const platform = String(request.headers.get('x-app-platform') || '').trim().slice(0, 12) || 'web';
    if (user.app_version === version && user.app_platform === platform) return;
    await env.DB.prepare('UPDATE users SET app_version = ?, app_platform = ?, app_version_at = ? WHERE id = ?')
      .bind(version, platform, new Date().toISOString(), user.id).run();
    user.app_version = version;
    user.app_platform = platform;
  } catch (error) {}
}

async function handleApi(request, env, url, ctx) {
  await ensureSchema(env);
  const path = url.pathname;

  if (request.method === 'GET' && path === '/api/health') return health(env);
  if (request.method === 'GET' && path === '/api/bot/diag') {
    if (!CONFIG.BOT_KICK_SECRET || url.searchParams.get('k') !== CONFIG.BOT_KICK_SECRET) return fail('forbidden', 403);
    const target = CONFIG.BOT_KICK_URL.replace(/\/kick$/, url.searchParams.get('a') === 'init' ? '/init' : '/status') + '?k=' + encodeURIComponent(CONFIG.BOT_KICK_SECRET);
    try {
      const r = await fetch(target);
      return json({ ok: r.ok, status: r.status, body: (await r.text()).slice(0, 1200) });
    } catch (error) {
      return json({ ok: false, error: String((error && error.message) || error) });
    }
  }
  if (request.method === 'GET' && path === '/api/server-info') return json({ mode: 'cloud', version: CONFIG.VERSION });
  if (request.method === 'GET' && path === '/api/app/update') {
    const push = await latestPush(env);
    return json({
      version: CONFIG.APP_VERSION,
      versionCode: CONFIG.APP_VERSION_CODE,
      date: CONFIG.APP_DATE,
      notes: CONFIG.APP_NOTES || [],
      push
    });
  }
  if (request.method === 'GET' && path === '/api/adm/update') {
    const push = await latestAdmPush(env);
    return json({
      version: CONFIG.ADM_VERSION,
      versionCode: CONFIG.ADM_VERSION_CODE,
      date: CONFIG.ADM_DATE,
      notes: CONFIG.ADM_NOTES || [],
      push
    });
  }
  if (request.method === 'GET' && path === '/api/server/update') {
    const push = await latestServerPush(env);
    return json({
      version: CONFIG.SERVER_VERSION,
      versionCode: CONFIG.SERVER_VERSION_CODE,
      date: CONFIG.SERVER_DATE,
      notes: ['服务端已更新'],
      push
    });
  }
  if (request.method === 'POST' && path === '/api/auth/register') return register(request, env);
  if (request.method === 'POST' && path === '/api/auth/login') return login(request, env);
  if (request.method === 'POST' && path === '/api/auth/forgot') return forgotPassword(request, env);
  if (request.method === 'POST' && path === '/api/auth/reset') return resetPassword(request, env);
  if (request.method === 'GET' && path === '/api/auth/mail-status') return mailStatus(env);

  const user = await userFromRequest(request, env);
  if (!user) return fail('请先登录', 401);
  if (Number(user.banned) === 1) return fail('账号已被管理员停用，请联系管理员', 403);
  await noteClientVersion(request, env, user);

  if (path.startsWith('/api/admin/')) return adminRoute(request, env, user, path, url);
  if (request.method === 'GET' && path === '/api/announcements') return listAnnouncements(env);
  if (request.method === 'GET' && path === '/api/search') return searchMessages(env, user, url);
  if (request.method === 'GET' && path === '/api/moods') return listMoods(env, user);
  if (request.method === 'POST' && path === '/api/me/mood') return saveMood(request, env, user);
  if (request.method === 'GET' && path === '/api/me/stats') return myStats(env, user);
  if (request.method === 'GET' && path.startsWith('/api/users/') && path.endsWith('/profile')) return userProfile(env, user, Number(path.split('/')[3]));
  if (path.startsWith('/api/guestbook/')) return guestbookRoute(request, env, user, path);
  if (path.startsWith('/api/pets/')) return petRoute(request, env, user, path);
  if (path === '/api/live-location') return liveLocationRoute(request, env, user);
  if (path.startsWith('/api/games/')) return gameRoute(request, env, user, path);

  if (request.method === 'GET' && path === '/api/me') return json({ user: publicUser(user), email: await myEmail(env, user) });
  if (request.method === 'GET' && path === '/api/email/binding') return json({ binding: await myEmail(env, user) });
  if (request.method === 'POST' && path === '/api/email/bind') return bindEmail(request, env, user);
  if (request.method === 'POST' && path === '/api/email/verify') return verifyEmailCode(request, env, user);
  if (request.method === 'POST' && path === '/api/email/resend') return resendEmailCode(request, env, user);
  if (request.method === 'DELETE' && path === '/api/email/binding') return unbindEmail(request, env, user);
  if (request.method === 'GET' && path === '/api/e2ee/keys') return listE2eeKeys(env, user);
  if (request.method === 'POST' && path === '/api/e2ee/prekeys') return publishPrekeys(request, env, user);
  if (request.method === 'GET' && path.startsWith('/api/e2ee/bundle/')) return readPrekeyBundle(env, user, Number(path.split('/').pop()));
  if (request.method === 'POST' && path === '/api/e2ee/key') return publishE2eeKey(request, env, user);
  if (request.method === 'GET' && path === '/api/e2ee/backup') return readE2eeBackup(env, user);
  if (request.method === 'POST' && path === '/api/e2ee/backup') return saveE2eeBackup(request, env, user);
  if (request.method === 'DELETE' && path === '/api/e2ee/backup') return clearE2eeBackup(env, user);
  if (request.method === 'POST' && path === '/api/me/avatar') return updateAvatar(request, env, user);
  if (request.method === 'POST' && path === '/api/me/profile') return updateProfile(request, env, user);
  if (request.method === 'POST' && path === '/api/auth/logout') {
    const rawToken = tokenOf(request);
    await env.DB.prepare('DELETE FROM sessions WHERE token IN (?, ?)')
      .bind(await sha256Hex(rawToken), rawToken).run();
    return json({ ok: true });
  }
  if (request.method === 'GET' && path === '/api/sync') return sync(request, env, user, url);
  if (request.method === 'GET' && path === '/api/stream') return streamSync(request, env, user, url);
  if (request.method === 'GET' && path === '/api/users/search') return searchUsers(request, env, user, url);
  if (path === '/api/contacts') {
    if (request.method === 'GET') return contacts(env, user);
    if (request.method === 'POST') return addContact(request, env, user);
  }
  if (request.method === 'DELETE' && path.startsWith('/api/contacts/')) return deleteContact(request, env, user, Number(path.split('/')[3]));
  if (request.method === 'POST' && path === '/api/contacts/remark') return setRemark(request, env, user);
  if (request.method === 'POST' && path === '/api/shot/request') return shotRequest(request, env, user);
  if (request.method === 'POST' && path === '/api/shot/respond') return shotRespond(request, env, user);
  if (request.method === 'GET' && path === '/api/friend-requests') return listFriendRequests(env, user);
  if (request.method === 'POST' && path.startsWith('/api/friend-requests/') && path.endsWith('/respond')) return respondFriendRequest(request, env, user, Number(path.split('/')[3]));
  if (request.method === 'GET' && path === '/api/relationships') return listRelationships(env, user);
  if (request.method === 'POST' && path === '/api/relationships/invite') return inviteRelationship(request, env, user);
  if (request.method === 'POST' && path.startsWith('/api/relationships/') && path.endsWith('/respond')) return respondRelationship(request, env, user, Number(path.split('/')[3]));
  if (request.method === 'POST' && path.startsWith('/api/relationships/') && path.endsWith('/dissolve')) return dissolveRelationship(request, env, user, Number(path.split('/')[3]));
  if (path === '/api/moments') {
    if (request.method === 'GET') return listMoments(env, user);
    if (request.method === 'POST') return createMoment(request, env, user);
  }
  if (path.startsWith('/api/moments/')) return momentRoute(request, env, user, path);
  if (request.method === 'GET' && path === '/api/conversations') return conversations(env, user);
  if (path === '/api/groups') {
    if (request.method === 'GET') return listGroups(env, user);
    if (request.method === 'POST') return createGroup(request, env, user);
  }
  if (path.startsWith('/api/groups/')) return groupRoute(request, env, user, path);
  if (request.method === 'POST' && path === '/api/call/signal') return sendSignal(request, env, user);
  if (request.method === 'GET' && path === '/api/call/signals') return pullSignals(env, user, url);
  if (request.method === 'POST' && path === '/api/messages') return sendMessage(request, env, user, ctx);
  if (request.method === 'POST' && path === '/api/typing') return typing(request, env, user);
  if (path.startsWith('/api/messages/')) return messageRoute(request, env, user, path);

  return fail('接口不存在', 404);
}

function cfg(env) {
  // MAX_USERS 为 0 或留空表示不限制注册人数（注意：0 是有效值，不能再用 || 兜底成默认值）
  const maxRaw = (env && env.MAX_USERS !== undefined && env.MAX_USERS !== '') ? env.MAX_USERS : CONFIG.MAX_USERS;
  const maxUsers = Math.max(0, Number(maxRaw) || 0);
  return {
    inviteCode: (env && env.INVITE_CODE !== undefined ? env.INVITE_CODE : CONFIG.INVITE_CODE) || '',
    maxUsers,
    autoFriend: String((env && env.AUTO_FRIEND !== undefined ? env.AUTO_FRIEND : CONFIG.AUTO_FRIEND)) !== 'false',
    iterations: Number((env && env.PBKDF2_ITERATIONS) || CONFIG.PBKDF2_ITERATIONS)
  };
}

async function health(env) {
  const total = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
  const base = cfg(env);
  const inviteCode = await getSetting(env, 'invite_code', base.inviteCode);
  const openReg = (await getSetting(env, 'open_registration', '1')) !== '0';
  const maxUsers = base.maxUsers;
  const count = (total && total.n) || 0;
  return json({
    ok: true,
    name: 'XChat',
    version: CONFIG.VERSION, serverVersion: CONFIG.SERVER_VERSION,
    mode: 'cloud',
    transport: 'poll',
    registration: {
      inviteRequired: Boolean(inviteCode),
      open: openReg && (maxUsers <= 0 || count < maxUsers),
      seatsLeft: maxUsers > 0 ? Math.max(maxUsers - count, 0) : null,
      maxUsers
    },
    lanUrl: null
  });
}

/* -------------------------------- 账号 -------------------------------- */

async function register(request, env) {
  const body = await request.json().catch(() => ({}));
  const username = String(body.username || '').trim();
  const nickname = String(body.nickname || '').trim();
  const password = String(body.password || '');
  const invite = String(body.inviteCode || '').trim();
  const { maxUsers, autoFriend, iterations } = cfg(env);
  const inviteCode = await getSetting(env, 'invite_code', cfg(env).inviteCode);
  const openReg = await getSetting(env, 'open_registration', '1');
  if (openReg === '0') return fail('管理员暂时关闭了新用户注册', 403);

  if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) return fail('用户名需为 3–20 位字母、数字或下划线');
  if (!nickname || nickname.length < 2 || nickname.length > 20) return fail('昵称需要 2–20 个字符');
  if (password.length < 6 || password.length > 128) return fail('密码至少 6 位');

  const total = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
  if (maxUsers > 0 && (total.n || 0) >= maxUsers) {
    return fail('这个服务器的账号名额已满（上限 ' + maxUsers + ' 个）', 403);
  }
  if (inviteCode && invite !== inviteCode) return fail('邀请码不正确，请向管理员索取', 403);

  const exists = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
  if (exists) return fail('这个用户名已经被使用了', 409);

  const salt = randomHex(16);
  const hash = await hashPassword(password, salt, iterations);
  const createdAt = new Date().toISOString();
  const inserted = await env.DB.prepare(
    'INSERT INTO users (username, nickname, salt, hash, iter, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(username, nickname, salt, hash, iterations, createdAt).run();

  const userId = inserted.meta.last_row_id;
  const created = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first();
  await ensureBotFriend(env, userId);

  if (autoFriend) {
    const others = await env.DB.prepare('SELECT id FROM users WHERE id != ?').bind(userId).all();
    for (const other of others.results || []) {
      await env.DB.batch([
        env.DB.prepare('INSERT OR IGNORE INTO contacts (user_id, contact_id) VALUES (?, ?)').bind(userId, other.id),
        env.DB.prepare('INSERT OR IGNORE INTO contacts (user_id, contact_id) VALUES (?, ?)').bind(other.id, userId)
      ]);
    }
  }

  const token = await createSession(env, userId);
  return json({ token, user: publicUser(created) }, 201);
}

async function login(request, env) {
  const body = await request.json().catch(() => ({}));
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const { iterations } = cfg(env);
  const ip = String(request.headers.get('cf-connecting-ip') || '');
  const attemptKey = (username.toLowerCase().slice(0, 40) || '-') + '|' + ip.slice(0, 40);
  const now = Date.now();
  const attempt = await env.DB.prepare('SELECT count, first_at FROM login_attempts WHERE key = ?').bind(attemptKey).first();
  const cooling = attempt && now - Date.parse(attempt.first_at || '') < 600000;
  if (cooling && Number(attempt.count) >= 8) return fail('尝试次数太多，请 10 分钟后再试', 429);
  const bumpAttempt = async () => {
    try {
      if (cooling) await env.DB.prepare('UPDATE login_attempts SET count = count + 1 WHERE key = ?').bind(attemptKey).run();
      else await env.DB.prepare('INSERT INTO login_attempts (key, count, first_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, first_at = excluded.first_at').bind(attemptKey, new Date(now).toISOString()).run();
    } catch (error) {}
  };
  let user = null;
  if (username.indexOf('@') >= 0) {
    if ((await getSetting(env, 'email_login', '1')) === '0') return fail('管理员暂时关闭了邮箱登录，请用用户名登录', 403);
    const bound = await env.DB.prepare("SELECT user_id FROM email_bindings WHERE email = ? AND status = 'verified'").bind(normEmail(username)).first();
    if (bound) user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(bound.user_id).first();
  } else {
    user = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(username).first();
  }
  if (!user) { await bumpAttempt(); return fail('用户名或密码不正确', 401); }
  const hash = await hashPassword(password, user.salt, user.iter || iterations);
  if (hash !== user.hash) { await bumpAttempt(); return fail('用户名或密码不正确', 401); }
  if (Number(user.banned) === 1) return fail('账号已被管理员停用，请联系管理员', 403);
  try { await env.DB.prepare('DELETE FROM login_attempts WHERE key = ?').bind(attemptKey).run(); } catch (error) {}
  const token = await createSession(env, user.id);
  return json({ token, user: publicUser(user) });
}

async function createSession(env, userId) {
  const token = randomHex(24);
  await env.DB.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)')
    .bind(await sha256Hex(token), userId, new Date().toISOString()).run();
  return token;
}

async function updateAvatar(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const avatar = body.avatar === null || body.avatar === undefined ? '' : String(body.avatar).trim();
  if (avatar) {
    if (avatar.length > 120000) return fail('头像图片太大，请换一张小一点的', 413);
    if (!/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(avatar)) return fail('头像格式不支持');
  }
  await env.DB.prepare('UPDATE users SET avatar = ? WHERE id = ?').bind(avatar || null, user.id).run();
  const updated = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
  return json({ ok: true, user: publicUser(updated) });
}

/* ----------------------------- 联系人与会话 ----------------------------- */

async function searchUsers(request, env, user, url) {
  let keyword = (url.searchParams.get('q') || '').trim().replace(/[?&]_n=[a-z0-9]*$/i, '').trim();
  if (!keyword) return fail('请输入要搜索的用户名或昵称');
  if (keyword.length > 30) return fail('搜索内容太长');
  const like = '%' + keyword + '%';
  const rows = await env.DB.prepare(
    "SELECT u.*, EXISTS(SELECT 1 FROM contacts c WHERE c.user_id = ? AND c.contact_id = u.id) AS is_contact, EXISTS(SELECT 1 FROM friend_requests fr WHERE fr.from_user_id = ? AND fr.to_user_id = u.id AND fr.status = 'pending') AS pending_from_me, EXISTS(SELECT 1 FROM friend_requests fr WHERE fr.from_user_id = u.id AND fr.to_user_id = ? AND fr.status = 'pending') AS pending_to_me FROM users u WHERE u.id != ? AND (u.username LIKE ? OR u.nickname LIKE ?) ORDER BY u.id LIMIT 20"
  ).bind(user.id, user.id, user.id, user.id, like, like).all();
  const online = await onlineUserIds(env);
  return json({
    users: (rows.results || []).map((row) => ({
      ...publicUser(row),
      isContact: Boolean(row.is_contact),
      pendingFromMe: Boolean(row.pending_from_me),
      pendingToMe: Boolean(row.pending_to_me),
      online: online.includes(row.id)
    }))
  });
}

/* 4.19.3：官方助手（id 354）默认就是所有人的好友——注册时自动建关系，老用户首次拉联系人时补齐 */
async function ensureBotFriend(env, userId) {
  const uid = Number(userId);
  const botId = Number(CONFIG.BOT_USER_ID);
  if (!Number.isFinite(uid) || uid <= 0 || uid === botId) return;
  try {
    const bot = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(botId).first();
    if (!bot) return;
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO contacts (user_id, contact_id) VALUES (?, ?)').bind(uid, botId),
      env.DB.prepare('INSERT OR IGNORE INTO contacts (user_id, contact_id) VALUES (?, ?)').bind(botId, uid),
      env.DB.prepare("DELETE FROM friend_requests WHERE ((from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?)) AND status = 'pending'").bind(uid, botId, botId, uid)
    ]);
  } catch (error) {}
}

async function contacts(env, user) {
  await ensureBotFriend(env, user.id);
  const rows = await env.DB.prepare(
    'SELECT u.*, c.remark AS remark FROM contacts c JOIN users u ON u.id = c.contact_id WHERE c.user_id = ? ORDER BY CASE WHEN u.id = ? THEN 0 ELSE 1 END, u.id'
  ).bind(user.id, CONFIG.BOT_USER_ID).all();
  const online = await onlineUserIds(env);
  return json({ contacts: (rows.results || []).map((row) => ({ ...publicUser(row), remark: row.remark || null, online: online.includes(row.id) })) });
}

async function setRemark(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const contactId = Number(body.userId);
  if (!Number.isFinite(contactId)) return fail('用户不存在', 404);
  const remark = String(body.remark === undefined || body.remark === null ? '' : body.remark).trim().slice(0, 20);
  const exists = await env.DB.prepare('SELECT 1 AS ok FROM contacts WHERE user_id = ? AND contact_id = ?').bind(user.id, contactId).first();
  if (!exists) return fail('对方不在你的联系人里', 404);
  await env.DB.prepare('UPDATE contacts SET remark = ? WHERE user_id = ? AND contact_id = ?').bind(remark || null, user.id, contactId).run();
  return json({ ok: true, remark: remark || null });
}

async function updateProfile(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const nickname = body.nickname === undefined ? user.nickname : String(body.nickname || '').trim();
  const signature = body.signature === undefined ? (user.signature || '') : String(body.signature === null ? '' : body.signature).trim();
  if (!nickname || nickname.length < 2 || nickname.length > 20) return fail('昵称需要 2–20 个字符');
  if (signature.length > 60) return fail('个性签名最多 60 个字');
  const FRAMES = ['', 'star', 'crown', 'wings', 'cat', 'flower', 'fire', 'moon', 'heart', 'rainbow'];
  const STYLES = ['', 'grad', 'glow', 'gold', 'rainbow', 'neon'];
  const frame = body.frame === undefined ? (user.frame || '') : String(body.frame || '');
  const nameStyle = body.nameStyle === undefined ? (user.name_style || '') : String(body.nameStyle || '');
  if (!FRAMES.includes(frame)) return fail('头像挂件不支持');
  if (!STYLES.includes(nameStyle)) return fail('昵称特效不支持');
  await env.DB.prepare('UPDATE users SET nickname = ?, signature = ?, frame = ?, name_style = ? WHERE id = ?').bind(nickname, signature, frame || null, nameStyle || null, user.id).run();
  const updated = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
  return json({ ok: true, user: publicUser(updated) });
}

function friendRequestView(row, peer) {
  return {
    id: row.id,
    message: row.message || '',
    status: row.status,
    createdAt: row.created_at,
    user: peer ? publicUser(peer) : null
  };
}

/** 截屏申请：对方点“申请截屏”，这边同意后 60 秒内可以截，过期自动恢复防截屏。 */
async function shotRequest(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const to = Number(body.toUserId);
  if (!to || to === Number(user.id)) return fail('参数不对');
  const now = new Date().toISOString();
  const existing = await env.DB.prepare("SELECT id FROM shot_requests WHERE from_id = ? AND to_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1").bind(user.id, to).first();
  if (existing) return json({ ok: true, id: existing.id, reused: true });
  const result = await env.DB.prepare('INSERT INTO shot_requests (from_id, to_id, status, created_at) VALUES (?, ?, ?, ?)').bind(user.id, to, 'pending', now).run();
  await env.DB.prepare("DELETE FROM shot_requests WHERE status != 'pending' AND created_at < ?").bind(new Date(Date.now() - 7 * 86400000).toISOString()).run();
  return json({ ok: true, id: result.meta ? result.meta.last_row_id : null });
}

async function shotRespond(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const id = Number(body.id);
  const accept = body.accept === true || body.accept === 1 || body.accept === '1';
  const row = await env.DB.prepare('SELECT * FROM shot_requests WHERE id = ?').bind(id).first();
  if (!row) return fail('申请不存在', 404);
  if (Number(row.to_id) !== Number(user.id)) return fail('这条申请不是发给你的', 403);
  if (row.status !== 'pending') return fail('这条申请已经处理过了', 409);
  const now = new Date().toISOString();
  if (!accept) {
    await env.DB.prepare("UPDATE shot_requests SET status = 'rejected', handled_at = ? WHERE id = ?").bind(now, id).run();
    return json({ ok: true, accepted: false });
  }
  const until = new Date(Date.now() + 60000).toISOString();
  await env.DB.prepare("UPDATE shot_requests SET status = 'approved', handled_at = ?, approved_until = ? WHERE id = ?").bind(now, until, id).run();
  return json({ ok: true, accepted: true, until });
}

async function listFriendRequests(env, user) {
  const incoming = await env.DB.prepare(
    "SELECT fr.*, u.id AS u_id FROM friend_requests fr JOIN users u ON u.id = fr.from_user_id WHERE fr.to_user_id = ? AND fr.status = 'pending' ORDER BY fr.id DESC LIMIT 50"
  ).bind(user.id).all();
  const outgoing = await env.DB.prepare(
    "SELECT fr.*, u.id AS u_id FROM friend_requests fr JOIN users u ON u.id = fr.to_user_id WHERE fr.from_user_id = ? AND fr.status = 'pending' ORDER BY fr.id DESC LIMIT 50"
  ).bind(user.id).all();
  const ids = [];
  for (const row of incoming.results || []) ids.push(row.from_user_id);
  for (const row of outgoing.results || []) ids.push(row.to_user_id);
  const users = await usersMap(env, ids);
  const map = (row, peerId) => ({ id: row.id, message: row.message || '', status: row.status, createdAt: row.created_at, user: users.get(Number(peerId)) ? publicUser(users.get(Number(peerId))) : null });
  return json({
    incoming: (incoming.results || []).map((row) => map(row, row.from_user_id)),
    outgoing: (outgoing.results || []).map((row) => map(row, row.to_user_id))
  });
}

async function addContact(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const contactId = Number(body.userId);
  if (!Number.isFinite(contactId)) return fail('用户不存在', 404);
  if (contactId === user.id) return fail('不能添加自己');
  const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(contactId).first();
  if (!target) return fail('用户不存在', 404);
  const message = String(body.message === undefined || body.message === null ? '' : body.message).trim().slice(0, 60) || '你好，我想加你为好友';
  const already = await env.DB.prepare('SELECT 1 AS ok FROM contacts WHERE user_id = ? AND contact_id = ?').bind(user.id, contactId).first();
  if (already) return fail('你们已经是好友了', 409);
  const now = new Date().toISOString();
  // 对方刚好也申请加我：直接双向通过
  const reverse = await env.DB.prepare("SELECT * FROM friend_requests WHERE from_user_id = ? AND to_user_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1").bind(contactId, user.id).first();
  if (reverse) {
    await env.DB.batch([
      env.DB.prepare("UPDATE friend_requests SET status = 'accepted', handled_at = ? WHERE id = ?").bind(now, reverse.id),
      env.DB.prepare('UPDATE friend_requests SET status = ? , handled_at = ? WHERE from_user_id = ? AND to_user_id = ? AND status = ?').bind('accepted', now, user.id, contactId, 'pending'),
      env.DB.prepare('INSERT OR IGNORE INTO contacts (user_id, contact_id) VALUES (?, ?)').bind(user.id, contactId),
      env.DB.prepare('INSERT OR IGNORE INTO contacts (user_id, contact_id) VALUES (?, ?)').bind(contactId, user.id)
    ]);
    return json({ ok: true, accepted: true, contact: publicUser(target), user: publicUser(user) });
  }
  const existing = await env.DB.prepare("SELECT * FROM friend_requests WHERE from_user_id = ? AND to_user_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1").bind(user.id, contactId).first();
  if (existing) {
    await env.DB.prepare('UPDATE friend_requests SET message = ?, created_at = ? WHERE id = ?').bind(message, now, existing.id).run();
    return json({ ok: true, pending: true, request: { id: existing.id, message, status: 'pending', createdAt: now, user: publicUser(target) } });
  }
  const inserted = await env.DB.prepare(
    "INSERT INTO friend_requests (from_user_id, to_user_id, message, status, created_at) VALUES (?, ?, ?, 'pending', ?)"
  ).bind(user.id, contactId, message, now).run();
  return json({ ok: true, pending: true, request: { id: inserted.meta.last_row_id, message, status: 'pending', createdAt: now, user: publicUser(target) } }, 201);
}

async function respondFriendRequest(request, env, user, requestId) {
  const body = await request.json().catch(() => ({}));
  const accept = body.accept === true || body.accept === 1 || body.accept === '1';
  if (!Number.isFinite(requestId) || requestId <= 0) return fail('申请不存在', 404);
  const row = await env.DB.prepare('SELECT * FROM friend_requests WHERE id = ?').bind(requestId).first();
  if (!row) return fail('申请不存在', 404);
  if (Number(row.to_user_id) !== Number(user.id)) return fail('这条申请不是发给你的', 403);
  if (row.status !== 'pending') return fail('这条申请已经处理过了', 409);
  const now = new Date().toISOString();
  const sender = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(row.from_user_id).first();
  if (!accept) {
    await env.DB.prepare("UPDATE friend_requests SET status = 'rejected', handled_at = ? WHERE id = ?").bind(now, row.id).run();
    return json({ ok: true, accepted: false });
  }
  await env.DB.batch([
    env.DB.prepare("UPDATE friend_requests SET status = 'accepted', handled_at = ? WHERE id = ?").bind(now, row.id),
    env.DB.prepare('INSERT OR IGNORE INTO contacts (user_id, contact_id) VALUES (?, ?)').bind(user.id, row.from_user_id),
    env.DB.prepare('INSERT OR IGNORE INTO contacts (user_id, contact_id) VALUES (?, ?)').bind(row.from_user_id, user.id)
  ]);
  return json({ ok: true, accepted: true, contact: sender ? publicUser(sender) : null });
}

async function deleteContact(request, env, user, contactId) {
  if (!Number.isFinite(contactId) || contactId <= 0) return fail('好友不存在', 404);
  if (contactId === user.id) return fail('不能删除自己');
  if (Number(contactId) === Number(CONFIG.BOT_USER_ID)) return fail('XChat 助手是默认好友，不能删除', 403);
  const lo = Math.min(user.id, contactId);
  const hi = Math.max(user.id, contactId);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM contacts WHERE (user_id = ? AND contact_id = ?) OR (user_id = ? AND contact_id = ?)').bind(user.id, contactId, contactId, user.id),
    env.DB.prepare("DELETE FROM friend_requests WHERE ((from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?)) AND status = 'pending'").bind(user.id, contactId, contactId, user.id),
    env.DB.prepare('DELETE FROM relationships WHERE user_a = ? AND user_b = ?').bind(lo, hi)
  ]);
  return json({ ok: true });
}

async function conversations(env, user) {
  const rows = await env.DB.prepare(
    'SELECT u.*, (SELECT remark FROM contacts c WHERE c.user_id = ? AND c.contact_id = u.id) AS remark, m.id AS last_id, m.text AS last_text, m.image AS last_image, m.kind AS last_kind, m.e2ee AS last_e2ee, m.created_at AS last_time, m.sender_id AS last_sender, (SELECT COUNT(*) FROM messages x WHERE x.sender_id = u.id AND x.recipient_id = ? AND x.read_at IS NULL AND COALESCE(x.kind,\'text\') != \'edit\') AS unread FROM users u JOIN ( SELECT CASE WHEN sender_id = ? THEN recipient_id ELSE sender_id END AS peer, MAX(id) AS mid FROM messages WHERE (sender_id = ? OR recipient_id = ?) AND group_id IS NULL AND COALESCE(kind,\'text\') != \'edit\' GROUP BY peer ) t ON t.peer = u.id JOIN messages m ON m.id = t.mid ORDER BY m.id DESC'
  ).bind(user.id, user.id, user.id, user.id, user.id).all();
  const chatList = (rows.results || []).map((row) => ({
    type: 'peer',
    peer: { ...publicUser(row), remark: row.remark || null },
    lastMessage: { id: row.last_id, text: row.last_text, image: row.last_image ? 1 : null, kind: row.last_kind || 'text', e2ee: Boolean(row.last_e2ee), createdAt: row.last_time, senderId: row.last_sender },
    unread: row.unread
  }));

  const groupRows = await env.DB.prepare(
    'SELECT g.id, g.name, g.owner_id, g.created_at AS g_created, g.avatar AS g_avatar, g.announcement AS g_announcement, m.id AS mid, m.text AS last_text, m.image AS last_image, m.kind AS last_kind, m.e2ee AS last_e2ee, m.created_at AS last_time, m.sender_id AS last_sender, (SELECT COUNT(*) FROM group_members gm2 WHERE gm2.group_id = g.id) AS member_count, (SELECT COUNT(*) FROM messages x WHERE x.group_id = g.id AND x.sender_id != ? AND x.id > COALESCE((SELECT gr.last_read_id FROM group_reads gr WHERE gr.group_id = g.id AND gr.user_id = ?), 0) AND COALESCE(x.kind,\'text\') != \'edit\') AS unread FROM groups g JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = ? LEFT JOIN messages m ON m.id = (SELECT MAX(id) FROM messages WHERE group_id = g.id AND COALESCE(kind,\'text\') != \'edit\') ORDER BY m.id IS NULL, m.id DESC'
  ).bind(user.id, user.id, user.id).all();
  const groupList = (groupRows.results || []).map((row) => ({
    type: 'group',
    group: { id: row.id, name: row.name, ownerId: row.owner_id, memberCount: row.member_count, createdAt: row.g_created, avatar: row.g_avatar || null, announcement: row.g_announcement || '' },
    lastMessage: row.mid ? { id: row.mid, text: row.last_text, image: row.last_image ? 1 : null, kind: row.last_kind || 'text', e2ee: Boolean(row.last_e2ee), createdAt: row.last_time, senderId: row.last_sender } : null,
    unread: row.unread || 0
  }));

  const all = chatList.concat(groupList).sort((a, b) => {
    const at = a.lastMessage ? new Date(a.lastMessage.createdAt).getTime() : 0;
    const bt = b.lastMessage ? new Date(b.lastMessage.createdAt).getTime() : 0;
    return bt - at;
  });
  return json({ conversations: all });
}

/* ---------------------- 端到端加密（e2ee_keys 公钥目录） ---------------------- */

async function readE2eeBackup(env, user) {
  const row = await env.DB.prepare('SELECT user_id, blob, salt, iterations, updated_at FROM e2ee_backups WHERE user_id = ?').bind(user.id).first();
  return json({ ok: true, backup: row ? { blob: row.blob, salt: row.salt, iterations: row.iterations, updatedAt: row.updated_at } : null });
}

async function saveE2eeBackup(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const blob = String(body.blob || '');
  const salt = String(body.salt || '');
  const iterations = Math.round(Number(body.iterations) || 0);
  if (!/^b1:[A-Za-z0-9+/=]{40,4000}$/.test(blob)) return fail('备份内容格式不正确');
  if (!/^[0-9a-f]{16,64}$/.test(salt)) return fail('备份参数不正确');
  if (iterations < 50000 || iterations > 400000) return fail('备份参数不正确');
  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    'INSERT INTO e2ee_backups (user_id, blob, salt, iterations, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET blob = excluded.blob, salt = excluded.salt, iterations = excluded.iterations, updated_at = excluded.updated_at'
  ).bind(user.id, blob, salt, iterations, nowIso).run();
  return json({ ok: true, updatedAt: nowIso });
}

async function clearE2eeBackup(env, user) {
  await env.DB.prepare('DELETE FROM e2ee_backups WHERE user_id = ?').bind(user.id).run();
  return json({ ok: true });
}

async function listE2eeKeys(env, user) {
  const rows = await env.DB.prepare('SELECT user_id, public_key, fingerprint, updated_at FROM e2ee_keys').all();
  const keys = (rows.results || []).map((row) => {
    let publicKey = null;
    try { publicKey = JSON.parse(row.public_key); } catch (error) {}
    return { userId: Number(row.user_id), publicKey, fingerprint: row.fingerprint || '', updatedAt: row.updated_at };
  }).filter((item) => item.publicKey);
  return json({ keys });
}

async function publishE2eeKey(request, env, user) {
  const body = await request.json().catch(() => ({}));
  let key = body.publicKey;
  if (typeof key === 'string') { try { key = JSON.parse(key); } catch (error) { return fail('公钥格式不正确'); } }
  if (!key || key.kty !== 'EC' || key.crv !== 'P-256' || typeof key.x !== 'string' || typeof key.y !== 'string'
    || !/^[A-Za-z0-9_-]{40,120}$/.test(key.x) || !/^[A-Za-z0-9_-]{40,120}$/.test(key.y)) {
    return fail('公钥格式不正确');
  }
  const clean = { kty: 'EC', crv: 'P-256', x: key.x, y: key.y };
  const fingerprint = String(body.fingerprint || '').slice(0, 80);
  const updatedAt = new Date().toISOString();
  await env.DB.prepare(
    'INSERT INTO e2ee_keys (user_id, public_key, fingerprint, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET public_key = excluded.public_key, fingerprint = excluded.fingerprint, updated_at = excluded.updated_at'
  ).bind(user.id, JSON.stringify(clean), fingerprint, updatedAt).run();
  return json({ ok: true, userId: user.id, fingerprint, updatedAt });
}

/* ---------------- X3DH：签名预密钥 + 一次性预密钥池 ---------------- */

async function publishPrekeys(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const signed = body.signedPrekey || null;
  const list = Array.isArray(body.prekeys) ? body.prekeys.slice(0, 50) : [];
  const cleanPoint = (value) => {
    if (!value || value.kty !== 'EC' || value.crv !== 'P-256') return null;
    if (!/^[A-Za-z0-9_-]{40,120}$/.test(value.x || '') || !/^[A-Za-z0-9_-]{40,120}$/.test(value.y || '')) return null;
    return { kty: 'EC', crv: 'P-256', x: value.x, y: value.y };
  };
  if (signed) {
    const point = cleanPoint(signed.publicKey);
    const keyId = Number(signed.keyId);
    if (!point || !Number.isInteger(keyId) || keyId <= 0) return fail('签名预密钥格式不正确');
    const signature = String(signed.signature || '');
    if (!/^[A-Za-z0-9_-]{60,120}$/.test(signature)) return fail('签名格式不正确');
    await env.DB.prepare(
      'INSERT INTO e2ee_signed_prekeys (user_id, key_id, public_key, signature, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET key_id = excluded.key_id, public_key = excluded.public_key, signature = excluded.signature, updated_at = excluded.updated_at'
    ).bind(user.id, keyId, JSON.stringify(point), signature, new Date().toISOString()).run();
  }
  const now = new Date().toISOString();
  // 不再删除未使用的旧预密钥：已经下发给对方、消息还在路上的那把 OPK 一旦被删，
  // 对端用旧公钥加密的消息就永久解不开（只能等对方重新协商）。
  for (const item of list) {
    const point = cleanPoint(item && item.publicKey);
    const keyId = Number(item && item.keyId);
    if (!point || !Number.isInteger(keyId) || keyId <= 0) continue;
    await env.DB.prepare(
      'INSERT INTO e2ee_prekeys (user_id, key_id, public_key, used, created_at) VALUES (?, ?, ?, 0, ?) ON CONFLICT(user_id, key_id) DO NOTHING'
    ).bind(user.id, keyId, JSON.stringify(point), now).run();
  }
  const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM e2ee_prekeys WHERE user_id = ? AND used = 0').bind(user.id).first();
  return json({ ok: true, signedUploaded: Boolean(signed), prekeys: Number(left && left.n) || 0 });
}

async function readPrekeyBundle(env, user, targetId) {
  if (!Number.isInteger(targetId) || targetId <= 0) return fail('用户不存在', 404);
  if (targetId === user.id) return fail('不能和自己建立会话');
  const identity = await env.DB.prepare('SELECT user_id, public_key, fingerprint FROM e2ee_keys WHERE user_id = ?').bind(targetId).first();
  if (!identity) return fail('对方还没开启端到端加密', 404);
  const signed = await env.DB.prepare('SELECT key_id, public_key, signature FROM e2ee_signed_prekeys WHERE user_id = ?').bind(targetId).first();
  if (!signed) return fail('对方还没发布预密钥', 404);
  let identityKey = null;
  let signedKey = null;
  try { identityKey = JSON.parse(identity.public_key); signedKey = JSON.parse(signed.public_key); } catch (error) {}
  if (!identityKey || !signedKey) return fail('对方密钥已损坏', 500);
  // 取最新一代的预密钥：signed prekey 只保留最新一把，OPK 必须同代，否则 SPK/OPK 代际不一致必然解不开
  const pick = await env.DB.prepare('SELECT key_id, public_key FROM e2ee_prekeys WHERE user_id = ? AND used = 0 ORDER BY key_id DESC LIMIT 1').bind(targetId).first();
  let oneTime = null;
  if (pick) {
    const claimed = await env.DB.prepare('UPDATE e2ee_prekeys SET used = 1 WHERE user_id = ? AND key_id = ? AND used = 0').bind(targetId, pick.key_id).run();
    const ok = claimed && claimed.meta && Number(claimed.meta.changes) > 0;
    try { oneTime = { keyId: Number(pick.key_id), publicKey: JSON.parse(pick.public_key) }; } catch (error) {}
    if (!ok) oneTime = null;
  }
  return json({
    userId: targetId,
    identityKey,
    fingerprint: identity.fingerprint || '',
    signedPrekey: { keyId: Number(signed.key_id), publicKey: signedKey, signature: signed.signature },
    oneTimePrekey: oneTime,
    x3dh: 1
  });
}

/* -------------------------------- 群聊 -------------------------------- */

async function memberGroupIds(env, userId) {
  const rows = await env.DB.prepare('SELECT group_id FROM group_members WHERE user_id = ?').bind(userId).all();
  return (rows.results || []).map((row) => row.group_id);
}

async function isMember(env, groupId, userId) {
  const row = await env.DB.prepare('SELECT 1 AS ok FROM group_members WHERE group_id = ? AND user_id = ?')
    .bind(groupId, userId).first();
  return Boolean(row);
}

async function listGroups(env, user) {
  const rows = await env.DB.prepare(
    'SELECT g.id, g.name, g.owner_id, g.created_at, g.avatar, g.announcement, (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS member_count FROM groups g JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = ? ORDER BY g.id DESC'
  ).bind(user.id).all();
  return json({ groups: (rows.results || []).map((row) => ({ id: row.id, name: row.name, ownerId: row.owner_id, memberCount: row.member_count, createdAt: row.created_at, avatar: row.avatar || null, announcement: row.announcement || '' })) });
}

async function createGroup(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const name = String(body.name || '').trim().slice(0, 30);
  const memberIds = Array.isArray(body.memberIds) ? body.memberIds.map(Number).filter((id) => Number.isFinite(id) && id !== user.id) : [];
  if (!name) return fail('请给群聊起个名字');
  if (memberIds.length > 50) return fail('一次最多添加 50 人');

  const createdAt = new Date().toISOString();
  const inserted = await env.DB.prepare('INSERT INTO groups (name, owner_id, created_at) VALUES (?, ?, ?)')
    .bind(name, user.id, createdAt).run();
  const groupId = inserted.meta.last_row_id;

  const statements = [env.DB.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)').bind(groupId, user.id, createdAt)];
  for (const id of memberIds) {
    statements.push(env.DB.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)').bind(groupId, id, createdAt));
  }
  await env.DB.batch(statements);
  return json({ ok: true, group: { id: groupId, name, ownerId: user.id, memberCount: memberIds.length + 1, createdAt } }, 201);
}


async function groupRoute(request, env, user, path) {
  const rest = path.slice('/api/groups/'.length);
  const [rawId, action, ...subSegs] = rest.split('/');
  const subRest = subSegs.join('/');
  const groupId = Number(rawId);
  if (!Number.isFinite(groupId)) return fail('群聊不存在', 404);
  if (!(await isMember(env, groupId, user.id))) return fail('你不在这个群聊里', 403);
  const groupRow = () => env.DB.prepare('SELECT g.*, (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS member_count FROM groups g WHERE g.id = ?').bind(groupId).first();
  const pubGroup = (row) => row ? { id: row.id, name: row.name, ownerId: row.owner_id, memberCount: row.member_count, createdAt: row.created_at, avatar: row.avatar || null, announcement: row.announcement || '' } : { id: groupId, name: '群聊' };

  if (action === 'polls') {
    const segs = subRest ? subRest.split('/') : [];
    const pollId = Number(segs[0]) || 0;
    const pollAction = segs[1] || '';
    const listPolls = async () => {
      const pollRows = await env.DB.prepare('SELECT * FROM group_polls WHERE group_id = ? ORDER BY id DESC LIMIT 30').bind(groupId).all();
      const voteRows = await env.DB.prepare('SELECT v.poll_id, v.user_id, v.option_idx FROM group_poll_votes v JOIN group_polls p ON p.id = v.poll_id WHERE p.group_id = ?').bind(groupId).all();
      const allVotes = new Map();
      const myVotes = new Map();
      for (const row of voteRows.results || []) {
        if (!allVotes.has(row.poll_id)) allVotes.set(row.poll_id, []);
        allVotes.get(row.poll_id).push(Number(row.option_idx));
        if (Number(row.user_id) === Number(user.id)) {
          if (!myVotes.has(row.poll_id)) myVotes.set(row.poll_id, []);
          myVotes.get(row.poll_id).push(Number(row.option_idx));
        }
      }
      const creators = await usersMap(env, (pollRows.results || []).map((row) => row.creator_id));
      return (pollRows.results || []).map((row) => {
        let options = [];
        try { options = JSON.parse(row.options) || []; } catch (error) {}
        const votes = allVotes.get(row.id) || [];
        const creator = creators.get(Number(row.creator_id));
        return {
          id: row.id,
          groupId: row.group_id,
          question: row.question,
          options: options.map((text, idx) => ({ text, votes: votes.filter((item) => item === idx).length })),
          multi: Boolean(row.multi),
          closed: Boolean(row.closed),
          createdBy: row.creator_id,
          creatorName: creator ? (creator.nickname || creator.username) : '群成员',
          createdAt: row.created_at,
          myVotes: myVotes.get(row.id) || [],
          voters: new Set((voteRows.results || []).filter((item) => item.poll_id === row.id).map((item) => item.user_id)).size
        };
      });
    };
    if (!pollId && request.method === 'GET') return json({ ok: true, polls: await listPolls() });
    if (!pollId && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const question = String(body.question || '').trim().slice(0, 80);
      const options = (Array.isArray(body.options) ? body.options : []).map((x) => String(x || '').trim().slice(0, 40)).filter(Boolean).slice(0, 10);
      if (!question) return fail('投票问题不能为空');
      if (options.length < 2) return fail('至少需要两个选项');
      const nowIso = new Date().toISOString();
      const inserted = await env.DB.prepare('INSERT INTO group_polls (group_id, creator_id, question, options, multi, closed, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
        .bind(groupId, user.id, question, JSON.stringify(options), body.multi ? 1 : 0, nowIso).run();
      return json({ ok: true, id: inserted.meta.last_row_id, polls: await listPolls() }, 201);
    }
    if (pollId) {
      const poll = await env.DB.prepare('SELECT * FROM group_polls WHERE id = ? AND group_id = ?').bind(pollId, groupId).first();
      if (!poll) return fail('投票不存在', 404);
      if (pollAction === 'vote' && request.method === 'POST') {
        if (Number(poll.closed)) return fail('投票已经结束了');
        let options = [];
        try { options = JSON.parse(poll.options) || []; } catch (error) {}
        const body = await request.json().catch(() => ({}));
        const raw = Array.isArray(body.indexes) ? body.indexes : (Number.isFinite(Number(body.index)) ? [Number(body.index)] : []);
        const indexes = Array.from(new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < options.length)));
        const nowIso = new Date().toISOString();
        if (poll.multi) {
          if (!indexes.length) return fail('请选择选项');
          for (const idx of indexes) {
            const exists = await env.DB.prepare('SELECT 1 AS ok FROM group_poll_votes WHERE poll_id = ? AND user_id = ? AND option_idx = ?').bind(pollId, user.id, idx).first();
            if (exists) await env.DB.prepare('DELETE FROM group_poll_votes WHERE poll_id = ? AND user_id = ? AND option_idx = ?').bind(pollId, user.id, idx).run();
            else await env.DB.prepare('INSERT OR IGNORE INTO group_poll_votes (poll_id, user_id, option_idx, created_at) VALUES (?, ?, ?, ?)').bind(pollId, user.id, idx, nowIso).run();
          }
        } else if (!indexes.length) {
          await env.DB.prepare('DELETE FROM group_poll_votes WHERE poll_id = ? AND user_id = ?').bind(pollId, user.id).run();
        } else {
          await env.DB.prepare('DELETE FROM group_poll_votes WHERE poll_id = ? AND user_id = ?').bind(pollId, user.id).run();
          await env.DB.prepare('INSERT OR IGNORE INTO group_poll_votes (poll_id, user_id, option_idx, created_at) VALUES (?, ?, ?, ?)').bind(pollId, user.id, indexes[0], nowIso).run();
        }
        return json({ ok: true, polls: await listPolls() });
      }
      if (pollAction === 'close' && request.method === 'POST') {
        const g = await groupRow();
        if (Number(poll.creator_id) !== Number(user.id) && Number(g && g.owner_id) !== Number(user.id)) return fail('只有发起人或群主可以结束投票', 403);
        await env.DB.prepare('UPDATE group_polls SET closed = 1 WHERE id = ?').bind(pollId).run();
        return json({ ok: true, polls: await listPolls() });
      }
    }
    return fail('接口不存在', 404);
  }

  if (action === 'files' && request.method === 'GET') {
    const rows = await env.DB.prepare(
      "SELECT m.*, u.id AS uid2, u.nickname AS unickname, u.username AS uusername, u.avatar AS uavatar, u.frame AS uframe, u.name_style AS uname_style FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.group_id = ? AND m.kind = 'file' AND m.recalled_at IS NULL ORDER BY m.id DESC LIMIT 60"
    ).bind(groupId).all();
    const files = (rows.results || []).map((row) => {
      const senderInfo = { id: row.uid2, nickname: row.unickname, username: row.uusername, avatar: row.uavatar || null, frame: row.uframe || null, name_style: row.uname_style || null };
      return decorateForViewer(row, publicGroupMessage(row, new Map([[senderInfo.id, senderInfo]])), user.id);
    });
    return json({ ok: true, files });
  }

  if (request.method === 'GET' && (!action || action === 'messages')) {
    const nowIso = new Date().toISOString();
    const query = new URL(request.url).searchParams;
    const beforeId = Math.max(0, Math.round(Number(query.get('before')) || 0));
    const limit = Math.max(1, Math.min(100, Math.round(Number(query.get('limit')) || 100)));
    const rows = await env.DB.prepare(
      beforeId
        ? 'SELECT * FROM ( SELECT * FROM messages WHERE group_id = ? AND (deliver_at IS NULL OR deliver_at <= ? OR sender_id = ?) AND id < ? ORDER BY id DESC LIMIT ? ) ORDER BY id ASC'
        : 'SELECT * FROM ( SELECT * FROM messages WHERE group_id = ? AND (deliver_at IS NULL OR deliver_at <= ? OR sender_id = ?) ORDER BY id DESC LIMIT ? ) ORDER BY id ASC'
    ).bind(...(beforeId ? [groupId, nowIso, user.id, beforeId, limit + 1] : [groupId, nowIso, user.id, limit + 1])).all();
    const fetched = rows.results || [];
    const hasMore = fetched.length > limit;
    const list = hasMore ? fetched.slice(fetched.length - limit) : fetched;
    const users = await usersMap(env, list.map((row) => row.sender_id));
    const g = await groupRow();
    return json({
      group: pubGroup(g),
      messages: await attachReplies(env, list.map((row) => decorateForViewer(row, publicGroupMessage(row, users), user.id))),
      hasMore,
      oldestId: list.length ? list[0].id : 0
    });
  }

  if (request.method === 'GET' && action === 'members') {
    const rows = await env.DB.prepare('SELECT u.*, gm.muted_until FROM group_members gm JOIN users u ON u.id = gm.user_id WHERE gm.group_id = ? ORDER BY gm.joined_at').bind(groupId).all();
    const g = await groupRow();
    return json({ members: (rows.results || []).map((row) => ({ ...publicUser(row), isOwner: Boolean(g && Number(row.id) === Number(g.owner_id)), mutedUntil: row.muted_until || null })) });
  }

  if (action === 'key' && request.method === 'GET') {
    const rows = await env.DB.prepare('SELECT user_id, from_user_id, wrapped, version, updated_at FROM group_keys WHERE group_id = ? AND user_id = ? ORDER BY version').bind(groupId, user.id).all();
    const latest = await env.DB.prepare('SELECT MAX(version) AS v FROM group_keys WHERE group_id = ?').bind(groupId).first();
    const latestVersion = (latest && latest.v) || 0;
    /* 每个成员手上最高拿到第几版、有没有发布过公钥、包裹是不是比他的现用公钥还旧：群主据此补发 */
    const coverage = await env.DB.prepare(
      'SELECT gm.user_id AS uid, (SELECT MAX(version) FROM group_keys gk WHERE gk.group_id = gm.group_id AND gk.user_id = gm.user_id) AS v, (SELECT COUNT(*) FROM e2ee_keys ek WHERE ek.user_id = gm.user_id) AS k, (SELECT MAX(ek.updated_at) FROM e2ee_keys ek WHERE ek.user_id = gm.user_id) AS kt, (SELECT MAX(gk.updated_at) FROM group_keys gk WHERE gk.group_id = gm.group_id AND gk.user_id = gm.user_id) AS wt FROM group_members gm WHERE gm.group_id = ?'
    ).bind(groupId).all();
    const coverageList = (coverage.results || []).map((row) => ({
      uid: Number(row.uid),
      version: Number(row.v || 0),
      hasKey: Number(row.k || 0),
      keyAt: row.kt || '',
      wrapAt: row.wt || ''
    }));
    const stale = (row) => row.hasKey > 0 && Boolean(row.keyAt && row.wrapAt) && String(row.keyAt) > String(row.wrapAt);
    const missing = coverageList.filter((row) => row.hasKey > 0 && (row.version < latestVersion || stale(row))).map((row) => row.uid);
    return json({
      ok: true,
      keys: (rows.results || []).map((row) => ({ userId: row.user_id, fromUserId: row.from_user_id, wrapped: row.wrapped, version: row.version, updatedAt: row.updated_at })),
      latestVersion,
      missing,
      coverage: coverageList
    });
  }

  if (action === 'key' && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const version = Math.max(1, Math.min(9999, Math.round(Number(body.version) || 1)));
    const entries = Array.isArray(body.entries) ? body.entries.slice(0, 64) : [];
    if (!entries.length) return fail('没有要分发的密钥');
    const nowIso = new Date().toISOString();
    const memberRows = await env.DB.prepare('SELECT user_id FROM group_members WHERE group_id = ?').bind(groupId).all();
    const allowed = new Set((memberRows.results || []).map((row) => Number(row.user_id)));
    const valid = entries.filter((item) => item && Number.isFinite(Number(item.userId)) && allowed.has(Number(item.userId)) && /^w1:[A-Za-z0-9+/=]{40,2000}$/.test(String(item.wrapped || '')));
    if (!valid.length) return fail('密钥格式不正确');
    await env.DB.batch(valid.map((item) => env.DB.prepare(
      'INSERT INTO group_keys (group_id, user_id, wrapped, from_user_id, version, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(group_id, user_id, version) DO UPDATE SET wrapped = excluded.wrapped, from_user_id = excluded.from_user_id, updated_at = excluded.updated_at'
    ).bind(groupId, Number(item.userId), String(item.wrapped), user.id, version, nowIso)));
    return json({ ok: true, version, count: valid.length });
  }

  if (request.method === 'POST' && action === 'read') {
    const latest = await env.DB.prepare('SELECT MAX(id) AS m FROM messages WHERE group_id = ?').bind(groupId).first();
    const lastReadId = (latest && latest.m) || 0;
    await env.DB.prepare(
      'INSERT INTO group_reads (group_id, user_id, last_read_id) VALUES (?, ?, ?) ON CONFLICT(group_id, user_id) DO UPDATE SET last_read_id = CASE WHEN excluded.last_read_id > group_reads.last_read_id THEN excluded.last_read_id ELSE group_reads.last_read_id END'
    ).bind(groupId, user.id, lastReadId).run();
    return json({ ok: true, lastReadId });
  }

  if (request.method === 'POST' && (action === 'members' || action === 'join')) {
    const body = await request.json().catch(() => ({}));
    const ids = action === 'join' ? [user.id] : (Array.isArray(body.userIds) ? body.userIds : [body.userId]).map(Number).filter(Number.isFinite);
    if (!ids.length) return fail('请选择要加入的人');
    const joinedAt = new Date().toISOString();
    await env.DB.batch(ids.map((id) => env.DB.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)').bind(groupId, id, joinedAt)));
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM group_members WHERE group_id = ?').bind(groupId).first();
    return json({ ok: true, memberCount: (count && count.n) || 0 });
  }

  if (request.method === 'POST' && (action === 'rename' || action === 'avatar' || action === 'announcement' || action === 'kick')) {
    const g = await groupRow();
    if (!g) return fail('群聊不存在', 404);
    if (Number(g.owner_id) !== Number(user.id)) return fail('只有群主可以管理群聊', 403);
    const body = await request.json().catch(() => ({}));
    if (action === 'rename') {
      const name = String(body.name || '').trim();
      if (!name || name.length > 30) return fail('群名需要 1–30 个字');
      await env.DB.prepare('UPDATE groups SET name = ? WHERE id = ?').bind(name, groupId).run();
    } else if (action === 'avatar') {
      const avatar = String(body.avatar || '').trim();
      if (avatar && (avatar.length > 200000 || !/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(avatar))) return fail('群头像格式不支持或太大');
      await env.DB.prepare('UPDATE groups SET avatar = ? WHERE id = ?').bind(avatar || null, groupId).run();
    } else if (action === 'announcement') {
      const text = String(body.text || '').trim().slice(0, 300);
      await env.DB.prepare('UPDATE groups SET announcement = ? WHERE id = ?').bind(text || null, groupId).run();
    } else if (action === 'kick') {
      const targetId = Number(body.userId);
      if (!Number.isFinite(targetId) || targetId === user.id) return fail('不能移出自己');
      await env.DB.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').bind(groupId, targetId).run();
    }
    const updated = await groupRow();
    return json({ ok: true, group: pubGroup(updated) });
  }

  if (request.method === 'POST' && (action === 'mute' || action === 'transfer')) {
    const g = await groupRow();
    if (!g) return fail('群聊不存在', 404);
    if (Number(g.owner_id) !== Number(user.id)) return fail('只有群主可以管理群聊', 403);
    const body = await request.json().catch(() => ({}));
    const targetId = Number(body.userId);
    if (!Number.isFinite(targetId) || targetId === user.id) return fail(action === 'mute' ? '不能禁言自己' : '不能转让给自己');
    const memberRow = await env.DB.prepare('SELECT 1 AS ok FROM group_members WHERE group_id = ? AND user_id = ?').bind(groupId, targetId).first();
    if (!memberRow) return fail('对方不在这个群聊里');
    if (action === 'mute') {
      const minutes = Math.max(0, Math.min(30 * 24 * 60, Math.round(Number(body.minutes) || 0)));
      const until = minutes > 0 ? new Date(Date.now() + minutes * 60000).toISOString() : null;
      await env.DB.prepare('UPDATE group_members SET muted_until = ? WHERE group_id = ? AND user_id = ?').bind(until, groupId, targetId).run();
      return json({ ok: true, userId: targetId, mutedUntil: until });
    }
    await env.DB.prepare('UPDATE groups SET owner_id = ? WHERE id = ?').bind(targetId, groupId).run();
    const updated = await groupRow();
    return json({ ok: true, group: pubGroup(updated) });
  }

  if (request.method === 'POST' && action === 'leave') {
    await env.DB.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').bind(groupId, user.id).run();
    const g = await groupRow();
    if (g && Number(g.member_count) > 0 && Number(g.owner_id) === Number(user.id)) {
      const next = await env.DB.prepare('SELECT user_id FROM group_members WHERE group_id = ? ORDER BY joined_at LIMIT 1').bind(groupId).first();
      if (next) await env.DB.prepare('UPDATE groups SET owner_id = ? WHERE id = ?').bind(next.user_id, groupId).run();
    }
    return json({ ok: true });
  }


  return fail('接口不存在', 404);
}

async function logAdmin(env, adminId, action, target, detail) {
  try {
    await env.DB.prepare('INSERT INTO admin_logs (admin_id, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(adminId, String(action).slice(0, 40), String(target || '').slice(0, 80), String(detail || '').slice(0, 200), new Date().toISOString()).run();
  } catch (error) {}
}

async function usersMap(env, ids) {
  const unique = Array.from(new Set((ids || []).filter(Boolean)));
  const map = new Map();
  if (!unique.length) return map;
  const placeholders = unique.map(() => '?').join(',');
  const rows = await env.DB.prepare(`SELECT id, username, nickname, avatar, frame, name_style FROM users WHERE id IN (${placeholders})`)
    .bind(...unique).all();
  for (const row of rows.results || []) map.set(row.id, row);
  return map;
}

/* -------------------------------- 星园 -------------------------------- */

function isValidImageData(image) {
  return image.length <= 700000 && /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(image);
}

function parseImages(row) {
  let list = [];
  if (row.images) {
    try { const parsed = JSON.parse(row.images); if (Array.isArray(parsed)) list = parsed.filter((item) => typeof item === 'string' && item); } catch (error) {}
  }
  if (!list.length && row.image) list = [row.image];
  return list;
}

async function listMoments(env, user) {
  const rows = await env.DB.prepare(
    'SELECT m.*, u.username, u.nickname, u.avatar, u.signature, u.frame, u.name_style, (SELECT remark FROM contacts c WHERE c.user_id = ? AND c.contact_id = m.user_id) AS remark FROM moments m JOIN users u ON u.id = m.user_id WHERE m.user_id = ? OR m.user_id IN (SELECT contact_id FROM contacts WHERE user_id = ?) ORDER BY m.id DESC LIMIT 60'
  ).bind(user.id, user.id, user.id).all();
  const list = rows.results || [];
  if (!list.length) return json({ moments: [] });
  const ids = list.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(',');
  const likeRows = await env.DB.prepare(
    'SELECT ml.moment_id, ml.user_id, u.nickname, u.avatar FROM moment_likes ml JOIN users u ON u.id = ml.user_id WHERE ml.moment_id IN (' + placeholders + ') ORDER BY ml.created_at'
  ).bind(...ids).all();
  const commentRows = await env.DB.prepare(
    'SELECT mc.id, mc.moment_id, mc.user_id, mc.text, mc.created_at, u.nickname, u.avatar, (SELECT remark FROM contacts c WHERE c.user_id = ? AND c.contact_id = mc.user_id) AS remark FROM moment_comments mc JOIN users u ON u.id = mc.user_id WHERE mc.moment_id IN (' + placeholders + ') ORDER BY mc.id'
  ).bind(user.id, ...ids).all();
  const visitRows = await env.DB.prepare(
    'SELECT mv.moment_id, mv.user_id, mv.viewed_at, u.nickname, u.avatar FROM moment_visits mv JOIN users u ON u.id = mv.user_id WHERE mv.moment_id IN (' + placeholders + ') ORDER BY mv.viewed_at DESC'
  ).bind(...ids).all();
  const likesBy = new Map();
  for (const row of likeRows.results || []) {
    if (!likesBy.has(row.moment_id)) likesBy.set(row.moment_id, []);
    likesBy.get(row.moment_id).push({ userId: row.user_id, nickname: row.nickname, avatar: row.avatar || null });
  }
  const commentsBy = new Map();
  for (const row of commentRows.results || []) {
    if (!commentsBy.has(row.moment_id)) commentsBy.set(row.moment_id, []);
    commentsBy.get(row.moment_id).push({ id: row.id, userId: row.user_id, nickname: row.nickname, avatar: row.avatar || null, remark: row.remark || null, text: row.text, createdAt: row.created_at });
  }
  const visitsBy = new Map();
  for (const row of visitRows.results || []) {
    if (!visitsBy.has(row.moment_id)) visitsBy.set(row.moment_id, []);
    visitsBy.get(row.moment_id).push({ userId: row.user_id, nickname: row.nickname, avatar: row.avatar || null, viewedAt: row.viewed_at });
  }
  return json({
    moments: list.map((row) => {
      const likes = likesBy.get(row.id) || [];
      const visits = visitsBy.get(row.id) || [];
      const images = parseImages(row);
      return {
        id: row.id,
        author: { id: row.user_id, username: row.username, nickname: row.nickname, avatar: row.avatar || null, signature: row.signature || '', remark: row.remark || null, frame: row.frame || null, nameStyle: row.name_style || null },
        text: row.text,
        image: images[0] || null,
        images,
        createdAt: row.created_at,
        likes,
        likedByMe: likes.some((item) => Number(item.userId) === Number(user.id)),
        comments: commentsBy.get(row.id) || [],
        visitCount: visits.length,
        visitors: visits.slice(0, 10),
        visitedByMe: visits.some((item) => Number(item.userId) === Number(user.id))
      };
    })
  });
}

async function createMoment(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const text = String(body.text || '').trim();
  let images = Array.isArray(body.images) ? body.images.map((item) => String(item || '')).filter(Boolean) : [];
  if (!images.length && body.image) images = [String(body.image)];
  images = images.slice(0, 9);
  if (!text && !images.length) return fail('写点什么或者选一张图片吧');
  if (text.length > 1000) return fail('内容太长了');
  for (const img of images) if (!isValidImageData(img)) return fail('图片格式不支持或太大');
  if (images.reduce((sum, img) => sum + img.length, 0) > 1500000) return fail('一次发的图片总大小超了，少选几张吧', 413);
  const createdAt = new Date().toISOString();
  const inserted = await env.DB.prepare('INSERT INTO moments (user_id, text, image, images, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(user.id, text, images[0] || null, images.length > 1 ? JSON.stringify(images) : null, createdAt).run();
  return json({ ok: true, id: inserted.meta.last_row_id, createdAt }, 201);
}

async function momentRoute(request, env, user, path) {
  const rest = path.slice('/api/moments/'.length);
  const parts = rest.split('/');
  const momentId = Number(parts[0]);
  const action = parts[1] || '';
  if (!Number.isFinite(momentId)) return fail('动态不存在', 404);
  const moment = await env.DB.prepare('SELECT * FROM moments WHERE id = ?').bind(momentId).first();
  if (!moment) return fail('动态不存在', 404);
  const visible = Number(moment.user_id) === Number(user.id) || await env.DB.prepare('SELECT 1 AS ok FROM contacts WHERE user_id = ? AND contact_id = ?').bind(user.id, moment.user_id).first();
  if (!visible) return fail('没有权限查看这条动态', 403);

  if (request.method === 'POST' && action === 'visit') {
    if (Number(moment.user_id) !== Number(user.id)) {
      await env.DB.prepare('INSERT INTO moment_visits (moment_id, user_id, viewed_at) VALUES (?, ?, ?) ON CONFLICT(moment_id, user_id) DO UPDATE SET viewed_at = excluded.viewed_at')
        .bind(momentId, user.id, new Date().toISOString()).run();
    }
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM moment_visits WHERE moment_id = ?').bind(momentId).first();
    return json({ ok: true, visitCount: (count && count.n) || 0 });
  }

  if (request.method === 'POST' && action === 'like') {
    const existing = await env.DB.prepare('SELECT 1 AS ok FROM moment_likes WHERE moment_id = ? AND user_id = ?').bind(momentId, user.id).first();
    if (existing) {
      await env.DB.prepare('DELETE FROM moment_likes WHERE moment_id = ? AND user_id = ?').bind(momentId, user.id).run();
    } else {
      await env.DB.prepare('INSERT OR IGNORE INTO moment_likes (moment_id, user_id, created_at) VALUES (?, ?, ?)').bind(momentId, user.id, new Date().toISOString()).run();
    }
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM moment_likes WHERE moment_id = ?').bind(momentId).first();
    return json({ ok: true, liked: !existing, likeCount: (count && count.n) || 0 });
  }

  if (request.method === 'POST' && action === 'comments') {
    const body = await request.json().catch(() => ({}));
    const text = String(body.text || '').trim();
    if (!text) return fail('评论不能为空');
    if (text.length > 300) return fail('评论太长了');
    const createdAt = new Date().toISOString();
    const inserted = await env.DB.prepare('INSERT INTO moment_comments (moment_id, user_id, text, created_at) VALUES (?, ?, ?, ?)')
      .bind(momentId, user.id, text, createdAt).run();
    return json({ ok: true, comment: { id: inserted.meta.last_row_id, userId: user.id, nickname: user.nickname, avatar: user.avatar || null, text, createdAt } }, 201);
  }

  if (request.method === 'POST' && action === 'delete') {
    if (Number(moment.user_id) !== Number(user.id)) return fail('只能删除自己的动态', 403);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM moment_likes WHERE moment_id = ?').bind(momentId),
      env.DB.prepare('DELETE FROM moment_comments WHERE moment_id = ?').bind(momentId),
      env.DB.prepare('DELETE FROM moment_visits WHERE moment_id = ?').bind(momentId),
      env.DB.prepare('DELETE FROM moments WHERE id = ?').bind(momentId)
    ]);
    return json({ ok: true });
  }

  return fail('接口不存在', 404);
}

/* ------------------------------- 语音通话信令 ------------------------------- */

const SIGNAL_KINDS = new Set(['offer', 'answer', 'candidate', 'hangup', 'busy', 'ringing']);

async function sendSignal(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const toUserId = Number(body.toUserId);
  const kind = String(body.kind || '');
  const payload = body.payload === undefined || body.payload === null ? null : String(body.payload).slice(0, 20000);
  if (!Number.isFinite(toUserId) || toUserId === user.id) return fail('对方不存在');
  if (!SIGNAL_KINDS.has(kind)) return fail('信令类型不支持');

  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO call_signals (from_user_id, to_user_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(user.id, toUserId, kind, payload, createdAt),
    env.DB.prepare('DELETE FROM call_signals WHERE created_at < ?').bind(new Date(now - 120000).toISOString())
  ]);
  return json({ ok: true, createdAt });
}

async function pullSignals(env, user, url) {
  const afterId = Number(url.searchParams.get('afterId') || 0);
  const rows = await env.DB.prepare(
    'SELECT id, from_user_id, kind, payload, created_at FROM call_signals WHERE to_user_id = ? AND id > ? ORDER BY id LIMIT 50'
  ).bind(user.id, afterId).all();
  const list = rows.results || [];
  const maxId = list.length ? list[list.length - 1].id : afterId;
  const senders = await usersMap(env, list.map((row) => row.from_user_id));
  return json({
    maxId,
    signals: list.map((row) => ({
      id: row.id,
      fromUserId: row.from_user_id,
      from: senders.get(row.from_user_id) ? { id: row.from_user_id, nickname: senders.get(row.from_user_id).nickname, avatar: senders.get(row.from_user_id).avatar || null } : null,
      kind: row.kind,
      payload: row.payload,
      createdAt: row.created_at
    }))
  });
}

/* ------------------------------- 亲密关系 ------------------------------- */

const REL_TYPES = {
  lover: { label: '恋人', emoji: '❤️' },
  brother: { label: '兄弟', emoji: '🤝' },
  bestie: { label: '闺蜜', emoji: '👭' },
  buddy: { label: '基友', emoji: '🍻' },
  sworn: { label: '死党', emoji: '⚡' }
};

function relView(row, viewerId) {
  const peerId = Number(row.user_a) === Number(viewerId) ? Number(row.user_b) : Number(row.user_a);
  return {
    id: row.id,
    peerId,
    type: row.type,
    level: row.level || 1,
    points: row.points || 0,
    status: row.status,
    requesterId: row.requester_id,
    createdAt: row.created_at,
    acceptedAt: row.accepted_at || null
  };
}

async function listRelationships(env, user) {
  const rows = await env.DB.prepare(
    "SELECT * FROM relationships WHERE (user_a = ? OR user_b = ?) AND status IN ('pending', 'accepted') ORDER BY id DESC LIMIT 60"
  ).bind(user.id, user.id).all();
  return json({ relationships: (rows.results || []).map((row) => relView(row, user.id)) });
}

function relationInviteText(type) {
  const info = REL_TYPES[type] || REL_TYPES.lover;
  return `想和你成为${info.label} ${info.emoji}`;
}

async function createRelationMessage(env, fromId, toId, metaObj, text) {
  const now = new Date().toISOString();
  const meta = JSON.stringify(metaObj).slice(0, 300);
  const inserted = await env.DB.prepare(
    "INSERT INTO messages (sender_id, recipient_id, group_id, text, kind, meta, created_at) VALUES (?, ?, NULL, ?, 'relation', ?, ?)"
  ).bind(fromId, toId, text, meta, now).run();
  const row = await env.DB.prepare('SELECT * FROM messages WHERE id = ?').bind(inserted.meta.last_row_id).first();
  const senders = await usersMap(env, [fromId]);
  const message = publicMessage(row);
  const sender = senders.get(fromId);
  if (sender) message.sender = { id: sender.id, nickname: sender.nickname, username: sender.username, avatar: sender.avatar || null, frame: sender.frame || null, nameStyle: sender.name_style || null };
  return message;
}

async function inviteRelationship(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const toUserId = Number(body.toUserId);
  const type = String(body.type || '');
  if (!REL_TYPES[type]) return fail('亲密关系类型不支持');
  if (!Number.isFinite(toUserId) || toUserId === user.id) return fail('对方不存在');
  const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(toUserId).first();
  if (!target) return fail('对方不存在', 404);
  const isFriend = await env.DB.prepare('SELECT 1 AS ok FROM contacts WHERE user_id = ? AND contact_id = ?').bind(user.id, toUserId).first();
  if (!isFriend) return fail('先成为好友才能建立亲密关系');
  const lo = Math.min(user.id, toUserId);
  const hi = Math.max(user.id, toUserId);
  const existing = await env.DB.prepare(
    "SELECT * FROM relationships WHERE user_a = ? AND user_b = ? AND status IN ('pending', 'accepted') ORDER BY id DESC LIMIT 1"
  ).bind(lo, hi).first();
  const now = new Date().toISOString();
  if (existing) {
    if (existing.status === 'accepted') return fail('你们已经是' + (REL_TYPES[existing.type]?.label || '亲密') + '关系啦');
    if (Number(existing.requester_id) === Number(user.id)) return fail('邀请已经发出去了，等对方回应吧');
    // 对方之前也邀请了我：直接同意
    await env.DB.prepare("UPDATE relationships SET status = 'accepted', accepted_at = ?, updated_at = ? WHERE id = ?").bind(now, now, existing.id).run();
    const message = await createRelationMessage(env, user.id, existing.requester_id, { action: 'accepted', relationId: existing.id, type: existing.type, level: existing.level || 1 }, '同意了你的亲密关系邀请');
    const updated = await env.DB.prepare('SELECT * FROM relationships WHERE id = ?').bind(existing.id).first();
    return json({ ok: true, accepted: true, relationship: relView(updated, user.id), message });
  }
  const inserted = await env.DB.prepare(
    "INSERT INTO relationships (user_a, user_b, type, level, points, status, requester_id, created_at, updated_at) VALUES (?, ?, ?, 1, 0, 'pending', ?, ?, ?)"
  ).bind(lo, hi, type, user.id, now, now).run();
  const relId = inserted.meta.last_row_id;
  const message = await createRelationMessage(env, user.id, toUserId, { action: 'invite', relationId: relId, type, level: 1, status: 'pending' }, relationInviteText(type));
  const row = await env.DB.prepare('SELECT * FROM relationships WHERE id = ?').bind(relId).first();
  return json({ ok: true, relationship: relView(row, user.id), message }, 201);
}

async function respondRelationship(request, env, user, relId) {
  const body = await request.json().catch(() => ({}));
  const accept = body.accept === true || body.accept === 1 || body.accept === '1';
  if (!Number.isFinite(relId) || relId <= 0) return fail('邀请不存在', 404);
  const row = await env.DB.prepare('SELECT * FROM relationships WHERE id = ?').bind(relId).first();
  if (!row) return fail('这条邀请已经失效了', 404);
  if (Number(row.user_a) !== Number(user.id) && Number(row.user_b) !== Number(user.id)) return fail('这条邀请和你无关', 403);
  if (row.status !== 'pending') return fail(row.status === 'accepted' ? '你们已经建立关系啦' : '这条邀请已经处理过了', 409);
  if (Number(row.requester_id) === Number(user.id)) return fail('不能回应自己发出的邀请');
  const now = new Date().toISOString();
  const info = REL_TYPES[row.type] || { label: '亲密', emoji: '💞' };
  const message = await createRelationMessage(
    env, user.id, row.requester_id,
    { action: accept ? 'accepted' : 'rejected', relationId: relId, type: row.type, level: row.level || 1 },
    accept ? `同意了你的${info.label}邀请 ${info.emoji}` : `婉拒了你的${info.label}邀请`
  );
  if (accept) await env.DB.prepare("UPDATE relationships SET status = 'accepted', accepted_at = ?, updated_at = ? WHERE id = ?").bind(now, now, relId).run();
  else await env.DB.prepare("UPDATE relationships SET status = 'rejected', updated_at = ? WHERE id = ?").bind(now, relId).run();
  const updated = await env.DB.prepare('SELECT * FROM relationships WHERE id = ?').bind(relId).first();
  return json({ ok: true, accepted: accept, relationship: relView(updated, user.id), message });
}

async function dissolveRelationship(request, env, user, relId) {
  const row = await env.DB.prepare('SELECT * FROM relationships WHERE id = ?').bind(relId).first();
  if (!row) return fail('关系不存在', 404);
  if (Number(row.user_a) !== Number(user.id) && Number(row.user_b) !== Number(user.id)) return fail('这条关系和你无关', 403);
  await env.DB.prepare('DELETE FROM relationships WHERE id = ?').bind(relId).run();
  return json({ ok: true });
}

async function bumpRelationship(env, fromId, toId) {
  const lo = Math.min(fromId, toId);
  const hi = Math.max(fromId, toId);
  await env.DB.prepare(
    "UPDATE relationships SET points = points + 1, level = 1 + CAST((points + 1) / 100 AS INTEGER), updated_at = ? WHERE user_a = ? AND user_b = ? AND status = 'accepted'"
  ).bind(new Date().toISOString(), lo, hi).run();
}

/** 把邀请卡片上的状态换成这条亲密关系的最新状态（待回应 / 已同意 / 已拒绝 / 已解除）。 */
async function decorateRelations(env, messages) {
  const ids = [];
  for (const message of messages || []) {
    if (!message || message.kind !== 'relation' || !message.meta) continue;
    try {
      const meta = JSON.parse(message.meta);
      if (meta && Number(meta.relationId) > 0) ids.push(Number(meta.relationId));
    } catch (error) {}
  }
  const unique = Array.from(new Set(ids));
  if (!unique.length) return messages;
  const placeholders = unique.map(() => '?').join(',');
  const rows = await env.DB.prepare('SELECT id, status, level, type FROM relationships WHERE id IN (' + placeholders + ')').bind(...unique).all();
  const map = new Map((rows.results || []).map((row) => [Number(row.id), row]));
  for (const message of messages || []) {
    if (!message || message.kind !== 'relation' || !message.meta) continue;
    try {
      const meta = JSON.parse(message.meta);
      const row = map.get(Number(meta.relationId));
      if (meta.action === 'invite') {
        meta.status = row ? row.status : 'expired';
        if (row) { meta.level = row.level || 1; meta.type = row.type || meta.type; }
      }
      message.meta = JSON.stringify(meta);
    } catch (error) {}
  }
  return messages;
}

/* ------------------------------- 消息 ------------------------------- */


async function messageRoute(request, env, user, path) {
  const rest = path.slice('/api/messages/'.length);
  if (rest.endsWith('/recall') && request.method === 'POST') {
    const messageId = Number(rest.slice(0, -'/recall'.length));
    if (!Number.isFinite(messageId)) return fail('消息不存在', 404);
    const row = await env.DB.prepare('SELECT * FROM messages WHERE id = ?').bind(messageId).first();
    if (!row) return fail('消息不存在', 404);
    if (Number(row.sender_id) !== user.id) return fail('只能撤回自己发的消息', 403);
    if (row.recalled_at) return json({ ok: true, id: messageId, recalledAt: row.recalled_at });
    const age = Date.now() - new Date(row.created_at).getTime();
    if (age > CONFIG.RECALL_WINDOW_MS) return fail('超过 2 分钟了，撤不回来了');
    const recalledAt = new Date().toISOString();
    await env.DB.prepare('UPDATE messages SET recalled_at = ? WHERE id = ? AND recalled_at IS NULL').bind(recalledAt, messageId).run();
    return json({ ok: true, id: messageId, recalledAt });
  }
  if (rest.endsWith('/burn') && request.method === 'POST') {
    const messageId = Number(rest.slice(0, -'/burn'.length));
    if (!Number.isFinite(messageId)) return fail('消息不存在', 404);
    const row = await env.DB.prepare('SELECT * FROM messages WHERE id = ?').bind(messageId).first();
    if (!row) return fail('消息不存在', 404);
    if (!row.burn) return fail('这不是一条悄悄话');
    if (Number(row.recipient_id) !== Number(user.id)) return fail('只有收到悄悄话的人看过后才能销毁', 403);
    if (row.burned_at) return json({ ok: true, burnedAt: row.burned_at, id: messageId });
    const burnedAt = new Date().toISOString();
    await env.DB.prepare("UPDATE messages SET burned_at = ?, recalled_at = ?, text = '', image = NULL, voice = NULL WHERE id = ?").bind(burnedAt, burnedAt, messageId).run();
    return json({ ok: true, burnedAt, id: messageId });
  }
  if (rest.endsWith('/read') && request.method === 'POST') {
    const peerId = Number(rest.slice(0, -'/read'.length));
    if (!Number.isFinite(peerId)) return fail('用户不存在', 404);
    const readAt = new Date().toISOString();
    await env.DB.prepare(
      'UPDATE messages SET read_at = ? WHERE recipient_id = ? AND sender_id = ? AND read_at IS NULL'
    ).bind(readAt, user.id, peerId).run();
    return json({ ok: true, readAt });
  }
  if (request.method === 'GET') {
    const peerId = Number(rest.split('?')[0]);
    const peer = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(peerId).first();
    if (!peer) return fail('用户不存在', 404);
    const nowIso = new Date().toISOString();
    const query = new URL(request.url).searchParams;
    const beforeId = Math.max(0, Math.round(Number(query.get('before')) || 0));
    const limit = Math.max(1, Math.min(100, Math.round(Number(query.get('limit')) || 100)));
    const rows = await env.DB.prepare(
      beforeId
        ? 'SELECT * FROM ( SELECT * FROM messages WHERE ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?)) AND (deliver_at IS NULL OR deliver_at <= ? OR sender_id = ?) AND id < ? ORDER BY id DESC LIMIT ? ) ORDER BY id ASC'
        : 'SELECT * FROM ( SELECT * FROM messages WHERE ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?)) AND (deliver_at IS NULL OR deliver_at <= ? OR sender_id = ?) ORDER BY id DESC LIMIT ? ) ORDER BY id ASC'
    ).bind(...(beforeId ? [user.id, peerId, peerId, user.id, nowIso, user.id, beforeId, limit + 1] : [user.id, peerId, peerId, user.id, nowIso, user.id, limit + 1])).all();
    const fetched = rows.results || [];
    const hasMore = fetched.length > limit;
    const list = hasMore ? fetched.slice(fetched.length - limit) : fetched;
    const contactRow = await env.DB.prepare('SELECT remark FROM contacts WHERE user_id = ? AND contact_id = ?').bind(user.id, peerId).first();
    const chatMessages = await attachReplies(env, list.map((row) => decorateForViewer(row, publicMessage(row), user.id)));
    await decorateRelations(env, chatMessages);
    return json({ peer: { ...publicUser(peer), remark: (contactRow && contactRow.remark) || null }, messages: chatMessages, hasMore, oldestId: list.length ? list[0].id : 0 });
  }
  return fail('接口不存在', 404);
}


async function sendMessage(request, env, user, ctx) {
  const body = await request.json().catch(() => ({}));
  const toUserId = Number(body.toUserId);
  const groupId = Number(body.groupId);
  const text = String(body.text || '').trim();
  const image = body.image ? String(body.image) : '';
  const media = body.media ? String(body.media) : '';
  const clientId = body.clientId ? String(body.clientId).slice(0, 80) : null;
  const rawReply = Number(body.replyToId);
  const replyToId = Number.isFinite(rawReply) && rawReply > 0 ? rawReply : null;
  const kindRaw = String(body.kind || 'text');
  const kind = ['text', 'voice', 'sticker', 'pat', 'game_invite', 'pet_invite', 'call', 'video', 'file', 'location', 'edit'].includes(kindRaw) ? kindRaw : 'text';
  const voice = body.voice ? String(body.voice) : '';
  const voiceDur = Math.max(0, Math.min(120, Math.round(Number(body.voiceDur) || 0)));
  const burn = (body.burn === true || body.burn === 1 || body.burn === '1') ? 1 : 0;
  const e2eeRequested = (body.e2ee === true || body.e2ee === 1 || body.e2ee === '1');
  let meta = body.meta ? String(body.meta).slice(0, kind === 'text' ? 4000 : 300) : null;
  let deliverAt = null;
  if (body.deliverAt) {
    const t = new Date(body.deliverAt).getTime();
    if (!Number.isFinite(t)) return fail('送达时间不正确');
    if (t > Date.now() + 366 * 24 * 3600 * 1000) return fail('时光胶囊最多只能定一年以内');
    deliverAt = new Date(t).toISOString();
  }
  const isGroup = Number.isFinite(groupId) && groupId > 0;

  if (replyToId) {
    const target = await env.DB.prepare('SELECT * FROM messages WHERE id = ?').bind(replyToId).first();
    if (!target) return fail('引用的消息不存在', 404);
    const sameGroup = isGroup && Number(target.group_id) === groupId;
    const samePeer = !isGroup && ((Number(target.sender_id) === user.id && Number(target.recipient_id) === toUserId)
      || (Number(target.recipient_id) === user.id && Number(target.sender_id) === toUserId));
    if (!sameGroup && !samePeer) return fail('只能引用当前会话里的消息');
  }

  if (e2eeRequested) {
    if (!['text', 'voice', 'video', 'file', 'location', 'edit'].includes(kind)) return fail('端到端加密目前只支持文字、图片、语音、视频、文件、位置和编辑消息');
    const mark = isGroup ? 'g' : 'e';
    const x3 = !isGroup;
    if (text && !(new RegExp('^' + mark + '1:[A-Za-z0-9+/=]{20,6000}$')).test(text) && !(x3 && /^x1:[A-Za-z0-9_-]{60,2600}\.[A-Za-z0-9_-]{20,12000}$/.test(text))) return fail('加密消息格式不正确');
    if (image && !(new RegExp('^' + mark + '2:[A-Za-z0-9+/=]{20,900000}$')).test(image) && !(x3 && /^x2:[A-Za-z0-9_-]{60,2600}\.[A-Za-z0-9_-]{20,900000}$/.test(image))) return fail('加密图片格式不正确');
    if (kind === 'voice' && !(new RegExp('^' + mark + '2:[A-Za-z0-9+/=]{20,900000}$')).test(voice) && !(x3 && /^x2:[A-Za-z0-9_-]{60,2600}\.[A-Za-z0-9_-]{20,900000}$/.test(voice))) return fail('加密语音格式不正确');
    if (media && !(new RegExp('^' + mark + '2:[A-Za-z0-9+/=]{20,900000}$')).test(media) && !(x3 && /^x2:[A-Za-z0-9_-]{60,2600}\.[A-Za-z0-9_-]{20,900000}$/.test(media))) return fail('加密文件格式不正确');
    if (!text && !image && !voice && !media) return fail('消息内容不能为空');
  }
  if (text.length > (e2eeRequested ? 12000 : 2000)) return fail('消息太长了');
  if (kind === 'voice' && e2eeRequested) {
    if (!voice) return fail('语音内容为空');
    if (!voiceDur) return fail('语音时长不正确');
  } else if (kind === 'voice') {
    if (!voice) return fail('语音内容为空');
    if (voice.length > 420000) return fail('语音太长了，请缩短一点', 413);
    if (!/^data:audio\/(webm|ogg|mp4|mpeg|aac|wav|3gpp|mp3);base64,[A-Za-z0-9+/=]+$/.test(voice)) return fail('语音格式不支持');
    if (!voiceDur) return fail('语音时长不正确');
  } else if (kind === 'sticker') {
    if (!meta || !/^[A-Za-z0-9_-]{1,60}$/.test(meta)) return fail('贴纸编号不正确');
  } else if (kind === 'game_invite' || kind === 'pet_invite') {
    if (isGroup) return fail('邀请只能发给好友哦');
    let parsed = null;
    try { parsed = JSON.parse(meta || '{}'); } catch (error) { return fail('邀请内容不正确'); }
    if (kind === 'game_invite' && !['gomoku', 'draw'].includes(parsed.game)) return fail('小游戏不存在');
    if (kind === 'pet_invite') parsed = {};
    const isFriend = await env.DB.prepare('SELECT 1 AS ok FROM contacts WHERE user_id = ? AND contact_id = ?').bind(user.id, toUserId).first();
    if (!isFriend) return fail('先成为好友才能发起邀请');
    meta = JSON.stringify(parsed).slice(0, 300);
  } else if (kind === 'call') {
    if (isGroup) return fail('通话记录只支持好友私聊');
    if (!text) return fail('通话内容不能为空');
    let parsed = null;
    try { parsed = JSON.parse(meta || '{}'); } catch (error) { parsed = {}; }
    meta = JSON.stringify({
      video: Boolean(parsed && parsed.video),
      duration: Math.max(0, Math.min(86400, Number(parsed && parsed.duration) || 0)),
      missed: Boolean(parsed && parsed.missed)
    });
  } else if ((kind === 'video' || kind === 'file') && !e2eeRequested) {
    if (!media) return fail('内容不能为空');
    if (media.length > 900000) return fail('文件太大，服务器放不下', 413);
    if (!/^data:[a-z0-9.+\/-]+;base64,[A-Za-z0-9+/=]+$/i.test(media)) return fail('文件格式不支持');
  } else if (kind === 'location') {
    let parsed = null;
    try { parsed = JSON.parse(meta || '{}'); } catch (error) { return fail('位置信息不正确'); }
    if (parsed && parsed.v === 2) {
      // 4.16.0：坐标、精度、标签全部端到端加密塞在 media 里，服务端只留一条“这是位置消息”的标记
      if (!e2eeRequested || !media) return fail('位置消息需要加密后发送');
      const live = Boolean(parsed && parsed.live);
      if (live) {
        if (!/^[A-Za-z0-9_-]{6,60}$/.test(String(parsed.session || ''))) return fail('共享位置编号不正确');
        meta = JSON.stringify({ v: 2, live: 1, session: String(parsed.session) }).slice(0, 300);
      } else {
        meta = JSON.stringify({ v: 2 }).slice(0, 300);
      }
    } else if (parsed && parsed.live) {
      if (!/^[A-Za-z0-9_-]{6,60}$/.test(String(parsed.session || ''))) return fail('共享位置编号不正确');
      meta = JSON.stringify({ live: 1, session: String(parsed.session), lat: Number(parsed.lat) || 0, lng: Number(parsed.lng) || 0, acc: Math.round(Number(parsed.acc) || 0), at: Number(parsed.at) || Date.now() }).slice(0, 300);
    } else {
      const lat = Number(parsed && parsed.lat);
      const lng = Number(parsed && parsed.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return fail('位置信息不正确');
      meta = JSON.stringify({ lat, lng, acc: Math.round(Number(parsed.acc) || 0), label: String(parsed.label || '我的位置').slice(0, 40), at: Number(parsed.at) || Date.now() }).slice(0, 300);
    }
  } else if (kind === 'edit') {
    if (!e2eeRequested || !text) return fail('编辑内容不能为空');
    let parsed = null;
    try { parsed = JSON.parse(meta || '{}'); } catch (error) { return fail('编辑的信息不正确'); }
    const editOf = Number(parsed && parsed.editOf);
    if (!Number.isFinite(editOf) || editOf <= 0) return fail('编辑的信息不正确');
    const target = await env.DB.prepare('SELECT * FROM messages WHERE id = ?').bind(editOf).first();
    if (!target || Number(target.sender_id) !== Number(user.id) || target.recalled_at) return fail('只能编辑自己发出的消息', 403);
    if (isGroup && Number(target.group_id) !== groupId) return fail('只能编辑当前会话里的消息');
    if (!isGroup && (target.group_id || Number(target.recipient_id) !== toUserId || Number(target.sender_id) !== user.id)) return fail('只能编辑当前会话里的消息');
    if (!['text', 'location'].includes(target.kind || 'text')) return fail('这类消息不支持编辑');
    meta = JSON.stringify({ editOf }).slice(0, 300);
  } else if (kind === 'text') {
    if (!text && !image) return fail('消息内容不能为空');
    if (image && !e2eeRequested) {
      if (image.length > 700000) return fail('图片太大，请换一张小一点的', 413);
      if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(image)) return fail('只支持常见图片格式');
    }
  }

  if (clientId) {
    const existing = await env.DB.prepare('SELECT * FROM messages WHERE sender_id = ? AND client_id = ?')
      .bind(user.id, clientId).first();
    if (existing) return json({ ok: true, message: decorateForViewer(existing, publicMessage(existing), user.id) });
  }

  const createdAt = new Date().toISOString();
  const finalText = (kind === 'text' || kind === 'call' || kind === 'edit') ? text : (kind === 'voice' ? text : (kind === 'pat' ? '拍了拍' : (kind === 'game_invite' ? (meta && meta.includes('draw') ? '邀请你一起玩你画我猜' : '邀请你一起玩五子棋') : (kind === 'video' ? '[视频]' : (kind === 'file' ? '[文件]' : (kind === 'location' ? '[位置]' : ''))))));
  const finalImage = kind === 'text' ? (image || null) : null;
  const finalMedia = (kind === 'video' || kind === 'file' || kind === 'location') ? (media || null) : null;
  const finalVoice = kind === 'voice' ? voice : null;
  const finalVoiceDur = kind === 'voice' ? voiceDur : null;
  const finalBurn = kind === 'text' && !isGroup ? burn : 0;
  const finalE2ee = e2eeRequested ? 1 : 0;
  const finalDeliver = deliverAt && !finalBurn ? deliverAt : null;
  const columns = 'sender_id, recipient_id, group_id, text, image, media, voice, voice_dur, kind, burn, deliver_at, meta, client_id, created_at, reply_to_id, e2ee';

  if (isGroup) {
    if (!(await isMember(env, groupId, user.id))) return fail('你不在这个群聊里', 403);
    const muted = await env.DB.prepare('SELECT muted_until FROM group_members WHERE group_id = ? AND user_id = ?').bind(groupId, user.id).first();
    if (muted && muted.muted_until && Date.parse(muted.muted_until) > Date.now()) return fail('你已被禁言，暂时不能发言');
    const inserted = await env.DB.prepare('INSERT INTO messages (' + columns + ') VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(user.id, groupId, finalText, finalImage, finalMedia, finalVoice, finalVoiceDur, kind, 0, finalDeliver, meta, clientId, createdAt, replyToId, finalE2ee).run();
    const saved = await env.DB.prepare('SELECT * FROM messages WHERE id = ?').bind(inserted.meta.last_row_id).first();
    const users = await usersMap(env, [user.id]);
    const [message] = await attachReplies(env, [decorateForViewer(saved, publicGroupMessage(saved, users), user.id)]);
    return json({ ok: true, message });
  }

  if (!Number.isFinite(toUserId)) return fail('收信人不存在');
  const peer = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(toUserId).first();
  if (!peer) return fail('收信人不存在', 404);
  const friendRow = await env.DB.prepare('SELECT 1 AS ok FROM contacts WHERE user_id = ? AND contact_id = ?').bind(user.id, toUserId).first();
  if (!friendRow) return fail('你们还不是好友，先发送好友申请吧', 403);

  const inserted = await env.DB.prepare('INSERT INTO messages (' + columns + ') VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(user.id, toUserId, finalText, finalImage, finalMedia, finalVoice, finalVoiceDur, kind, finalBurn, finalDeliver, meta, clientId, createdAt, replyToId, finalE2ee).run();
  const saved = await env.DB.prepare('SELECT * FROM messages WHERE id = ?').bind(inserted.meta.last_row_id).first();
  const [message] = await attachReplies(env, [decorateForViewer(saved, publicMessage(saved), user.id)]);
  if (kind !== 'game_invite' && kind !== 'pet_invite') await bumpRelationship(env, user.id, toUserId).catch(() => {});
  // 发给「星星助手」的私信：立刻唤醒机器人 Worker，让它几秒内回复（不阻塞本次响应）
  if (CONFIG.BOT_USER_ID && Number(CONFIG.BOT_USER_ID) === Number(toUserId) && CONFIG.BOT_KICK_URL) {
    try {
      const kick = fetch(CONFIG.BOT_KICK_URL + '?k=' + encodeURIComponent(CONFIG.BOT_KICK_SECRET || ''), { method: 'POST' }).then((r) => r.text()).catch(() => '');
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(kick); else await kick;
    } catch (error) {}
  }
  return json({ ok: true, message });
}

async function typing(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const toUserId = Number(body.toUserId);
  if (!Number.isFinite(toUserId)) return fail('收信人不存在');
  if (body.isTyping) {
    await env.DB.prepare(
      'INSERT INTO typing (user_id, peer_id, at) VALUES (?, ?, ?) ON CONFLICT(user_id, peer_id) DO UPDATE SET at = excluded.at'
    ).bind(user.id, toUserId, new Date().toISOString()).run();
  } else {
    await env.DB.prepare('DELETE FROM typing WHERE user_id = ? AND peer_id = ?').bind(user.id, toUserId).run();
  }
  return json({ ok: true });
}

/* ------------------------------ 定时同步 ------------------------------ */



/** 最小留存：过期的已读消息、通话信令、正在输入状态定时清掉，服务端不长期攒数据。 */
async function purgeExpired(env) {
  try {
    const now = Date.now();
    const last = await getSetting(env, 'last_purge', '');
    if (last && now - Date.parse(last) < CONFIG.PURGE_INTERVAL_MS) return;
    await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .bind('last_purge', new Date(now).toISOString()).run();
    const msgBefore = new Date(now - CONFIG.MESSAGE_TTL_DAYS * 86400000).toISOString();
    const callBefore = new Date(now - 86400000).toISOString();
    const typingBefore = new Date(now - 5 * 60000).toISOString();
    await env.DB.prepare('DELETE FROM messages WHERE read_at IS NOT NULL AND read_at < ?').bind(msgBefore).run();
    await env.DB.prepare('DELETE FROM call_signals WHERE created_at < ?').bind(callBefore).run();
    await env.DB.prepare('DELETE FROM typing WHERE at < ?').bind(typingBefore).run();
    await env.DB.prepare('DELETE FROM presence WHERE last_seen < ?').bind(new Date(now - 7 * 86400000).toISOString()).run();
  } catch (error) {}
}

/** 最近一条更新推送：20 秒内存缓存，免得每次轮询都查库。 */
let pushCache = { at: 0, value: null };
async function latestPush(env) {
  if (Date.now() - pushCache.at < 20000) return pushCache.value;
  let value = null;
  try {
    const row = await env.DB.prepare('SELECT id, version_code, text, created_at FROM app_push ORDER BY id DESC LIMIT 1').first();
    if (row) value = { id: row.id, versionCode: row.version_code, text: row.text, at: row.created_at };
  } catch (error) {}
  pushCache = { at: Date.now(), value };
  return value;
}

let pushServerCache = { at: 0, value: null };
async function latestServerPush(env) {
  if (Date.now() - pushServerCache.at < 20000) return pushServerCache.value;
  let value = null;
  try {
    const row = await env.DB.prepare('SELECT id, version_code, text, created_at FROM server_push ORDER BY id DESC LIMIT 1').first();
    if (row) value = { id: row.id, versionCode: row.version_code, text: row.text, at: row.created_at };
  } catch (error) {}
  pushServerCache = { at: Date.now(), value };
  return value;
}

async function sync(request, env, user, url) {
  const afterId = Number(url.searchParams.get('afterId') || 0);
  const now = Date.now();
  await purgeExpired(env);
  const nowIso = new Date(now).toISOString();

  const presenceRows = await env.DB.prepare('SELECT user_id FROM presence WHERE last_seen > ?')
    .bind(new Date(now - CONFIG.ONLINE_WINDOW_MS).toISOString()).all();
  const userIds = markAlwaysOnline((presenceRows.results || []).map((row) => row.user_id));

  const typingRows = await env.DB.prepare('SELECT user_id FROM typing WHERE peer_id = ? AND at > ?')
    .bind(user.id, new Date(now - CONFIG.TYPING_WINDOW_MS).toISOString()).all();
  const typingUsers = (typingRows.results || []).map((row) => ({ senderId: row.user_id }));

  const list = [];
  let maxId = afterId;
  if (url.searchParams.get('init') === '1') {
    const row = await env.DB.prepare('SELECT MAX(id) AS m FROM messages').first();
    maxId = (row && row.m) || 0;
  } else if (afterId >= 0) {
    const rows = await env.DB.prepare(
      'SELECT * FROM messages WHERE id > ? AND (deliver_at IS NULL OR deliver_at <= ? OR sender_id = ?) AND (sender_id = ? OR recipient_id = ? OR group_id IN (SELECT group_id FROM group_members WHERE user_id = ?)) ORDER BY id LIMIT 50'
    ).bind(afterId, nowIso, user.id, user.id, user.id, user.id).all();
    list.push(...(rows.results || []));
  }

  // 时光胶囊：到点送达的是旧消息（id 可能小于 afterId），按 deliver_at 时间回放
  const capsuleSince = url.searchParams.get('capsuleSince') || '';
  let dueList = [];
  if (capsuleSince) {
    const due = await env.DB.prepare(
      'SELECT * FROM messages WHERE deliver_at IS NOT NULL AND deliver_at <= ? AND deliver_at > ? AND sender_id != ? AND (recipient_id = ? OR group_id IN (SELECT group_id FROM group_members WHERE user_id = ?)) ORDER BY deliver_at LIMIT 30'
    ).bind(nowIso, capsuleSince, user.id, user.id, user.id).all();
    dueList = due.results || [];
  }

  const allRows = list.concat(dueList);
  const senders = await usersMap(env, allRows.map((row) => row.sender_id));
  const remarkRows = await env.DB.prepare('SELECT contact_id, remark FROM contacts WHERE user_id = ?').bind(user.id).all();
  const remarkMap = new Map((remarkRows.results || []).map((row) => [Number(row.contact_id), row.remark]));
  const serialize = (row) => {
    const message = row.group_id ? publicGroupMessage(row, senders) : publicMessage(row);
    if (!message.sender) {
      const sender = senders.get(row.sender_id);
      if (sender) message.sender = { id: sender.id, nickname: sender.nickname, username: sender.username, avatar: sender.avatar || null, frame: sender.frame || null, nameStyle: sender.name_style || null, remark: remarkMap.get(Number(sender.id)) || null };
    }
    return decorateForViewer(row, message, user.id);
  };
  const messages = await attachReplies(env, list.map(serialize));
  const delivered = await attachReplies(env, dueList.map(serialize));
  await decorateRelations(env, messages.concat(delivered));
  if (messages.length) maxId = messages[messages.length - 1].id;

  const readRows = await env.DB.prepare(
    'SELECT recipient_id AS peer, MAX(read_at) AS read_at FROM messages WHERE sender_id = ? AND read_at IS NOT NULL GROUP BY recipient_id'
  ).bind(user.id).all();

  const recallSince = url.searchParams.get('recallSince') || '';
  let recalls = [];
  if (recallSince) {
    const recallRows = await env.DB.prepare(
      'SELECT id, sender_id, recipient_id, group_id, recalled_at, burned_at FROM messages WHERE recalled_at IS NOT NULL AND recalled_at > ? AND (sender_id = ? OR recipient_id = ? OR group_id IN (SELECT group_id FROM group_members WHERE user_id = ?)) ORDER BY recalled_at LIMIT 50'
    ).bind(recallSince, user.id, user.id, user.id).all();
    recalls = (recallRows.results || []).map((row) => ({ id: row.id, senderId: row.sender_id, recipientId: row.recipient_id, groupId: row.group_id || null, recalledAt: row.recalled_at, burned: Boolean(row.burned_at) }));
  }

  const signalAfter = Number(url.searchParams.get('signalAfter') || 0);
  const signalRows = await env.DB.prepare(
    'SELECT id, from_user_id, kind, payload, created_at FROM call_signals WHERE to_user_id = ? AND id > ? ORDER BY id LIMIT 20'
  ).bind(user.id, signalAfter).all();
  const signalList = signalRows.results || [];
  const senderMap = await usersMap(env, signalList.map((row) => row.from_user_id));
  const annRow = await env.DB.prepare('SELECT id, text, created_at FROM announcements ORDER BY id DESC LIMIT 1').first();
  const relRows = await env.DB.prepare(
    "SELECT * FROM relationships WHERE (user_a = ? OR user_b = ?) AND status IN ('pending', 'accepted') ORDER BY id DESC LIMIT 40"
  ).bind(user.id, user.id).all();
  const frIn = await env.DB.prepare("SELECT fr.id, fr.from_user_id, fr.message, fr.created_at FROM friend_requests fr WHERE fr.to_user_id = ? AND fr.status = 'pending' ORDER BY fr.id DESC LIMIT 20").bind(user.id).all();
  const frOut = await env.DB.prepare("SELECT fr.id, fr.to_user_id, fr.message, fr.created_at FROM friend_requests fr WHERE fr.from_user_id = ? AND fr.status = 'pending' ORDER BY fr.id DESC LIMIT 20").bind(user.id).all();
  const frIds = (frIn.results || []).map((row) => row.from_user_id).concat((frOut.results || []).map((row) => row.to_user_id));
  const frUsers = await usersMap(env, frIds);
  const gardenRows = await env.DB.prepare(
    'SELECT m.id, m.user_id FROM moments m WHERE m.user_id = ? OR m.user_id IN (SELECT contact_id FROM contacts WHERE user_id = ?) ORDER BY m.id DESC LIMIT 80'
  ).bind(user.id, user.id).all();

  const shotIn = await env.DB.prepare("SELECT sr.id, sr.from_id, sr.created_at, u.nickname FROM shot_requests sr JOIN users u ON u.id = sr.from_id WHERE sr.to_id = ? AND sr.status = 'pending' ORDER BY sr.id DESC LIMIT 5").bind(user.id).all();
  const shotOut = await env.DB.prepare("SELECT id, approved_until FROM shot_requests WHERE from_id = ? AND status = 'approved' AND approved_until > ? ORDER BY id DESC LIMIT 5").bind(user.id, nowIso).all();

  return json({
    serverTime: nowIso,
    isAdmin: await isAdmin(env, user),
    shotIncoming: (shotIn.results || []).map((row) => ({ id: row.id, fromId: row.from_id, name: row.nickname || '', createdAt: row.created_at })),
    shotApproved: (shotOut.results || []).map((row) => ({ id: row.id, until: row.approved_until })),
    maxId,
    presence: { userIds },
    typing: typingUsers,
    messages,
    delivered,
    recalls,
    reads: (readRows.results || []).map((row) => ({ peerId: row.peer, readAt: row.read_at })),
    signalMax: signalList.length ? signalList[signalList.length - 1].id : signalAfter,
    signals: signalList.map((row) => ({ id: row.id, fromUserId: row.from_user_id, from: senderMap.get(row.from_user_id) || null, kind: row.kind, payload: row.payload, createdAt: row.created_at })),
    announcement: annRow ? { id: annRow.id, text: annRow.text, createdAt: annRow.created_at } : null,
    relationships: (relRows.results || []).map((row) => relView(row, user.id)),
    friendRequests: {
      incoming: (frIn.results || []).map((row) => ({ id: row.id, message: row.message || '', createdAt: row.created_at, user: frUsers.get(Number(row.from_user_id)) ? publicUser(frUsers.get(Number(row.from_user_id))) : null })),
      outgoing: (frOut.results || []).map((row) => ({ id: row.id, message: row.message || '', createdAt: row.created_at, user: frUsers.get(Number(row.to_user_id)) ? publicUser(frUsers.get(Number(row.to_user_id))) : null }))
    },
    gardenIds: (gardenRows.results || []).map((row) => ({ id: row.id, userId: row.user_id })),
    push: await latestPush(env)
  });
}

/**
 * 4.17：实时唤醒流（SSE）。
 * 短连接不停轮询 D1 太费请求；这里在一个 Worker 请求里挂最多约 12 秒，每 0.8 秒轻量查一次有没有新消息/来电，
 * 有就立刻推一条 wake 给客户端，客户端收到后再走原来的 /api/sync 拉全量。免费套餐也能用。
 */
async function streamSync(request, env, user, url) {
  const afterId = Math.max(0, Number(url.searchParams.get('afterId') || 0));
  const signalAfter = Math.max(0, Number(url.searchParams.get('signalAfter') || 0));
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const send = (text) => { if (closed) return; try { controller.enqueue(encoder.encode(text)); } catch (error) { closed = true; } };
      try { request.signal.addEventListener('abort', () => { closed = true; }); } catch (error) {}
      send('retry: 3000\n\n');
      const started = Date.now();
      try {
        for (let round = 0; round < 14 && !closed && Date.now() - started < 20000; round++) {
          const msgRow = await env.DB.prepare(
            'SELECT MAX(id) AS m FROM messages WHERE id > ? AND (sender_id = ? OR recipient_id = ? OR group_id IN (SELECT group_id FROM group_members WHERE user_id = ?))'
          ).bind(afterId, user.id, user.id, user.id).first().catch(() => null);
          const sigRow = await env.DB.prepare('SELECT MAX(id) AS m FROM call_signals WHERE to_user_id = ?').bind(user.id).first().catch(() => null);
          const newMsg = msgRow && Number(msgRow.m) > afterId ? Number(msgRow.m) : 0;
          const newSig = sigRow && Number(sigRow.m) > signalAfter ? Number(sigRow.m) : 0;
          if (newMsg || newSig) {
            send('event: wake\ndata: ' + JSON.stringify({ message: newMsg, signal: newSig }) + '\n\n');
            closed = true;
            try { controller.close(); } catch (error) {}
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 800));
        }
      } catch (error) {}
      send('event: timeout\ndata: {}\n\n');
      closed = true;
      try { controller.close(); } catch (error) {}
    }
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no'
    }
  });
}

async function onlineUserIds(env) {
  const rows = await env.DB.prepare('SELECT user_id FROM presence WHERE last_seen > ?')
    .bind(new Date(Date.now() - CONFIG.ONLINE_WINDOW_MS).toISOString()).all();
  return markAlwaysOnline((rows.results || []).map((row) => row.user_id));
}

/** 机器人号（星星助手）恒定在线：不吃 presence 的 30 秒心跳窗口。 */
function markAlwaysOnline(ids) {
  const bot = Number(CONFIG.BOT_USER_ID || 0);
  if (bot > 0 && Array.isArray(ids) && !ids.includes(bot)) ids.push(bot);
  return ids;
}

/* ============================ 2.8.0 新增能力 ============================ */

async function getSetting(env, key, fallback) {
  try {
    const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
    return row ? row.value : fallback;
  } catch (error) {
    return fallback;
  }
}

async function isAdmin(env, user) {
  const row = await env.DB.prepare('SELECT MIN(id) AS m FROM users').first();
  return Number(row && row.m) === Number(user.id);
}

async function listAnnouncements(env) {
  const rows = await env.DB.prepare('SELECT id, text, created_at FROM announcements ORDER BY id DESC LIMIT 20').all();
  return json({ announcements: (rows.results || []).map((row) => ({ id: row.id, text: row.text, createdAt: row.created_at })) });
}

async function searchMessages(env, user, url) {
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) return fail('请输入要搜索的内容');
  if (q.length > 50) return fail('搜索内容太长了');
  const like = '%' + q.replace(/[%_]/g, '') + '%';
  const nowIso = new Date().toISOString();
  const rows = await env.DB.prepare(
    'SELECT m.id, m.sender_id, m.recipient_id, m.group_id, m.text, m.image, m.voice, m.kind, m.created_at, u.nickname AS sender_name FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.recalled_at IS NULL AND (m.deliver_at IS NULL OR m.deliver_at <= ?) AND m.text LIKE ? AND (m.sender_id = ? OR m.recipient_id = ? OR m.group_id IN (SELECT group_id FROM group_members WHERE user_id = ?)) ORDER BY m.id DESC LIMIT 60'
  ).bind(nowIso, like, user.id, user.id, user.id).all();
  return json({
    results: (rows.results || []).map((row) => ({
      id: row.id,
      senderId: row.sender_id,
      senderName: row.sender_name,
      peerId: row.group_id ? null : (Number(row.sender_id) === Number(user.id) ? row.recipient_id : row.sender_id),
      groupId: row.group_id || null,
      kind: row.kind || 'text',
      text: row.text || '',
      hasImage: Boolean(row.image),
      hasVoice: Boolean(row.voice),
      createdAt: row.created_at
    }))
  });
}

/* ---------------- 心情签到 ---------------- */

const MOOD_KEYS = ['happy', 'calm', 'love', 'excited', 'tired', 'sad', 'angry'];

function cnDay(offsetDays = 0) {
  const d = new Date(Date.now() + 8 * 3600000 + offsetDays * 86400000);
  return d.toISOString().slice(0, 10);
}

async function listMoods(env, user) {
  const since = cnDay(-60);
  const mine = await env.DB.prepare('SELECT day, mood, note, created_at FROM moods WHERE user_id = ? AND day >= ? ORDER BY day DESC').bind(user.id, since).all();
  const today = await env.DB.prepare('SELECT md.user_id, md.mood, md.note, u.nickname, u.avatar FROM moods md JOIN users u ON u.id = md.user_id WHERE md.day = ? AND (md.user_id = ? OR md.user_id IN (SELECT contact_id FROM contacts WHERE user_id = ?))').bind(cnDay(), user.id, user.id).all();
  return json({
    moods: (mine.results || []).map((row) => ({ day: row.day, mood: row.mood, note: row.note || '', createdAt: row.created_at })),
    today: (today.results || []).map((row) => ({ userId: row.user_id, mood: row.mood, note: row.note || '', nickname: row.nickname, avatar: row.avatar || null }))
  });
}

async function saveMood(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const mood = String(body.mood || '');
  const note = String(body.note || '').trim().slice(0, 100);
  if (!MOOD_KEYS.includes(mood)) return fail('请选择一个心情');
  const day = cnDay();
  const nowIso = new Date().toISOString();
  await env.DB.prepare('INSERT INTO moods (user_id, day, mood, note, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, day) DO UPDATE SET mood = excluded.mood, note = excluded.note, created_at = excluded.created_at')
    .bind(user.id, day, mood, note, nowIso).run();
  return json({ ok: true, day, mood, note });
}

/* ---------------- 等级 / 勋章 / 好友主页 ---------------- */

function levelInfo(exp) {
  const e = Math.max(0, Math.floor(exp || 0));
  let level = 1;
  while (e >= 60 * level * level) level += 1;
  const cur = 60 * (level - 1) * (level - 1);
  const next = 60 * level * level;
  return { level, exp: e, cur, next, progress: next > cur ? Math.min(100, Math.round(((e - cur) / (next - cur)) * 100)) : 100 };
}

function levelTitle(level) {
  if (level >= 10) return '星耀大使';
  if (level >= 7) return '星河行者';
  if (level >= 5) return '星语者';
  if (level >= 3) return '星际旅人';
  return '星尘新人';
}

function petLevel(exp) {
  const e = Math.max(0, Math.floor(exp || 0));
  let level = 1;
  while (e >= level * 40) level += 1;
  const cur = (level - 1) * 40;
  const next = level * 40;
  return { level, cur, next, progress: next > cur ? Math.round(((e - cur) / (next - cur)) * 100) : 100 };
}

async function gatherStats(env, user) {
  const one = async (sql, ...binds) => { const row = await env.DB.prepare(sql).bind(...binds).first(); return (row && (row.n || 0)) || 0; };
  const sent = await one('SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? AND recalled_at IS NULL', user.id);
  const received = await one('SELECT COUNT(*) AS n FROM messages WHERE recipient_id = ? AND recalled_at IS NULL', user.id);
  const activeDays = await one('SELECT COUNT(DISTINCT substr(created_at, 1, 10)) AS n FROM messages WHERE sender_id = ?', user.id);
  const moments = await one('SELECT COUNT(*) AS n FROM moments WHERE user_id = ?', user.id);
  const likes = await one('SELECT COUNT(*) AS n FROM moment_likes ml JOIN moments m ON m.id = ml.moment_id WHERE m.user_id = ?', user.id);
  const voices = await one("SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? AND kind = 'voice' AND recalled_at IS NULL", user.id);
  const calls = await one("SELECT COUNT(*) AS n FROM call_signals WHERE from_user_id = ? AND kind = 'offer'", user.id);
  const friends = await one('SELECT COUNT(*) AS n FROM contacts WHERE user_id = ?', user.id);
  const moodDays = await one('SELECT COUNT(*) AS n FROM moods WHERE user_id = ?', user.id);
  const year = new Date().getFullYear();
  const yearSent = await one('SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? AND created_at >= ?', user.id, year + '-01-01');
  return { sent, received, activeDays, moments, likes, voices, calls, friends, moodDays, year, yearSent };
}

function buildBadges(s, petMaxLevel) {
  return [
    { id: 'first', name: '初来乍到', icon: '🌱', desc: '发出第一条消息', got: s.sent >= 1 },
    { id: 'chat100', name: '话痨新星', icon: '💬', desc: '累计发送 100 条消息', got: s.sent >= 100 },
    { id: 'chat1000', name: '聊天达人', icon: '🏆', desc: '累计发送 1000 条消息', got: s.sent >= 1000 },
    { id: 'voice', name: '声入人心', icon: '🎙️', desc: '发过一条语音消息', got: s.voices >= 1 },
    { id: 'call', name: '煲电话粥', icon: '📞', desc: '拨打过语音通话', got: s.calls >= 1 },
    { id: 'social', name: '社交之星', icon: '🤝', desc: '好友达到 5 位', got: s.friends >= 5 },
    { id: 'garden', name: '星园园丁', icon: '🌷', desc: '在星园发布 5 条动态', got: s.moments >= 5 },
    { id: 'loved', name: '人气之星', icon: '💖', desc: '星园累计收到 20 个赞', got: s.likes >= 20 },
    { id: 'mood', name: '心情记录员', icon: '📔', desc: '签到心情累计 7 天', got: s.moodDays >= 7 },
    { id: 'pet', name: '星星兽主人', icon: '🐾', desc: '把星星兽养到 3 级', got: (petMaxLevel || 0) >= 3 },
    { id: 'streak', name: '坚持不懈', icon: '🔥', desc: '累计活跃 14 天', got: s.activeDays >= 14 },
    { id: 'year', name: '年度话痨', icon: '🎆', desc: '今年发送 500 条消息', got: s.yearSent >= 500 }
  ];
}

function expFromStats(s) {
  return s.sent * 3 + s.activeDays * 8 + s.moments * 12 + s.likes * 4 + s.calls * 6 + s.voices * 2;
}

async function maxPetLevel(env, userId) {
  const rows = await env.DB.prepare('SELECT exp FROM pets WHERE pair_key LIKE ? OR pair_key LIKE ?').bind('%-' + userId, userId + '-%').all();
  let max = 0;
  for (const row of rows.results || []) max = Math.max(max, petLevel(row.exp || 0).level);
  return max;
}

async function myStats(env, user) {
  const s = await gatherStats(env, user);
  const exp = expFromStats(s);
  const lv = levelInfo(exp);
  const petMax = await maxPetLevel(env, user.id);
  const topRows = await env.DB.prepare(
    'SELECT CASE WHEN sender_id = ? THEN recipient_id ELSE sender_id END AS peer, COUNT(*) AS n FROM messages WHERE group_id IS NULL AND recalled_at IS NULL AND (sender_id = ? OR recipient_id = ?) GROUP BY peer ORDER BY n DESC LIMIT 3'
  ).bind(user.id, user.id, user.id).all();
  const users = await usersMap(env, (topRows.results || []).map((row) => row.peer));
  return json({
    stats: { ...s, exp, level: lv.level, levelTitle: levelTitle(lv.level), cur: lv.cur, next: lv.next, progress: lv.progress },
    badges: buildBadges(s, petMax),
    topPeers: (topRows.results || []).map((row) => ({ userId: row.peer, nickname: (users.get(row.peer) || {}).nickname || '星友', count: row.n }))
  });
}

async function userProfile(env, user, targetId) {
  if (!Number.isFinite(targetId)) return fail('用户不存在', 404);
  const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first();
  if (!target) return fail('用户不存在', 404);
  const remarkRow = await env.DB.prepare('SELECT remark FROM contacts WHERE user_id = ? AND contact_id = ?').bind(user.id, targetId).first();
  const msgRow = await env.DB.prepare('SELECT COUNT(*) AS n, MIN(created_at) AS first_at FROM messages WHERE group_id IS NULL AND recalled_at IS NULL AND ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))').bind(targetId, user.id, user.id, targetId).first();
  const callsRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM call_signals WHERE from_user_id = ? AND to_user_id = ? AND kind = 'offer'").bind(targetId, user.id).first();
  const momentsRow = await env.DB.prepare('SELECT COUNT(*) AS n FROM moments WHERE user_id = ?').bind(targetId).first();
  const gbRow = await env.DB.prepare('SELECT COUNT(*) AS n FROM guestbook WHERE owner_id = ?').bind(targetId).first();
  const moodRow = await env.DB.prepare('SELECT mood, note FROM moods WHERE user_id = ? AND day = ?').bind(targetId, cnDay()).first();
  const onlineRow = await env.DB.prepare('SELECT 1 AS ok FROM presence WHERE user_id = ? AND last_seen > ?').bind(targetId, new Date(Date.now() - CONFIG.ONLINE_WINDOW_MS).toISOString()).first();
  const s = await gatherStats(env, target);
  const exp = expFromStats(s);
  const lv = levelInfo(exp);
  const petMax = await maxPetLevel(env, targetId);
  const firstAt = (msgRow && msgRow.first_at) || null;
  const days = firstAt ? Math.max(1, Math.ceil((Date.now() - new Date(firstAt).getTime()) / 86400000)) : 0;
  const msgCount = (msgRow && msgRow.n) || 0;
  const intimacy = Math.min(100, Math.round(msgCount * 1.2 + days * 1.5 + ((callsRow && callsRow.n) || 0) * 6));
  return json({
    user: { ...publicUser(target), remark: (remarkRow && remarkRow.remark) || null, online: Boolean(onlineRow) || (Number(CONFIG.BOT_USER_ID) > 0 && Number(targetId) === Number(CONFIG.BOT_USER_ID)) },
    stats: {
      msgCount,
      calls: (callsRow && callsRow.n) || 0,
      moments: (momentsRow && momentsRow.n) || 0,
      days,
      firstAt,
      intimacy,
      level: lv.level,
      levelTitle: levelTitle(lv.level),
      exp,
      progress: lv.progress,
      mood: (moodRow && moodRow.mood) || null,
      moodNote: (moodRow && moodRow.note) || ''
    },
    badges: buildBadges(s, petMax),
    guestbookCount: (gbRow && gbRow.n) || 0
  });
}

/* ---------------- 留言板 ---------------- */

async function guestbookRoute(request, env, user, path) {
  const ownerId = Number(path.slice('/api/guestbook/'.length));
  if (!Number.isFinite(ownerId)) return fail('用户不存在', 404);
  const owner = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(ownerId).first();
  if (!owner) return fail('用户不存在', 404);
  const allowed = ownerId === user.id || await env.DB.prepare('SELECT 1 AS ok FROM contacts WHERE user_id = ? AND contact_id = ?').bind(user.id, ownerId).first();
  if (!allowed) return fail('只有好友才能查看留言板', 403);
  if (request.method === 'GET') {
    const rows = await env.DB.prepare(
      'SELECT g.id, g.text, g.created_at, g.author_id, u.nickname, u.avatar, (SELECT remark FROM contacts c WHERE c.user_id = ? AND c.contact_id = g.author_id) AS remark FROM guestbook g JOIN users u ON u.id = g.author_id WHERE g.owner_id = ? ORDER BY g.id DESC LIMIT 100'
    ).bind(user.id, ownerId).all();
    return json({ entries: (rows.results || []).map((row) => ({ id: row.id, text: row.text, createdAt: row.created_at, author: { id: row.author_id, nickname: row.nickname, avatar: row.avatar || null, remark: row.remark || null } })) });
  }
  if (request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const text = String(body.text || '').trim();
    if (!text) return fail('留言不能为空');
    if (text.length > 200) return fail('留言最多 200 个字');
    const nowIso = new Date().toISOString();
    const inserted = await env.DB.prepare('INSERT INTO guestbook (owner_id, author_id, text, created_at) VALUES (?, ?, ?, ?)').bind(ownerId, user.id, text, nowIso).run();
    return json({ ok: true, entry: { id: inserted.meta.last_row_id, text, createdAt: nowIso, author: { id: user.id, nickname: user.nickname, avatar: user.avatar || null } } }, 201);
  }
  return fail('接口不存在', 404);
}

/* ---------------- 实时位置共享 ---------------- */

async function liveLocationRoute(request, env, user) {
  if (request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const session = String(body.session || '');
    if (!/^[A-Za-z0-9_-]{6,60}$/.test(session)) return fail('共享会话不正确');
    const active = body.active === 1 || body.active === '1' || body.active === true ? 1 : 0;
    // 4.16.0：坐标用会话密钥 AES-GCM 加密后放进 enc（l1: 开头），服务端不再存明文经纬度
    const enc = body.enc ? String(body.enc) : '';
    if (enc) {
      if (!/^l1:[A-Za-z0-9+/=]{16,24000}$/.test(enc)) return fail('加密位置格式不正确');
    } else if (active) {
      return fail('位置需要加密后共享');
    }
    const lat = enc ? 0 : (Number(body.lat) || 0);
    const lng = enc ? 0 : (Number(body.lng) || 0);
    if (active && !enc && (Math.abs(lat) > 90 || Math.abs(lng) > 180)) return fail('位置不正确');
    const now = new Date().toISOString();
    await env.DB.prepare('INSERT INTO live_locations (session, user_id, lat, lng, enc, active, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(session, user_id) DO UPDATE SET lat = excluded.lat, lng = excluded.lng, enc = excluded.enc, active = excluded.active, updated_at = excluded.updated_at')
      .bind(session, user.id, lat, lng, enc || null, active, now).run();
    try { await env.DB.prepare('DELETE FROM live_locations WHERE updated_at < ?').bind(new Date(Date.now() - 6 * 3600 * 1000).toISOString()).run(); } catch (error) {}
    return json({ ok: true });
  }
  const session = String(new URL(request.url).searchParams.get('session') || '');
  if (!/^[A-Za-z0-9_-]{6,60}$/.test(session)) return fail('共享会话不正确');
  const rows = await env.DB.prepare('SELECT user_id, lat, lng, enc, active, updated_at FROM live_locations WHERE session = ?').bind(session).all();
  const points = (rows.results || []).map((row) => ({
    userId: Number(row.user_id),
    lat: row.enc ? 0 : (Number(row.lat) || 0),
    lng: row.enc ? 0 : (Number(row.lng) || 0),
    enc: row.enc || null,
    active: Boolean(row.active),
    updatedAt: Date.parse(row.updated_at) || 0
  }));
  return json({ points });
}

/* ---------------- 星星兽 ---------------- */

async function petRoute(request, env, user, path) {
  const peerId = Number(path.slice('/api/pets/'.length));
  if (!Number.isFinite(peerId) || peerId === user.id) return fail('需要一位好友一起养星星兽');
  const peer = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(peerId).first();
  if (!peer) return fail('好友不存在', 404);
  const pairKey = Math.min(user.id, peerId) + '-' + Math.max(user.id, peerId);
  const pubPet = (row) => {
    if (!row) return null;
    const lv = petLevel(row.exp || 0);
    return { name: row.name, exp: row.exp || 0, level: lv.level, cur: lv.cur, next: lv.next, progress: lv.progress, lastFed: row.last_fed || null, lastPet: row.last_pet || null };
  };
  const load = () => env.DB.prepare('SELECT * FROM pets WHERE pair_key = ?').bind(pairKey).first();
  if (request.method === 'GET') {
    const row = await load();
    const online = (await onlineUserIds(env)).includes(peerId);
    return json({ pet: pubPet(row), online });
  }
  if (request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const action = String(body.action || '');
    let row = await load();
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    if (action === 'create') {
      if (row) return json({ ok: true, pet: pubPet(row) });
      const name = String(body.name || '').trim().slice(0, 12) || '小星兽';
      await env.DB.prepare('INSERT INTO pets (pair_key, name, exp, created_at, updated_at) VALUES (?, ?, 0, ?, ?)').bind(pairKey, name, nowIso, nowIso).run();
      row = await load();
      return json({ ok: true, pet: pubPet(row) });
    }
    if (!row) return fail('你们还没有一起养星星兽哦', 404);
    if (action === 'feed') {
      if (row.last_fed && now - new Date(row.last_fed).getTime() < 6 * 3600000) {
        const left = Math.ceil((6 * 3600000 - (now - new Date(row.last_fed).getTime())) / 60000);
        return fail('它还不饿，' + left + ' 分钟后再喂吧');
      }
      const exp = (row.exp || 0) + 12;
      await env.DB.prepare('UPDATE pets SET exp = ?, last_fed = ?, updated_at = ? WHERE pair_key = ?').bind(exp, nowIso, nowIso, pairKey).run();
    } else if (action === 'pet') {
      if (row.last_pet && now - new Date(row.last_pet).getTime() < 30 * 60000) {
        const left = Math.ceil((30 * 60000 - (now - new Date(row.last_pet).getTime())) / 60000);
        return fail('它刚被摸过，' + left + ' 分钟后再摸吧');
      }
      const exp = (row.exp || 0) + 3;
      await env.DB.prepare('UPDATE pets SET exp = ?, last_pet = ?, updated_at = ? WHERE pair_key = ?').bind(exp, nowIso, nowIso, pairKey).run();
    } else if (action === 'rename') {
      const name = String(body.name || '').trim();
      if (!name || name.length > 12) return fail('名字需要 1–12 个字');
      await env.DB.prepare('UPDATE pets SET name = ?, updated_at = ? WHERE pair_key = ?').bind(name, nowIso, pairKey).run();
    } else {
      return fail('不支持的操作');
    }
    row = await load();
    return json({ ok: true, pet: pubPet(row) });
  }
  return fail('接口不存在', 404);
}

/* ---------------- 双人小游戏对局同步 ---------------- */

async function gameRoute(request, env, user, path) {
  const id = decodeURIComponent(path.slice('/api/games/'.length)).slice(0, 60);
  if (!/^[A-Za-z0-9_-]{3,60}$/.test(id)) return fail('对局编号不正确');
  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT * FROM games WHERE id = ?').bind(id).first();
    return json({ game: row ? { id: row.id, kind: row.kind, state: row.state || '', updatedAt: row.updated_at } : null });
  }
  if (request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const kind = String(body.kind || '').slice(0, 20);
    const state = String(body.state === undefined ? '' : body.state);
    if (!kind) return fail('缺少游戏类型');
    if (state.length > 250000) return fail('对局数据太大了', 413);
    const nowIso = new Date().toISOString();
    await env.DB.prepare('INSERT INTO games (id, kind, state, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, state = excluded.state, updated_at = excluded.updated_at').bind(id, kind, state, nowIso).run();
    return json({ ok: true, updatedAt: nowIso });
  }
  return fail('接口不存在', 404);
}

/* ---------------- 4.12.0 邮箱绑定 · 验证码 · 找回密码 ---------------- */

const EMAIL_RE = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$/;

function normEmail(value) {
  return String(value || '').trim().toLowerCase().slice(0, 120);
}

function mailIp(request) {
  return String(request.headers.get('cf-connecting-ip') || '0.0.0.0').slice(0, 45);
}

async function mailConfig(env) {
  const provider = String(await getSetting(env, 'mail_provider', 'brevo')).trim() || 'brevo';
  const from = normEmail(await getSetting(env, 'mail_from', ''));
  const name = String(await getSetting(env, 'mail_from_name', 'XChat')).trim() || 'XChat';
  if (!from) return null;
  if (provider === 'brevo') {
    const key = String(await getSetting(env, 'brevo_api_key', '')).trim();
    if (!key) return null;
    return { provider, kind: 'brevo', from, name, key };
  }
  const pass = String(await getSetting(env, 'mail_pass', '')).trim();
  if (!pass) return null;
  let host = 'smtp.163.com';
  if (provider === 'qq') host = 'smtp.qq.com';
  if (provider === 'smtp') host = String(await getSetting(env, 'smtp_host', '')).trim();
  if (!host) return null;
  const port = Number(await getSetting(env, 'smtp_port', '465')) || 465;
  return { provider, kind: 'smtp', from, name, user: from, pass, host, port };
}

async function mailStatus(env) {
  const conf = await mailConfig(env);
  return json({ ready: Boolean(conf), from: conf ? conf.from : '', loginEnabled: (await getSetting(env, 'email_login', '1')) !== '0' });
}

/* ---------------- SMTP 直连（网易/QQ 邮箱授权码，走 Cloudflare TCP） ---------------- */

function b64utf8(text) {
  const bytes = encoder.encode(String(text));
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function wrap76(text) {
  const out = [];
  for (let i = 0; i < text.length; i += 76) out.push(text.slice(i, i + 76));
  return out.join('\r\n');
}

async function smtpSend(conf, to, subject, html) {
  let sockets;
  try {
    sockets = await import('cloudflare:sockets');
  } catch (error) {
    throw new Error('当前环境不支持 SMTP 直连，请换 Brevo');
  }
  const port = Number(conf.port) || 465;
  const socket = sockets.connect({ hostname: conf.host, port }, { secureTransport: port === 465 ? 'on' : 'starttls' });
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let tlsDone = port === 465;

  const readReply = async () => {
    for (;;) {
      const nl = buffer.indexOf('\r\n');
      if (nl >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        const match = line.match(/^(\d{3})([ -])(.*)$/);
        if (match && match[2] === ' ') return { code: Number(match[1]), text: match[3] };
        continue;
      }
      const chunk = await reader.read();
      if (chunk.done) throw new Error('SMTP 连接被服务器关闭');
      buffer += decoder.decode(chunk.value, { stream: true });
    }
  };
  const write = (text) => writer.write(encoder.encode(text));
  const cmd = async (line, expect) => {
    await write(line + '\r\n');
    const reply = await readReply();
    if (expect && reply.code !== expect) throw new Error('SMTP ' + reply.code + '：' + String(reply.text).slice(0, 90));
    return reply;
  };

  const doSend = async () => {
    const greeting = await readReply();
    if (greeting.code !== 220) throw new Error('SMTP ' + greeting.code + '：' + String(greeting.text).slice(0, 90));
    await cmd('EHLO localhost', 250);
    if (!tlsDone) {
      await cmd('STARTTLS', 220);
      await socket.startTls();
      tlsDone = true;
      await cmd('EHLO localhost', 250);
    }
    await cmd('AUTH LOGIN', 334);
    await cmd(b64utf8(conf.user), 334);
    await cmd(b64utf8(conf.pass), 235);
    await cmd('MAIL FROM:<' + conf.user + '>', 250);
    await cmd('RCPT TO:<' + to + '>', 250);
    await cmd('DATA', 354);
    const headers = [
      'From: =?UTF-8?B?' + b64utf8(conf.name || 'XChat') + '?= <' + conf.user + '>',
      'To: <' + to + '>',
      'Subject: =?UTF-8?B?' + b64utf8(subject) + '?=',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      'Date: ' + new Date().toUTCString(),
      'Message-ID: <' + randomHex(8) + '@xchat.local>'
    ].join('\r\n');
    await write(headers + '\r\n\r\n' + wrap76(b64utf8(html)) + '\r\n.\r\n');
    const sent = await readReply();
    if (sent.code !== 250) throw new Error('SMTP ' + sent.code + '：' + String(sent.text).slice(0, 90));
    try { await cmd('QUIT'); } catch (error) {}
    return true;
  };

  try {
    return await Promise.race([
      doSend(),
      new Promise((resolve, reject) => setTimeout(() => reject(new Error('SMTP 超时（20 秒），检查端口或网络')), 20000))
    ]);
  } finally {
    try { await reader.cancel(); } catch (error) {}
    try { await socket.close(); } catch (error) {}
  }
}

function mailHtml(title, code, hint) {
  return '<div style="font-family:-apple-system,BlinkMacSystemFont,\'PingFang SC\',sans-serif;max-width:520px;margin:0 auto;padding:28px;background:#f5f5f7;border-radius:18px">' +
    '<h2 style="margin:0 0 8px;font-size:20px;color:#111">' + title + '</h2>' +
    '<p style="margin:0;color:#666;font-size:14px;line-height:1.7">' + hint + '</p>' +
    '<div style="margin:20px 0;padding:16px;background:#fff;border-radius:14px;text-align:center;font-size:32px;letter-spacing:10px;font-weight:600;color:#111">' + code + '</div>' +
    '<p style="margin:0;color:#999;font-size:12px;line-height:1.7">验证码 10 分钟内有效，只能使用一次。如果不是你本人操作，忽略这封邮件即可。</p>' +
    '<p style="margin:14px 0 0;color:#bbb;font-size:12px">XChat</p></div>';
}

async function sendMail(env, to, subject, html) {
  const conf = await mailConfig(env);
  if (!conf) throw new Error('服务器还没配置发件邮箱，请联系管理员');
  if (conf.kind === 'smtp') return smtpSend(conf, to, subject, html);
  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': conf.key, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: { name: conf.name, email: conf.from }, to: [{ email: to }], subject, htmlContent: html })
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error('发信失败（' + response.status + '）：' + String(text).slice(0, 140));
  }
  return true;
}

function sixCode() {
  return String(Math.floor(Math.random() * 900000) + 100000);
}

async function bumpThrottle(env, key, limit, windowMs) {
  try {
    const now = Date.now();
    const row = await env.DB.prepare('SELECT count, first_at FROM email_throttle WHERE key = ?').bind(key).first();
    if (row && now - Date.parse(row.first_at || '') < windowMs) {
      if (Number(row.count) >= limit) return false;
      await env.DB.prepare('UPDATE email_throttle SET count = count + 1 WHERE key = ?').bind(key).run();
      return true;
    }
    await env.DB.prepare('INSERT INTO email_throttle (key, count, first_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, first_at = excluded.first_at').bind(key, new Date(now).toISOString()).run();
    return true;
  } catch (error) {
    return true;
  }
}

async function auditEmail(env, userId, action, email, ip, detail) {
  try {
    await env.DB.prepare('INSERT INTO email_audit (user_id, action, email, ip, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(userId || null, String(action).slice(0, 40), String(email || '').slice(0, 120), String(ip || '').slice(0, 45), String(detail || '').slice(0, 120), new Date().toISOString()).run();
  } catch (error) {}
}

async function myEmail(env, user) {
  const row = await env.DB.prepare('SELECT email, status, verified_at FROM email_bindings WHERE user_id = ?').bind(user.id).first();
  return row ? { email: row.email, status: row.status, verifiedAt: row.verified_at || null } : null;
}

async function checkPassword(env, user, password) {
  const { iterations } = cfg(env);
  const hash = await hashPassword(String(password || ''), user.salt, user.iter || iterations);
  return hash === user.hash;
}

async function issueCode(env, userId, email, purpose) {
  const code = sixCode();
  const now = Date.now();
  const hash = await sha256Hex(purpose + ':' + email + ':' + code);
  await env.DB.prepare('UPDATE email_bindings SET code_hash = ?, code_expires_at = ?, code_attempts = 0, code_purpose = ?, updated_at = ? WHERE user_id = ?')
    .bind(hash, new Date(now + 600000).toISOString(), purpose, new Date(now).toISOString(), userId).run();
  return code;
}

async function checkCode(env, row, purpose, code) {
  if (!row || !row.code_hash) return '还没有发送验证码，请先获取';
  if (row.code_purpose !== purpose) return '验证码不匹配，请重新获取';
  if (Date.parse(row.code_expires_at || '') < Date.now()) return '验证码已过期，请重新获取';
  if (Number(row.code_attempts) >= 5) return '错误次数太多，请重新获取验证码';
  const hash = await sha256Hex(purpose + ':' + row.email + ':' + String(code || '').trim());
  if (hash !== row.code_hash) {
    await env.DB.prepare('UPDATE email_bindings SET code_attempts = code_attempts + 1 WHERE user_id = ?').bind(row.user_id).run();
    return '验证码不正确';
  }
  return '';
}

async function sendBindCode(env, user, email, isChange) {
  const conf = await mailConfig(env);
  if (!conf) return fail('服务器还没配置发件邮箱，请让管理员先在管理端填写 Brevo API Key 和发件邮箱', 503);
  if (!(await bumpThrottle(env, 'mail:' + email, 5, 3600000))) return fail('这个邮箱发送太频繁，请一小时后再试', 429);
  const code = await issueCode(env, user.id, email, 'bind');
  try {
    await sendMail(env, email, 'XChat 邮箱验证码',
      mailHtml('验证你的邮箱', code,
        (isChange ? '你正在更换 XChat 账号 @' : '你正在把该邮箱绑定到 XChat 账号 @') + user.username + '，10 分钟内有效。'));
  } catch (error) {
    return fail(error.message, 502);
  }
  return json({ ok: true, email, needCode: true, masked: maskEmail(email) });
}

function maskEmail(email) {
  const [name, domain] = String(email || '').split('@');
  if (!domain) return email || '';
  const head = name.slice(0, Math.min(2, name.length));
  return head + '***@' + domain;
}

async function bindEmail(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const email = normEmail(body.email);
  if (!EMAIL_RE.test(email)) return fail('邮箱格式不正确');
  const existing = await env.DB.prepare('SELECT * FROM email_bindings WHERE user_id = ?').bind(user.id).first();
  const isChange = Boolean(existing && existing.status === 'verified' && existing.email !== email);
  if (isChange && !(await checkPassword(env, user, body.password))) return fail('更换邮箱需要先输入当前密码');
  if (existing && existing.email === email && existing.status === 'verified') return fail('这个邮箱已经绑定过了');
  const taken = await env.DB.prepare('SELECT user_id FROM email_bindings WHERE email = ? AND user_id != ?').bind(email, user.id).first();
  if (taken) return fail('这个邮箱已经绑定到其他账号了', 409);
  const ip = mailIp(request);
  if (!(await bumpThrottle(env, 'mailip:' + ip, 10, 3600000))) return fail('操作太频繁，请一小时后再试', 429);
  const now = new Date().toISOString();
  await env.DB.prepare("INSERT INTO email_bindings (user_id, email, status, created_at, updated_at) VALUES (?, ?, 'pending', ?, ?) ON CONFLICT(user_id) DO UPDATE SET email = excluded.email, status = 'pending', verified_at = NULL, code_hash = NULL, created_at = excluded.created_at, updated_at = excluded.updated_at")
    .bind(user.id, email, now, now).run();
  await auditEmail(env, user.id, 'bind-send', email, ip, isChange ? 'change' : 'new');
  return sendBindCode(env, user, email, isChange);
}

async function verifyEmailCode(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const row = await env.DB.prepare('SELECT * FROM email_bindings WHERE user_id = ?').bind(user.id).first();
  if (!row) return fail('还没有填写要绑定的邮箱');
  const problem = await checkCode(env, row, 'bind', body.code);
  if (problem) return fail(problem);
  const now = new Date().toISOString();
  await env.DB.prepare("UPDATE email_bindings SET status = 'verified', verified_at = ?, code_hash = NULL, code_expires_at = NULL, code_attempts = 0, code_purpose = NULL, updated_at = ? WHERE user_id = ?")
    .bind(now, now, user.id).run();
  await auditEmail(env, user.id, 'bind-verified', row.email, mailIp(request), '');
  return json({ ok: true, binding: { email: row.email, status: 'verified', verifiedAt: now } });
}

async function resendEmailCode(request, env, user) {
  const row = await env.DB.prepare('SELECT * FROM email_bindings WHERE user_id = ?').bind(user.id).first();
  if (!row) return fail('还没有填写要绑定的邮箱');
  if (row.status === 'verified') return fail('这个邮箱已经验证过了');
  const last = row.updated_at ? Date.parse(row.updated_at) : 0;
  if (Date.now() - last < 60000) return fail('刚发过一封，请 60 秒后再点重发', 429);
  return sendBindCode(env, user, row.email, false);
}

async function unbindEmail(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const row = await env.DB.prepare('SELECT * FROM email_bindings WHERE user_id = ?').bind(user.id).first();
  if (!row) return fail('还没有绑定邮箱');
  if (!(await checkPassword(env, user, body.password))) return fail('请输入当前密码');
  await env.DB.prepare('DELETE FROM email_bindings WHERE user_id = ?').bind(user.id).run();
  await auditEmail(env, user.id, 'unbind', row.email, mailIp(request), '');
  return json({ ok: true });
}

async function forgotPassword(request, env) {
  const body = await request.json().catch(() => ({}));
  const email = normEmail(body.email);
  if (!EMAIL_RE.test(email)) return fail('邮箱格式不正确');
  if ((await getSetting(env, 'email_login', '1')) === '0') return fail('管理员暂时关闭了邮箱找回，请联系管理员重置密码', 403);
  const row = await env.DB.prepare("SELECT * FROM email_bindings WHERE email = ? AND status = 'verified'").bind(email).first();
  if (!row) return fail('这个邮箱没有绑定任何账号', 404);
  const ip = mailIp(request);
  if (!(await bumpThrottle(env, 'mailip:' + ip, 10, 3600000))) return fail('操作太频繁，请一小时后再试', 429);
  const last = row.updated_at ? Date.parse(row.updated_at) : 0;
  if (Date.now() - last < 60000) return fail('刚发过一封，请 60 秒后再试', 429);
  const conf = await mailConfig(env);
  if (!conf) return fail('服务器还没配置发件邮箱，请联系管理员', 503);
  const userRow = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(row.user_id).first();
  const code = await issueCode(env, row.user_id, email, 'reset');
  try {
    await sendMail(env, email, 'XChat 重置密码',
      mailHtml('重置密码', code, '你正在重置 XChat 账号 @' + ((userRow && userRow.username) || '') + ' 的密码，10 分钟内有效。'));
  } catch (error) {
    return fail(error.message, 502);
  }
  await auditEmail(env, row.user_id, 'reset-send', email, ip, '');
  return json({ ok: true, masked: maskEmail(email) });
}

async function resetPassword(request, env) {
  const body = await request.json().catch(() => ({}));
  const email = normEmail(body.email);
  const password = String(body.password || '');
  if (!EMAIL_RE.test(email)) return fail('邮箱格式不正确');
  if (password.length < 6 || password.length > 128) return fail('新密码至少 6 位');
  const row = await env.DB.prepare("SELECT * FROM email_bindings WHERE email = ? AND status = 'verified'").bind(email).first();
  if (!row) return fail('这个邮箱没有绑定任何账号', 404);
  const problem = await checkCode(env, row, 'reset', body.code);
  if (problem) return fail(problem);
  const { iterations } = cfg(env);
  const salt = randomHex(16);
  const hash = await hashPassword(password, salt, iterations);
  await env.DB.prepare('UPDATE users SET salt = ?, hash = ?, iter = ? WHERE id = ?').bind(salt, hash, iterations, row.user_id).run();
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(row.user_id).run();
  await env.DB.prepare('UPDATE email_bindings SET code_hash = NULL, code_expires_at = NULL, code_attempts = 0, code_purpose = NULL, updated_at = ? WHERE user_id = ?')
    .bind(new Date().toISOString(), row.user_id).run();
  await auditEmail(env, row.user_id, 'reset-done', email, mailIp(request), '');
  return json({ ok: true });
}

/* ---------------- 管理端专属 ---------------- */

async function adminRoute(request, env, user, path, url) {
  if (!(await isAdmin(env, user))) return fail('只有管理员可以进入管理面板', 403);

  if (request.method === 'GET' && path === '/api/admin/overview') {
    const cnt = async (table, where = '', ...binds) => {
      const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM ' + table + (where ? ' WHERE ' + where : '')).bind(...binds).first();
      return (row && row.n) || 0;
    };
    const today = cnDay();
    return json({
      overview: {
        users: await cnt('users'),
        messages: await cnt('messages'),
        todayMessages: await cnt('messages', 'created_at >= ?', today),
        moments: await cnt('moments'),
        groups: await cnt('groups'),
        moods: await cnt('moods'),
        guestbook: await cnt('guestbook'),
        announcements: await cnt('announcements'),
        games: await cnt('games'),
        pets: await cnt('pets')
      },
      serverTime: new Date().toISOString(),
      version: CONFIG.VERSION,
      serverVersion: CONFIG.SERVER_VERSION,
      serverVersionCode: CONFIG.SERVER_VERSION_CODE,
      admVersion: CONFIG.ADM_VERSION,
      admVersionCode: CONFIG.ADM_VERSION_CODE,
      appVersion: CONFIG.APP_VERSION,
      appVersionCode: CONFIG.APP_VERSION_CODE
    });
  }

  if (request.method === 'GET' && path === '/api/admin/users') {
    const rows = await env.DB.prepare(
      'SELECT u.id, u.username, u.nickname, u.created_at, u.banned, u.app_version, u.app_platform, u.app_version_at, (SELECT COUNT(*) FROM messages m WHERE m.sender_id = u.id) AS msg_count, (SELECT COUNT(*) FROM moments mm WHERE mm.user_id = u.id) AS moment_count, (SELECT last_seen FROM presence p WHERE p.user_id = u.id) AS last_seen FROM users u ORDER BY u.id'
    ).all();
    const online = await onlineUserIds(env);
    return json({
      users: (rows.results || []).map((row) => ({
        id: row.id, username: row.username, nickname: row.nickname, createdAt: row.created_at,
        banned: Number(row.banned) === 1, msgCount: row.msg_count || 0, momentCount: row.moment_count || 0,
        online: online.includes(row.id), lastSeen: row.last_seen || null, isAdmin: Number(row.id) === Number(user.id),
        appVersion: row.app_version || null, appPlatform: row.app_platform || null, appVersionAt: row.app_version_at || null
      }))
    });
  }

  if (request.method === 'POST' && path === '/api/admin/user') {
    const body = await request.json().catch(() => ({}));
    const targetId = Number(body.userId);
    const action = String(body.action || '');
    if (!Number.isFinite(targetId)) return fail('用户不存在', 404);
    const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first();
    if (!target) return fail('用户不存在', 404);
    if (action === 'ban' || action === 'unban') {
      if (targetId === user.id) return fail('不能停用自己');
      await env.DB.prepare('UPDATE users SET banned = ? WHERE id = ?').bind(action === 'ban' ? 1 : 0, targetId).run();
      if (action === 'ban') await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId).run();
    } else if (action === 'rename') {
      const nickname = String(body.value || '').trim();
      if (!nickname || nickname.length < 2 || nickname.length > 20) return fail('昵称需要 2–20 个字符');
      await env.DB.prepare('UPDATE users SET nickname = ? WHERE id = ?').bind(nickname, targetId).run();
    } else if (action === 'kick') {
      const before = await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(targetId).first();
      await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId).run();
      await logAdmin(env, user.id, '强制下线', 'user:' + targetId, '清掉 ' + ((before && before.n) || 0) + ' 个登录态');
    } else if (action === 'deleteUser') {
      if (targetId === user.id) return fail('不能删除自己');
      await env.DB.batch([
        env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId),
        env.DB.prepare('DELETE FROM contacts WHERE user_id = ? OR contact_id = ?').bind(targetId, targetId),
        env.DB.prepare('DELETE FROM messages WHERE sender_id = ? OR recipient_id = ?').bind(targetId, targetId),
        env.DB.prepare('DELETE FROM group_members WHERE user_id = ?').bind(targetId),
        env.DB.prepare('DELETE FROM moments WHERE user_id = ?').bind(targetId),
        env.DB.prepare('DELETE FROM moods WHERE user_id = ?').bind(targetId),
        env.DB.prepare('DELETE FROM guestbook WHERE owner_id = ? OR author_id = ?').bind(targetId, targetId),
        env.DB.prepare('DELETE FROM friend_requests WHERE from_user_id = ? OR to_user_id = ?').bind(targetId, targetId),
        env.DB.prepare('DELETE FROM shot_requests WHERE from_id = ? OR to_id = ?').bind(targetId, targetId),
        env.DB.prepare('DELETE FROM e2ee_keys WHERE user_id = ?').bind(targetId),
        env.DB.prepare('DELETE FROM e2ee_prekeys WHERE user_id = ?').bind(targetId),
        env.DB.prepare('DELETE FROM e2ee_signed_prekeys WHERE user_id = ?').bind(targetId),
        env.DB.prepare('DELETE FROM e2ee_backups WHERE user_id = ?').bind(targetId),
        env.DB.prepare('DELETE FROM presence WHERE user_id = ?').bind(targetId),
        env.DB.prepare('DELETE FROM users WHERE id = ?').bind(targetId)
      ]);
      await logAdmin(env, user.id, '删除账号', 'user:' + targetId, target.username + ' / ' + target.nickname);
    } else if (action === 'clearMessages') {
      const res = await env.DB.prepare('DELETE FROM messages WHERE sender_id = ? OR recipient_id = ?').bind(targetId, targetId).run();
      await logAdmin(env, user.id, '清空消息', 'user:' + targetId, '删除 ' + ((res.meta && res.meta.changes) || 0) + ' 条');
    } else if (action === 'clearAvatar') {
      await env.DB.prepare('UPDATE users SET avatar = NULL WHERE id = ?').bind(targetId).run();
      await logAdmin(env, user.id, '清除头像', 'user:' + targetId, '');
    } else if (action === 'rename') {
      const nickname = String(body.value || '').trim();
      if (!nickname || nickname.length < 2 || nickname.length > 20) return fail('昵称需要 2–20 个字符');
      await env.DB.prepare('UPDATE users SET nickname = ? WHERE id = ?').bind(nickname, targetId).run();
      await logAdmin(env, user.id, '改昵称', 'user:' + targetId, nickname);
    } else if (action === 'resetPassword') {
      const password = String(body.value || '');
      if (password.length < 6 || password.length > 128) return fail('新密码至少 6 位');
      const salt = randomHex(16);
      const iterations = cfg(env).iterations;
      const hash = await hashPassword(password, salt, iterations);
      await env.DB.batch([
        env.DB.prepare('UPDATE users SET salt = ?, hash = ?, iter = ? WHERE id = ?').bind(salt, hash, iterations, targetId),
        env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId)
      ]);
    } else {
      return fail('不支持的操作');
    }
    return json({ ok: true });
  }

  if (request.method === 'GET' && path === '/api/admin/changelog') {
    const rows = (await env.DB.prepare('SELECT version_code, version, notes, updated_at FROM app_changelog ORDER BY version_code DESC').all()).results || [];
    return json({ current: { version: CONFIG.APP_VERSION, versionCode: CONFIG.APP_VERSION_CODE }, items: rows });
  }

  if (request.method === 'POST' && path === '/api/admin/changelog') {
    const body = await request.json().catch(() => ({}));
    const code = Number(body.versionCode || 0);
    const notes = String(body.notes || '').trim();
    if (!code || !notes) return fail('版本号和内容都要填', 400);
    const version = String(body.version || code);
    await env.DB.prepare('INSERT INTO app_changelog (version_code, version, notes, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(version_code) DO UPDATE SET notes = excluded.notes, version = excluded.version, updated_at = excluded.updated_at')
      .bind(code, version, notes, new Date().toISOString()).run();
    await logAdmin(env, user.id, 'changelog', String(code), notes.slice(0, 80));
    return json({ ok: true });
  }

  if (request.method === 'POST' && path === '/api/admin/push') {
    const body = await request.json().catch(() => ({}));
    const text = String(body.text || '').trim();
    const code = Number(body.versionCode || CONFIG.APP_VERSION_CODE);
    if (!text) return fail('推送内容不能为空', 400);
    await env.DB.prepare('INSERT INTO app_push (version_code, text, created_at) VALUES (?, ?, ?)')
      .bind(code, text.slice(0, 120), new Date().toISOString()).run();
    await logAdmin(env, user.id, 'push_update', String(code), text.slice(0, 80));
    return json({ ok: true });
  }

  if (request.method === 'GET' && path === '/api/admin/server-changelog') {
    const rows = (await env.DB.prepare('SELECT version_code, version, notes, updated_at FROM server_changelog ORDER BY version_code DESC').all()).results || [];
    return json({ current: { version: CONFIG.SERVER_VERSION, versionCode: CONFIG.SERVER_VERSION_CODE }, items: rows });
  }

  if (request.method === 'POST' && path === '/api/admin/server-changelog') {
    const body = await request.json().catch(() => ({}));
    const code = Number(body.versionCode || 0);
    const notes = String(body.notes || '').trim();
    if (!code || !notes) return fail('版本号和内容都要填', 400);
    const version = String(body.version || code);
    await env.DB.prepare('INSERT INTO server_changelog (version_code, version, notes, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(version_code) DO UPDATE SET notes = excluded.notes, version = excluded.version, updated_at = excluded.updated_at')
      .bind(code, version, notes, new Date().toISOString()).run();
    await logAdmin(env, user.id, 'server_changelog', String(code), notes.slice(0, 80));
    return json({ ok: true });
  }

  if (request.method === 'POST' && path === '/api/admin/server-push') {
    const body = await request.json().catch(() => ({}));
    const text = String(body.text || '').trim();
    const code = Number(body.versionCode || CONFIG.SERVER_VERSION_CODE);
    if (!text) return fail('推送内容不能为空', 400);
    await env.DB.prepare('INSERT INTO server_push (version_code, text, created_at) VALUES (?, ?, ?)')
      .bind(code, text.slice(0, 120), new Date().toISOString()).run();
    await logAdmin(env, user.id, 'server_push', String(code), text.slice(0, 80));
    return json({ ok: true });
  }

  if (request.method === 'GET' && path === '/api/admin/adm-changelog') {
    const rows = (await env.DB.prepare('SELECT version_code, version, notes, updated_at FROM adm_changelog ORDER BY version_code DESC').all()).results || [];
    return json({ current: { version: CONFIG.ADM_VERSION, versionCode: CONFIG.ADM_VERSION_CODE }, items: rows });
  }

  if (request.method === 'POST' && path === '/api/admin/adm-changelog') {
    const body = await request.json().catch(() => ({}));
    const code = Number(body.versionCode || 0);
    const notes = String(body.notes || '').trim();
    if (!code || !notes) return fail('版本号和内容都要填', 400);
    const version = String(body.version || code);
    await env.DB.prepare('INSERT INTO adm_changelog (version_code, version, notes, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(version_code) DO UPDATE SET notes = excluded.notes, version = excluded.version, updated_at = excluded.updated_at')
      .bind(code, version, notes, new Date().toISOString()).run();
    await logAdmin(env, user.id, 'adm_changelog', String(code), notes.slice(0, 80));
    return json({ ok: true });
  }

  if (request.method === 'POST' && path === '/api/admin/adm-push') {
    const body = await request.json().catch(() => ({}));
    const text = String(body.text || '').trim();
    const code = Number(body.versionCode || CONFIG.ADM_VERSION_CODE);
    if (!text) return fail('推送内容不能为空', 400);
    await env.DB.prepare('INSERT INTO adm_push (version_code, text, created_at) VALUES (?, ?, ?)')
      .bind(code, text.slice(0, 120), new Date().toISOString()).run();
    await logAdmin(env, user.id, 'adm_push', String(code), text.slice(0, 80));
    return json({ ok: true });
  }

  if (request.method === 'GET' && path === '/api/admin/settings') {
    return json({
      inviteCode: await getSetting(env, 'invite_code', cfg(env).inviteCode),
      openRegistration: (await getSetting(env, 'open_registration', '1')) !== '0',
      mail: {
        provider: await getSetting(env, 'mail_provider', 'brevo'),
        from: await getSetting(env, 'mail_from', ''),
        fromName: await getSetting(env, 'mail_from_name', 'XChat'),
        host: await getSetting(env, 'smtp_host', ''),
        port: await getSetting(env, 'smtp_port', '465'),
        hasKey: Boolean(String(await getSetting(env, 'brevo_api_key', '')).trim()),
        hasPass: Boolean(String(await getSetting(env, 'mail_pass', '')).trim()),
        loginEnabled: (await getSetting(env, 'email_login', '1')) !== '0',
        verified: Number((await env.DB.prepare("SELECT COUNT(*) AS n FROM email_bindings WHERE status = 'verified'").first()).n) || 0,
        pending: Number((await env.DB.prepare("SELECT COUNT(*) AS n FROM email_bindings WHERE status = 'pending'").first()).n) || 0
      }
    });
  }

  if (request.method === 'POST' && path === '/api/admin/settings') {
    const body = await request.json().catch(() => ({}));
    const upsert = (key, value) => env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value).run();
    if (body.inviteCode !== undefined) await upsert('invite_code', String(body.inviteCode || '').trim().slice(0, 40));
    if (body.openRegistration !== undefined) await upsert('open_registration', body.openRegistration ? '1' : '0');
    if (body.mailProvider !== undefined) await upsert('mail_provider', ['brevo', '163', 'qq', 'smtp'].includes(String(body.mailProvider)) ? String(body.mailProvider) : 'brevo');
    if (body.mailFrom !== undefined) await upsert('mail_from', normEmail(body.mailFrom));
    if (body.smtpHost !== undefined) await upsert('smtp_host', String(body.smtpHost || '').trim().slice(0, 80));
    if (body.smtpPort !== undefined) await upsert('smtp_port', String(Number(body.smtpPort) || 465));
    if (body.mailPass !== undefined && String(body.mailPass).trim()) await upsert('mail_pass', String(body.mailPass).trim().slice(0, 120));
    if (body.mailFromName !== undefined) await upsert('mail_from_name', String(body.mailFromName || '').trim().slice(0, 40) || 'XChat');
    if (body.emailLogin !== undefined) await upsert('email_login', body.emailLogin ? '1' : '0');
    if (body.clearMailKey) await env.DB.prepare("DELETE FROM settings WHERE key = 'brevo_api_key'").run();
    else if (body.brevoApiKey !== undefined && String(body.brevoApiKey).trim()) await upsert('brevo_api_key', String(body.brevoApiKey).trim().slice(0, 200));
    await logAdmin(env, user.id, 'settings', 'mail', body.brevoApiKey ? '更新邮件配置' : '更新设置');
    return json({
      ok: true,
      inviteCode: await getSetting(env, 'invite_code', cfg(env).inviteCode),
      openRegistration: (await getSetting(env, 'open_registration', '1')) !== '0',
      mail: {
        provider: await getSetting(env, 'mail_provider', 'brevo'),
        from: await getSetting(env, 'mail_from', ''),
        fromName: await getSetting(env, 'mail_from_name', 'XChat'),
        host: await getSetting(env, 'smtp_host', ''),
        port: await getSetting(env, 'smtp_port', '465'),
        hasKey: Boolean(String(await getSetting(env, 'brevo_api_key', '')).trim()),
        hasPass: Boolean(String(await getSetting(env, 'mail_pass', '')).trim()),
        loginEnabled: (await getSetting(env, 'email_login', '1')) !== '0'
      }
    });
  }

  if (request.method === 'GET' && path === '/api/admin/emails') {
    const rows = await env.DB.prepare('SELECT u.id, u.username, u.nickname, e.email, e.status, e.verified_at, e.updated_at FROM users u LEFT JOIN email_bindings e ON e.user_id = u.id ORDER BY u.id').all();
    return json({
      items: (rows.results || []).map((row) => ({
        id: row.id, username: row.username, nickname: row.nickname,
        email: row.email || null, status: row.status || null,
        verifiedAt: row.verified_at || null, updatedAt: row.updated_at || null
      }))
    });
  }

  if (request.method === 'POST' && path === '/api/admin/email') {
    const body = await request.json().catch(() => ({}));
    const targetId = Number(body.userId || 0);
    const action = String(body.action || '');
    if (!targetId) return fail('缺少用户');
    if (action === 'unbind') {
      await env.DB.prepare('DELETE FROM email_bindings WHERE user_id = ?').bind(targetId).run();
      await logAdmin(env, user.id, 'email_unbind', String(targetId), '');
      await auditEmail(env, targetId, 'admin-unbind', '', mailIp(request), 'by ' + user.username);
      return json({ ok: true });
    }
    if (action === 'verify') {
      const now = new Date().toISOString();
      const result = await env.DB.prepare("UPDATE email_bindings SET status = 'verified', verified_at = ?, code_hash = NULL WHERE user_id = ?").bind(now, targetId).run();
      if (!result.meta || !result.meta.changes) return fail('这个账号还没有填邮箱');
      await logAdmin(env, user.id, 'email_verify', String(targetId), '');
      return json({ ok: true });
    }
    if (action === 'reset-password') {
      const temp = randomHex(4);
      const { iterations } = cfg(env);
      const salt = randomHex(16);
      const hash = await hashPassword(temp, salt, iterations);
      await env.DB.prepare('UPDATE users SET salt = ?, hash = ?, iter = ? WHERE id = ?').bind(salt, hash, iterations, targetId).run();
      await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId).run();
      await logAdmin(env, user.id, 'reset_password', String(targetId), '');
      await auditEmail(env, targetId, 'admin-reset', '', mailIp(request), 'by ' + user.username);
      return json({ ok: true, password: temp });
    }
    return fail('不支持的操作');
  }

  if (request.method === 'GET' && path === '/api/admin/smtp-ping') {
    const provider = await getSetting(env, 'mail_provider', 'brevo');
    let host = String(await getSetting(env, 'smtp_host', '')).trim();
    if (!host) host = provider === 'qq' ? 'smtp.qq.com' : provider === '163' ? 'smtp.163.com' : '';
    if (!host) return fail('先选择邮箱类型');
    const port = Number(await getSetting(env, 'smtp_port', '465')) || 465;
    let sockets;
    try { sockets = await import('cloudflare:sockets'); } catch (error) { return fail('当前环境不支持 TCP，请换 Brevo', 501); }
    try {
      const socket = sockets.connect({ hostname: host, port }, { secureTransport: port === 465 ? 'on' : 'starttls' });
      const reader = socket.readable.getReader();
      const timer = new Promise((resolve) => setTimeout(() => resolve(null), 8000));
      const read = (async () => {
        const chunk = await reader.read();
        return chunk.done ? '' : new TextDecoder().decode(chunk.value);
      })();
      const banner = await Promise.race([read, timer]);
      try { await reader.cancel(); } catch (error) {}
      try { await socket.close(); } catch (error) {}
      if (!banner) return fail('连上了但没收到回应（可能被端口限制）', 502);
      return json({ ok: true, host, port, banner: String(banner).slice(0, 120) });
    } catch (error) {
      return fail('连不上 ' + host + ':' + port + '（' + String(error && error.message || error).slice(0, 80) + '）', 502);
    }
  }

  if (request.method === 'POST' && path === '/api/admin/mail-test') {
    const body = await request.json().catch(() => ({}));
    const to = normEmail(body.to);
    if (!EMAIL_RE.test(to)) return fail('收件邮箱格式不正确');
    try {
      await sendMail(env, to, 'XChat 发信测试', mailHtml('发信配置正常', '123456', '看到这封邮件说明服务端已经可以用这个邮箱给用户发验证码了。这条验证码只是示例，不会生效。'));
    } catch (error) {
      return fail(error.message, 502);
    }
    return json({ ok: true });
  }

  if (request.method === 'POST' && path === '/api/admin/announcement') {
    const body = await request.json().catch(() => ({}));
    const text = String(body.text || '').trim();
    if (!text) return fail('公告内容不能为空');
    if (text.length > 300) return fail('公告最多 300 个字');
    const createdAt = new Date().toISOString();
    const inserted = await env.DB.prepare('INSERT INTO announcements (text, created_at) VALUES (?, ?)').bind(text, createdAt).run();
    return json({ ok: true, id: inserted.meta.last_row_id, createdAt }, 201);
  }

  if (request.method === 'GET' && path === '/api/admin/export') {
    const tables = ['users', 'contacts', 'groups', 'group_members', 'moments', 'moment_likes', 'moment_comments', 'moods', 'guestbook', 'pets', 'announcements'];
    const dump = { exportedAt: new Date().toISOString(), version: CONFIG.VERSION };
    for (const table of tables) {
      let sql = 'SELECT * FROM ' + table + ' ORDER BY rowid LIMIT 2000';
      if (table === 'users') sql = 'SELECT id, username, nickname, signature, created_at, banned FROM users ORDER BY id';
      const rows = await env.DB.prepare(sql).all();
      dump[table] = rows.results || [];
    }
    const msgRows = await env.DB.prepare('SELECT id, sender_id, recipient_id, group_id, kind, substr(text, 1, 500) AS text, (image IS NOT NULL) AS has_image, (voice IS NOT NULL) AS has_voice, created_at, read_at, recalled_at, deliver_at FROM messages ORDER BY id DESC LIMIT 2000').all();
    dump.messages = msgRows.results || [];
    return json(dump);
  }

  /* ---------- 管理端：用户详情 ---------- */
  if (request.method === 'GET' && path.startsWith('/api/admin/user/')) {
    const targetId = Number(path.split('/').pop());
    const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first();
    if (!target) return fail('用户不存在', 404);
    const num = async (sql, ...binds) => {
      const row = await env.DB.prepare(sql).bind(...binds).first();
      return (row && row.n) || 0;
    };
    const presence = await env.DB.prepare('SELECT last_seen FROM presence WHERE user_id = ?').bind(targetId).first();
    const key = await env.DB.prepare('SELECT fingerprint, updated_at FROM e2ee_keys WHERE user_id = ?').bind(targetId).first();
    return json({
      user: {
        id: target.id, username: target.username, nickname: target.nickname, signature: target.signature || '',
        avatar: target.avatar || null, createdAt: target.created_at, banned: Number(target.banned) === 1,
        isAdmin: Number(target.id) === Number(user.id)
      },
      stats: {
        messages: await num('SELECT COUNT(*) AS n FROM messages WHERE sender_id = ?', targetId),
        received: await num('SELECT COUNT(*) AS n FROM messages WHERE recipient_id = ?', targetId),
        contacts: await num('SELECT COUNT(*) AS n FROM contacts WHERE user_id = ?', targetId),
        moments: await num('SELECT COUNT(*) AS n FROM moments WHERE user_id = ?', targetId),
        guestbook: await num('SELECT COUNT(*) AS n FROM guestbook WHERE owner_id = ?', targetId),
        groups: await num('SELECT COUNT(*) AS n FROM group_members WHERE user_id = ?', targetId),
        sessions: await num('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', targetId),
        pendingFriend: await num('SELECT COUNT(*) AS n FROM friend_requests WHERE to_user_id = ? AND status = ?', targetId, 'pending')
      },
      lastSeen: presence ? presence.last_seen : null,
      appVersion: target.app_version || null,
      appPlatform: target.app_platform || null,
      appVersionAt: target.app_version_at || null,
      e2ee: key ? { hasKey: true, fingerprint: key.fingerprint || '', updatedAt: key.updated_at } : { hasKey: false },
      serverTime: new Date().toISOString()
    });
  }

  /* ---------- 管理端：消息检索（端到端加密内容只有密文） ---------- */
  if (request.method === 'GET' && path === '/api/admin/messages') {
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 60));
    const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    const userId = Number(url.searchParams.get('userId')) || 0;
    const peerId = Number(url.searchParams.get('peerId')) || 0;
    const q = (url.searchParams.get('q') || '').trim();
    const onlyEncrypted = url.searchParams.get('encrypted') === '1';
    const where = [];
    const binds = [];
    if (userId) { where.push('(m.sender_id = ? OR m.recipient_id = ?)'); binds.push(userId, userId); }
    if (peerId) { where.push('(m.sender_id = ? OR m.recipient_id = ?)'); binds.push(peerId, peerId); }
    if (q) { where.push('m.text LIKE ?'); binds.push('%' + q.slice(0, 40) + '%'); }
    if (onlyEncrypted) where.push("(m.text LIKE 'x1:%' OR m.text LIKE 'x2:%' OR m.text LIKE 'e1:%' OR m.text LIKE 'e2:%' OR m.e2ee = 1)");
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') + ' ' : '';
    const sql = 'SELECT m.id, m.sender_id, m.recipient_id, m.group_id, m.kind, m.text, m.image, m.voice, m.e2ee, m.created_at, m.read_at, ' +
      'us.nickname AS sender_name, ur.nickname AS recipient_name FROM messages m ' +
      'LEFT JOIN users us ON us.id = m.sender_id LEFT JOIN users ur ON ur.id = m.recipient_id ' +
      whereSql + 'ORDER BY m.id DESC LIMIT ? OFFSET ?';
    const rows = await env.DB.prepare(sql).bind(...binds, limit, offset).all();
    const totalRow = await env.DB.prepare('SELECT COUNT(*) AS n FROM messages m ' + whereSql).bind(...binds).first();
    return json({
      total: (totalRow && totalRow.n) || 0,
      messages: (rows.results || []).map((row) => {
        const text = row.text || '';
        const encrypted = ['x1:', 'x2:', 'e1:', 'e2:', 'g1:', 'g2:'].some((prefix) => text.startsWith(prefix)) || Number(row.e2ee) === 1;
        return {
          id: row.id, senderId: row.sender_id, senderName: row.sender_name || ('#' + row.sender_id),
          recipientId: row.recipient_id, recipientName: row.recipient_name || ('#' + row.recipient_id),
          groupId: row.group_id || null, kind: row.kind || 'text', encrypted,
          preview: encrypted ? '［端到端加密，服务器只有密文］' : text.slice(0, 120),
          hasImage: Boolean(row.image), hasVoice: Boolean(row.voice),
          createdAt: row.created_at, readAt: row.read_at || null, length: text.length
        };
      })
    });
  }

  if (request.method === 'POST' && path === '/api/admin/message') {
    const body = await request.json().catch(() => ({}));
    const id = Number(body.id);
    if (!Number.isFinite(id)) return fail('消息不存在', 404);
    if (String(body.action) === 'delete') {
      await env.DB.prepare('DELETE FROM messages WHERE id = ?').bind(id).run();
      await logAdmin(env, user.id, '删除消息', 'message:' + id, '');
      return json({ ok: true });
    }
    return fail('不支持的操作');
  }

  /* ---------- 管理端：群组 ---------- */
  if (request.method === 'GET' && path === '/api/admin/groups') {
    const groups = await env.DB.prepare('SELECT g.id, g.name, g.owner_id, g.created_at, u.nickname AS owner_name, (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS members, (SELECT COUNT(*) FROM messages ms WHERE ms.group_id = g.id) AS messages FROM groups g LEFT JOIN users u ON u.id = g.owner_id ORDER BY g.id DESC').all();
    const memberRows = await env.DB.prepare('SELECT gm.group_id, gm.user_id, u.nickname FROM group_members gm LEFT JOIN users u ON u.id = gm.user_id ORDER BY gm.group_id, gm.user_id').all();
    const byGroup = {};
    (memberRows.results || []).forEach((row) => {
      if (!byGroup[row.group_id]) byGroup[row.group_id] = [];
      byGroup[row.group_id].push({ id: row.user_id, nickname: row.nickname || ('#' + row.user_id) });
    });
    return json({
      groups: (groups.results || []).map((row) => ({
        id: row.id, name: row.name, ownerId: row.owner_id, ownerName: row.owner_name || ('#' + row.owner_id),
        createdAt: row.created_at, members: row.members || 0, messages: row.messages || 0, memberList: byGroup[row.id] || []
      }))
    });
  }

  if (request.method === 'POST' && path === '/api/admin/group') {
    const body = await request.json().catch(() => ({}));
    const groupId = Number(body.groupId);
    if (!Number.isFinite(groupId)) return fail('群不存在', 404);
    const action = String(body.action || '');
    if (action === 'delete') {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM group_members WHERE group_id = ?').bind(groupId),
        env.DB.prepare('UPDATE messages SET group_id = NULL WHERE group_id = ?').bind(groupId),
        env.DB.prepare('DELETE FROM groups WHERE id = ?').bind(groupId)
      ]);
      await logAdmin(env, user.id, '解散群', 'group:' + groupId, String(body.value || ''));
      return json({ ok: true });
    }
    if (action === 'rename') {
      const name = String(body.value || '').trim().slice(0, 40);
      if (!name) return fail('群名不能为空');
      await env.DB.prepare('UPDATE groups SET name = ? WHERE id = ?').bind(name, groupId).run();
      await logAdmin(env, user.id, '改群名', 'group:' + groupId, name);
      return json({ ok: true });
    }
    if (action === 'removeMember') {
      const memberId = Number(body.userId);
      await env.DB.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').bind(groupId, memberId).run();
      await logAdmin(env, user.id, '移出群成员', 'group:' + groupId, 'user:' + memberId);
      return json({ ok: true });
    }
    return fail('不支持的操作');
  }

  /* ---------- 管理端：动态 / 留言 / 公告 / 好友申请 ---------- */
  if (request.method === 'GET' && path === '/api/admin/moments') {
    const rows = await env.DB.prepare('SELECT m.id, m.user_id, u.nickname, m.text, m.created_at, (SELECT COUNT(*) FROM moment_likes l WHERE l.moment_id = m.id) AS likes, (SELECT COUNT(*) FROM moment_comments c WHERE c.moment_id = m.id) AS comments FROM moments m LEFT JOIN users u ON u.id = m.user_id ORDER BY m.id DESC LIMIT 200').all();
    return json({ moments: (rows.results || []).map((row) => ({ id: row.id, userId: row.user_id, nickname: row.nickname || ('#' + row.user_id), text: row.text || '', likes: row.likes || 0, comments: row.comments || 0, createdAt: row.created_at })) });
  }
  if (request.method === 'POST' && path === '/api/admin/moment') {
    const body = await request.json().catch(() => ({}));
    const id = Number(body.id);
    if (String(body.action) === 'delete') {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM moments WHERE id = ?').bind(id),
        env.DB.prepare('DELETE FROM moment_likes WHERE moment_id = ?').bind(id),
        env.DB.prepare('DELETE FROM moment_comments WHERE moment_id = ?').bind(id)
      ]);
      await logAdmin(env, user.id, '删除动态', 'moment:' + id, '');
      return json({ ok: true });
    }
    return fail('不支持的操作');
  }
  if (request.method === 'GET' && path === '/api/admin/guestbook') {
    const rows = await env.DB.prepare('SELECT g.id, g.owner_id, uo.nickname AS owner_name, g.author_id, ua.nickname AS author_name, g.text, g.created_at FROM guestbook g LEFT JOIN users uo ON uo.id = g.owner_id LEFT JOIN users ua ON ua.id = g.author_id ORDER BY g.id DESC LIMIT 200').all();
    return json({ guestbook: (rows.results || []).map((row) => ({ id: row.id, ownerId: row.owner_id, ownerName: row.owner_name || ('#' + row.owner_id), authorId: row.author_id, authorName: row.author_name || ('#' + row.author_id), text: row.text || '', createdAt: row.created_at })) });
  }
  if (request.method === 'POST' && path === '/api/admin/guestbook') {
    const body = await request.json().catch(() => ({}));
    if (String(body.action) === 'delete') {
      await env.DB.prepare('DELETE FROM guestbook WHERE id = ?').bind(Number(body.id)).run();
      await logAdmin(env, user.id, '删除留言', 'guestbook:' + Number(body.id), '');
      return json({ ok: true });
    }
    return fail('不支持的操作');
  }
  if (request.method === 'GET' && path === '/api/admin/announcements') {
    const rows = await env.DB.prepare('SELECT id, text, created_at FROM announcements ORDER BY id DESC LIMIT 100').all();
    return json({ announcements: rows.results || [] });
  }
  if (request.method === 'POST' && path === '/api/admin/announcement/delete') {
    const body = await request.json().catch(() => ({}));
    await env.DB.prepare('DELETE FROM announcements WHERE id = ?').bind(Number(body.id)).run();
    await logAdmin(env, user.id, '删除公告', 'announcement:' + Number(body.id), '');
    return json({ ok: true });
  }
  if (request.method === 'GET' && path === '/api/admin/friend-requests') {
    const rows = await env.DB.prepare('SELECT f.id, f.from_user_id, uf.nickname AS from_name, f.to_user_id, ut.nickname AS to_name, f.message, f.status, f.created_at FROM friend_requests f LEFT JOIN users uf ON uf.id = f.from_user_id LEFT JOIN users ut ON ut.id = f.to_user_id ORDER BY f.id DESC LIMIT 100').all();
    return json({ requests: (rows.results || []).map((row) => ({ id: row.id, fromId: row.from_user_id, fromName: row.from_name || ('#' + row.from_user_id), toId: row.to_user_id, toName: row.to_name || ('#' + row.to_user_id), message: row.message || '', status: row.status, createdAt: row.created_at })) });
  }

  /* ---------- 管理端：存储统计 / 日志 / 清理 ---------- */
  if (request.method === 'GET' && path === '/api/admin/storage') {
    const tables = ['users', 'messages', 'contacts', 'groups', 'group_members', 'moments', 'moment_likes', 'moment_comments', 'moods', 'guestbook', 'announcements', 'presence', 'sessions', 'shot_requests', 'friend_requests', 'e2ee_keys', 'e2ee_prekeys'];
    const counts = {};
    for (const table of tables) {
      const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM ' + table).first();
      counts[table] = (row && row.n) || 0;
    }
    return json({ counts });
  }
  if (request.method === 'GET' && path === '/api/admin/logs') {
    const rows = await env.DB.prepare('SELECT l.id, l.admin_id, u.nickname, l.action, l.target, l.detail, l.created_at FROM admin_logs l LEFT JOIN users u ON u.id = l.admin_id ORDER BY l.id DESC LIMIT 80').all();
    return json({ logs: (rows.results || []).map((row) => ({ id: row.id, adminId: row.admin_id, adminName: row.nickname || ('#' + row.admin_id), action: row.action, target: row.target || '', detail: row.detail || '', createdAt: row.created_at })) });
  }
  if (request.method === 'POST' && path === '/api/admin/purge') {
    const body = await request.json().catch(() => ({}));
    const days = Math.min(365, Math.max(1, Number(body.days) || 30));
    const before = new Date(Date.now() - days * 86400000).toISOString();
    const res = await env.DB.prepare('DELETE FROM messages WHERE created_at < ?').bind(before).run();
    await logAdmin(env, user.id, '清理旧消息', 'messages', days + ' 天前，删除 ' + ((res.meta && res.meta.changes) || 0) + ' 条');
    return json({ ok: true, removed: (res.meta && res.meta.changes) || 0 });
  }

  return fail('接口不存在', 404);
}

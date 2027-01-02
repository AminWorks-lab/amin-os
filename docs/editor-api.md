# 内置应用接入约定

本分支的根目录即二代源码目录。每个应用只用自己的相对模块，原生 ES 模块与 DOM，不访问宿主全局或网络。应用目录由装配层登记。按进度保存的编辑器可参照 apps/status。首版应用不导入其他应用或旧插件。

- 每个进度应用提供 model.js 的 empty()、validate(value)（非法抛错）、summary(value)、describe(value)、references(value)（每项 {id,title,text}，只含用户可分享的纯文本）、mapText(value,map)（纯函数，模拟资料转换用，内部 ID 不变）。保持原格式可读，新增字段可选。index.js 导出同步 mountEditor(root, options)，返回清理函数。样式服从 ui/ui.css、窄屏、明暗色，自定义样式用应用限定的 class 和本应用插入的 style 元素，不用外部文件。
- options 的 value 是可编辑副本，原地变更后同步调用 change()，宿主有统一保存、放弃、历史、读档按钮。readOnly 时只读。文档使用 root.ownerDocument，控件 dataset.testid 为英文应用前缀。signal 中止或页面移除后丢弃异步结果。newId() 生成稳定标识。notice(text, isError=false) 就地提示，await confirm({title,description,preview,accept,dangerous}) 返回布尔。外部内容用 textContent。
- 通过授权的编辑器还可获得 host（已有接口 input、setInput、recent、listSources、canGenerate、generate，见 host/tavern.js）。新增 options.preferences 用于当前聊天中不随剧情回退的应用偏好，read() 同步返回 {value, version}，空值为 null，await write(value, version) 返回 {version}，通过版本检测并单独保存。应用读取偏好时要兼容未提供该接口的测试环境。options.references?.pick({signal}) 返回 {items,assertActive,verify} 或 null，仅拿到用户当次勾选的 {title,text} 等，不可自行访问外部应用资料。
- 需要联动的应用可在 model.js 另导出 targets(value, prefs) 及 applyTarget(value, edit, prefs)。targets 返回显式可建议修改的已存字段数组，每项 {id,title,value,kind,hint?}，id 为应用内稳定字符串，title 与 value 为展示文本，kind 为 text、number、boolean 或 choice。choice 需有 choices 字符串数组。applyTarget 是确定性纯函数，edit 为 {id,before,after,by?,reason?}，before 与 after 均为字符串，重新验证目标、锁定、格式、改写者，返回新 value 或抛出中文错误，不直接保存。不支持则不导出。后台只能操作应用明确公开的字段。
- 可提供正文提醒的进度应用另导出 reminders(value,prefs,nowMinutes,floor) 返回 {id,title,text} 数组，内容限明确设定为生效的记录。提示服务独立授权。不要在应用里自己注册宿主事件。偏好中不保存服务凭据。
- 另有 saved 是进度中已存值副本。await save() 会尝试保存当前草稿，成功后返回 true 并重绘。此时编辑器实例已被替换，务必重新确认信号后再继续操作。

## 可复用的应用资料

先区分通用定义和一次使用。能力定义、状态模板、骰子公式和写作预设可跨聊天复用。启用哪些应用、选用哪份预设、正文授权和草稿留在当前聊天。每次发动、掷骰和人物数值属于当前剧情。不得因打开共用库而安装应用、发动能力或授予权限。

- 在 [catalog.js](../catalog.js) 为内置应用声明 `sharedLibrary` 和 `loadLibrary`。加载的模块必须导出同步纯函数 `validateSharedLibrary(value)`，按字段检查结构、类型、标识和容量。无效时抛错或返回 `false`。不要直接写入整个偏好对象。此接口与 `rangePresets` 不能混用。
- 在可写编辑器里使用 `options.sharedLibrary`，普通聊天应用使用 `ctx.sharedLibrary`。调用 `await api.read(signal)` 取得 `{ value, version }`。空库为 `{ value: null, version: '' }`。用 `await api.write(nextValue, version, signal)` 保存，成功后保留返回的新版号。缺少接口时保留本聊操作。读取失败时保留原件并提供重读，写入冲突时保留用户输入，禁止自动覆盖。
- 共用库按本机站点、账号和应用隔离。存储层在同一次事务内核对启用实例、版本和已有内容，默认容量 8 MiB，能力库 32 MiB。卸载或清除本聊天应用资料、读取剧情存档都不会清空共用库。选择条目时按需复制定义或保留当时的快照，旧记录不会随库变化。
- 需要桌面搜索的进度应用可声明 `sharedDesktop`，由模型的 `desktopPreferences(local, shared)` 合并显示。合并结果只供桌面读取。广播只发账号、应用和版本标识。参考[能力库](../apps/effects/shared.js)和[跨聊天测试](../tests/shared-library.test.mjs)。

## 选装的跨应用操作

只有获得该能力的内置应用可发起，编辑未存时请先保存。const tx = await options.batch.open({signal}) 可取消返回 null，弹窗说明将提供哪些应用的可操作字段，按当前候选与版本锁定。tx.owners 是数组，每项为 {id,name,targets}，id 如 amin.inventory，targets 是 model.targets(value,prefs) 的结果，未安装应用不可用。tx.assertActive() 检查当前会话，await tx.verify() 复核已保存的版本和权限。tx.query(ownerId, method, arg?) 同步得到所提供方法的只读结果副本。tx.commit(commands, label, {verify}) 返回 Promise<boolean>，第二、三参数可省略。弹出联合变更预览，确认后再次调用可选的异步 verify 函数核查外部来源，随后一次保存。成功后刷新当前编辑器。命令数组每项 {owner,method,arg}，针对已保存数据，不能修改未提交的本地草稿。

[联合建档](initialization.md)由显式选装的剧情联动发起。模型同时提供 generationSpec(value) 和 applyGeneration(value, data, {id, source, mode}) 才会出现建档入口。当前 mode 为 add，检查来源、标识和全部字段，只新增，不能增加授权或覆盖旧对象。建档命令不能与付款或字段改写混批。参见[建档编辑器](../apps/linkage/generation.js)和[批次校验](../services/progress/batch.js)。

只开放下面协商过的纯函数，事务内按数组次序依次应用，各应用必须独立校验。模型不自行创建随机标识，必要时显式传入操作标识。

- 地图旅行供 amin.map 调用。query 可取 amin.scene.sceneChoices(value, to)、minutes(value)。commit 提交 {owner:'amin.map',method:'move',arg:route} 和 {owner:'amin.scene',method:'travel',arg:{to,sceneId,minutes,route}}，各返回对应应用完整新值。
- 规则结算供 amin.dice 调用。query 可取 amin.scene.minutes(value)、amin.journal.tasks(value)、amin.effects.pending(value, nowMinutes)、amin.dice.blocks(value)。commit 可用 applyTarget(value,edit,prefs) 的 arg 为 edit，advance(value,minutes,reason) 的 arg 为 {minutes,reason}、settleTask(value, data) 的 arg 为 data、settle(value,selected,nowMinutes) 的 arg 为 {selected,nowMinutes}。dice 自己的回执通过 export receipt(value,arg) 返回完整新值。所有权和未解决的草稿由平台复核。

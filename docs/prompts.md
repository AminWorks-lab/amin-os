# 仅处理本次正文提示

应用先按本聊天的权限选出材料。宿主适配器只接受这次提供的提醒和替换项，不常驻写入扩展提示，不修改原卡、原世界书或聊天记录。提醒和替换都可能增加模型用量，界面中的处理数量只表示本次提示内容的变化，无法保证提供商实际接收或模型采纳。

## 什么时候处理

适配器订阅生成开始、命令处理后、请求数据就绪、切换聊天、停止和结束事件。缺少关键事件或无法解除监听时不启用。只处理 normal、continue、swipe、regenerate 的正式生成，跳过静默请求、模拟用户、试算、身份不明的交叠请求以及未识别的后端。多个工具调用可能触发多次正式生成，每次都要重新核对来源与权限。

在原版酒馆 1.20.2 的 [Generate 生命周期](https://github.com/SillyTavern/SillyTavern/blob/ee4bd4fd7bcafc58e35bbad0df2af8b8498859e4/public/script.js#L4140-L4168)中，处理命令后仍可能删除旧回复或加入用户消息。到 [GENERATE_AFTER_DATA](https://github.com/SillyTavern/SillyTavern/blob/ee4bd4fd7bcafc58e35bbad0df2af8b8498859e4/public/script.js#L5079-L5115) 才取这次生成的资料。普通生成已经包含用户新消息，重新生成时旧尾楼已移除，切候选生成时只排除仍在原位置的旧回复。[历史处理顺序](https://github.com/SillyTavern/SillyTavern/blob/ee4bd4fd7bcafc58e35bbad0df2af8b8498859e4/public/script.js#L4255-L4346)

## 可以改哪些部分

- 文本补全的 textgenerationwebui、kobold 和 koboldhorde 只在原提示前附加获准的提醒。扁平文本无法证明原件所在位置。
- OpenAI 兼容聊天补全在首批系统消息之后插入单独的系统提醒。替换需要核对 [宿主保留的分区](https://github.com/SillyTavern/SillyTavern/blob/ee4bd4fd7bcafc58e35bbad0df2af8b8498859e4/public/scripts/PromptManager.js#L1428-L1433) 与 [最终消息顺序](https://github.com/SillyTavern/SillyTavern/blob/ee4bd4fd7bcafc58e35bbad0df2af8b8498859e4/public/scripts/openai.js#L3851-L3868)。仅处理有明确来源且唯一命中的纯文字系统区段。
- 人物面板要求单聊、角色文件名相符、原文与当前卡一致。多字段副本必须在对应独立分区逐项精确匹配，才合为一份副本。群聊或缺失任一分区时跳过。
- 世界面板还需要本轮 [WORLD_INFO_ACTIVATED](https://github.com/SillyTavern/SillyTavern/blob/ee4bd4fd7bcafc58e35bbad0df2af8b8498859e4/public/scripts/world-info.js#L834-L843) 的书名、编号、内容和位置。只有明确允许补发、宿主支持触发事件且未发现该条触发或同文时，才可改用一条提醒。
- 历史消息、已载入候选中出现相同原文，或者存在重复来源、签名、工具调用、复合消息、被合并的分区、宏改写等无法核实的情况，会保留原文。主动关闭本聊天的资料授权可阻止后续提供。

## 上下文预算

生成请求就绪时，酒馆可能已裁过较早的历史。适配器对加入提醒和替换后的整份提示核算空间，预留宿主指定的回复长度和消息格式开销。优先调用宿主的异步计数器一次，最多等待 450 毫秒。计数器不可用、失败、等待超时或文本超过 50 万字符时按 UTF-8 字节保守估算，并在回执中说明。估算不能反映每个提供商的实际分词、工具包装或后续扩展的修改。

若超出预算、上限或回复预留量不可知、包含难以估算的复合内容，或等待期间预算发生变化，本次整组材料跳过，显示原因。不截断原提示或只加入一部分材料。可减少授权资料或提高上下文上限后再试。取材、计数和复核一共最多异步等待 2.5 秒，超时后正文继续，迟到结果作废。

## 接口和验收

`watchPrompts({ getContext, current, provide, report })` 返回 `{ supported, dispose }`。提供方在 `provide({ scope, type, signal, excludeLast })` 中获取已获准的材料并返回 `{ reminders, replacements, assertActive? }`。每项需有 id、title 和 text。替换另含 original、kind、sourceId 和布尔 fallback。适配器在异步取材后重新检查会话、宿主、提示是否改动和提供方的有效性校验。应用授权、安装状态以及进度版本由提供方核验。

运行 `node --test tests/prompts.test.mjs`。测试使用本地合成事件和消息。宿主接口依据上述固定版本源码核对，未在此测试中发送真实模型请求。宿主未给出统一的请求标识，遇到重叠事件会保守跳过，其他版本需单独验证。

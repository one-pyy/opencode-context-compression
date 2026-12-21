import { randomBytes } from "node:crypto";

import { tool, type ToolDefinition } from "@opencode-ai/plugin";

import {
  createCompressionMarkFailure,
  serializeCompressionMarkResult,
  toCompressionMarkToolInvocationContext,
  type CompressionMarkFailure,
  type CompressionMarkInputV1,
  type CompressionMarkMode,
  type CompressionMarkResult,
  type CompressionMarkToolInvocationContext,
  validateCompressionMarkInput,
} from "./contract.js";

export interface CompressionMarkAdmissionInput {
  readonly sessionID: string;
  readonly mode: CompressionMarkMode;
  readonly from: string;
  readonly to: string;
  readonly hint?: string;
}

export type CompressionMarkAdmissionResult =
  | {
      readonly ok: true;
    }
  | CompressionMarkFailure;

export type CompressionMarkAdmission = (
  input: CompressionMarkAdmissionInput,
) => Promise<CompressionMarkAdmissionResult> | CompressionMarkAdmissionResult;

export interface CompressionMarkToolOptions {
  readonly admission?: CompressionMarkAdmission;
  readonly createMarkID?: (input: CompressionMarkAdmissionInput) => string;
  readonly countTokens?: (input: CompressionMarkAdmissionInput) => number | undefined;
}

export function createCompressionMarkAdmission(options: {
  readonly allowDelete: boolean;
}): CompressionMarkAdmission {
  return (input) => {
    if (input.sessionID.trim().length === 0) {
      return createCompressionMarkFailure(
        "SESSION_NOT_READY",
        "compression_mark cannot be used yet because the session is not ready. This typically happens at the very start of a conversation before any messages exist.",
      );
    }

    if (input.mode === "delete" && !options.allowDelete) {
      return createCompressionMarkFailure(
        "DELETE_NOT_ALLOWED",
        'compression_mark mode="delete" is not allowed in this session. Use mode="compact" instead to compress messages into summaries while preserving important information.',
      );
    }

    return { ok: true };
  };
}

export function generateCompressionMarkID(): string {
  return `mark_${randomBytes(6).toString("hex")}`;
}

export async function executeCompressionMark(
  input: unknown,
  context: CompressionMarkToolInvocationContext,
  options: CompressionMarkToolOptions = {},
): Promise<CompressionMarkResult> {
  const parsed = validateCompressionMarkInput(input);
  if (!parsed.ok) {
    return parsed.result;
  }

  const admissionInput = {
    sessionID: context.sessionID,
    mode: parsed.value.mode,
    from: parsed.value.from,
    to: parsed.value.to,
    hint: parsed.value.hint,
  } satisfies CompressionMarkAdmissionInput;
  const admission =
    options.admission ?? createCompressionMarkAdmission({ allowDelete: false });
  const decision = await admission(admissionInput);
  if (!decision.ok) {
    return decision;
  }

  const createMarkID = options.createMarkID ?? generateCompressionMarkID;
  return {
    ok: true,
    markId: createMarkID(admissionInput),
    tokenCount: options.countTokens?.(admissionInput) ?? null,
  };
}

export function createCompressionMarkTool(
  options: CompressionMarkToolOptions = {},
): ToolDefinition {
  return tool({
    description:
      "选定范围后，执行压缩标记前，需要完成系统提示词中的「压缩前任务」。这适用于 compact 和 delete。按下方「如何写 hint」把接手者必须知道的判断交给后台压缩模型。\n\n" +
      "## When to use:\n" +
      "- **compact**: Compress verbose conversations into dense summaries (recommended for most cases)\n" +
      "- **delete**: 整理当前有效信息并退役旧过程。后台模型合并已有摘要与未压缩原文，用仍有效的要求、约束、决定、结论、证据限制和未决事项替换旧内容；有有效信息需要继承时仍可选择该范围，前提是所需信息已留存并核对，旧过程细节已不再需要。此前未加载 `context-retire` 时先加载，已完整加载则复用。普通 reminder 或 cpmark 对未压缩原文使用 compact；退役提醒以已应用 compact 摘要为候选，可包含中间符合条件的原文。自主处理符合条件的范围；仍需依赖原文判断或无法核对的内容保留。\n\n" +
      "## Important boundary:\n" +
      "标记成功后，选区原文可能随时退出可见上下文。普通 compact 可由选区内明确结论与 hint 承接，无须另写摘要文件；结论须包含后续需要的结果、依据、约束和限制。仍需原文判断的内容保留。需要摘要之外完整保存、跨会话交付或独立恢复的原件，先按用途维护已有文件，缺少落点时才补记录。delete 的落盘要求见下文。\n" +
      "判断标准：后续是否只需明确结论、必要证据和资料入口，而不再需要选区内逐条细节。\n\n" +
      "## Prioritize marking:\n" +
      "完成、验证、提交或用户批准只表示结果稳定。先核对后续所需信息能否由选区内明确结论与 hint 承接，或已按独立恢复用途保存，再选择不再需要逐条细节的范围。\n" +
      "- Content the user explicitly asks to compress, or refers to with `cpmark`.\n" +
      "- Completed and verified code changes, bug fixes, configuration changes, or documentation writes, after the final result, verification evidence, and any reusable rationale have been reported or written to a durable place.\n" +
      "- Requirements the user has confirmed as complete, only when the accepted result no longer needs the preceding discussion details and the user has moved to an unrelated new request.\n" +
      "- Externalized and verified intermediate materials such as search results, analysis notes, report drafts, or implementation notes, when future work only needs the path and conclusion.\n" +
      "- Verbose tool output, repeated logs, and failed attempts, when the final conclusion, error cause, effective fix, or current state has been preserved and line-by-line detail is no longer needed.\n" +
      "- Exploration superseded by a final approach, when rejection reasons or key tradeoffs have been preserved.\n" +
      "- Completed subagent investigations, audits, batch searches, or long log analyses, when conclusions, file paths, and unresolved risks are enough.\n\n" +
      "## Do not mark:\n" +
      "- Context for the task currently in progress.\n" +
      "- 访谈、需求澄清、偏好、设计、验收标准或草案中仍需逐字使用、尚未形成明确结论，或需要独立保存却尚未保存的内容。\n" +
      "- Interview or design details that are externalized but still under user review, feedback, or direction changes.\n" +
      "- Errors, failing tests, debugging process, open assumptions, or option comparisons that are still unresolved and whose details are still needed for later judgment.\n" +
      "- Recent context needed to judge wording, boundaries, user intent, corrections, counterexamples, or acceptance criteria.\n\n" +
      "## If hard context pressure exists but all visible candidates are risky:\n" +
      "保留高风险范围并继续任务。确需独立恢复时，优先更新已有任务、运行记录、候选或证据载体；缺少落点才补按主题维护的短记录，保留约束、有效断点、必要原件和入口。临时工作材料也就地更新当前有效内容，替换失效状态，不追加操作流水账或覆盖链；原始日志和验证证据保留并引用。仅在选区满足保留标准后标记，随后立即继续原任务。\n\n" +
      "## How to identify message IDs:\n" +
      "`from` 和 `to` 必须含类型前缀。宿主消息从上下文照抄完整标识，保留六位序号和两位校验码。inspect 清单中的 compressible 行端点补 `compressible_`，referable 行照抄完整的摘要端点对。清单不显示受保护消息，须从上下文核对其内容；用其作端点时保留 `protected_` 前缀。摘要端点必须唯一匹配当前结果。\n" +
      "The range is inclusive: both from and to messages are included. Example: To compress messages from compressible_000123_ab to compressible_000130_q7, use those as start/end IDs. If from and to are the same ID, that single visible message is targeted.\n\n" +
      "## Marking multiple segments:\n" +
      "压缩以完整任务、完整事件或多个已完成任务为单位。检查此前部分压缩任务的未处理残余，先确定语义边界，再整体标记符合条件的连续范围。不要逐条挑选消息或按 inspect 的统计分段拆分同一任务。可以跨 protected 用户消息，compact 会保留其原文。仅为绕开仍需完整保留的技能正文或活跃上下文，或满足区间合法性与模型输入预算时，才拆成必要的少数几段。用 hint 指定整个范围必须保留的关键内容。\n" +
      "第一轮批量提交所有符合条件的范围。若有标记被拒绝，按拒绝原因重新核验未处理内容与合法边界，可进行第二轮补标，最多两轮。不得重复已接受的标记或盲目扩大冲突选区；仍无法合法标记的范围保留并说明原因。\n" +
      "当前任务仍需直接使用的完整 skill 正文、协议或其他参考内容，可以保留在上下文中。通过缩短选区或拆成前后两个合法范围绕开这些内容，不必为了合并标记而纳入压缩；调整的是消息范围，不截断消息正文。已有 compact 标记及摘要片段仍须遵守相应的完整覆盖和区间冲突规则，不能任意切割。\n" +
      "成功但尚未应用的标记视为已处理，避免重复覆盖；已应用 compact 可完整纳入更大范围，compact 保持已有摘要，delete 可进一步提炼。部分交叉会被拒绝。delete 必须完整覆盖涉及的已有 compact 标记及摘要片段，不能严格落在已有 mark 内部；选区避开已有 delete。\n\n" +
      "## Protected messages:\n" +
      "Compact preserves protected originals. Delete may remove user originals, including short messages, so first verify that their still-valid meaning and scope will survive in the result or in checked, discoverable local materials. System messages remain protected.\n\n" +
      "## Delete range and preparation:\n" +
      "Delete can consume complete applied compact summaries plus uncovered originals. Include each summary fragment in full. A summary fragment shows up in context as a `[referable_...~referable_...]` range: pass those two markers as the range endpoints to consume it (a `compression_inspect` call with `mode=delete` lists each fragment's marker pair as its `from` and `to`), or use host visible IDs that bracket the whole fragment (the nearest visible messages before and after it). Either way the fragment must be covered completely. Write and verify still-valid requirements, preferences, conclusions, evidence boundaries and unresolved work in discoverable project-local files before marking; include file paths and essential current facts in hint. Once delete takes effect, compression_recall cannot retrieve its source range. Age or completion alone does not justify deletion. If the assembled input is too large, split it into independent legal ranges; a failed attempt leaves existing content available.\n\n" +
      "## 如何写 hint\n" +
      "你能看到整个当前上下文，后台压缩模型收到的是本次选区的材料。插件把你的 hint 作为 `Compression hint:` 放在选区正文之前。后台模型据此对照原文、决定详略、整理工作记录。只有它返回的 `compression_output` 用于替换，插件不会把 hint 自动附到摘要里。\n\n" +
      "这段工作让你对问题有了什么新的认识？哪些发现改变了原先的理解或选择？再想象接手者只看到压缩后的内容：他可能误判什么，因而下一步做错什么？\n\n" +
      "把仅凭结论难以还原、又会影响后续判断的联系直接写进 hint。即使是助手自己的判断，也说清依据和局限：某个备选是被证据否定，还是当时缺少依赖、成本不合算？若已知什么变化会让它值得重评，一并指出。没有依据就保留未知。让后台模型核对和整理原文，无须先写一遍完整摘要。\n\n" +
      "- 必须继承什么：说清谁要求或批准了什么、为什么、适用条件与权限边界。写出关键事实和精确参数、验证结果及未证明的部分、必要的失败结论、未决项。引用已保存材料时给出完整路径、用途和接续所需的结论。\n" +
      "- 哪些认识已改变：选区外有后续更正时，注明是主模型补充，写明来源、对象、适用范围和替代关系。分清用户决定、助手建议和实测事实；依据不足就保留分歧或未知。\n" +
      "- 哪些过程可以省略：说明可压成结论的探索、已失效的安排或已另存的明细。整段无保留项时说明原因。未指定的内容由后台模型按默认规则取舍。\n\n" +
      "本次 hint 在取舍上优先于默认建议，选区内的旧 hint 只是历史材料。要求保留的内容须进入替换正文；hint 不能改写事实、来源、授权或证据边界，也不能覆盖输出格式和原文保护规则。仍须逐字判断的材料应留在选区外，退役前的文件留存与核对也不能用 hint 代替。\n\n" +
      "## Example usage:\n" +
      "```json\n" +
      "{\n" +
      '  "mode": "compact",\n' +
      '  "from": "compressible_000123_ab",\n' +
      '  "to": "compressible_000130_q7",\n' +
      '  "hint": "用户日常反复试参、比较结果；5008 股高密度调仓用于检验架构承载能力。助手判断，反复压低这个易测指标未必改善日常体验。保留实测 855.89 秒超过 600 秒上限，耗时未通过，业务结果核对通过。主模型补充：用户随后明确，仅压力场景超时且未定位共用缺陷时，记录差距、停止专项优化，取代助手原调优计划，不取消验收标准。若发现日常试参也受同一缺陷影响，值得重评投入。省略重复计时日志。"\n' +
      "}\n" +
      "```\n\n" +
      "## What happens after:\n" +
      "- 成功返回 markId 和 tokenCount。tokenCount 是本次范围内可处理的词元估计：compact 仅计当前可见的可压缩原文，delete 计可见处理内容；不是实际净节省量。无法从当前会话投影确定时返回 null。按成功标记的非重叠覆盖量核对提醒建议，不把重复覆盖计为新增进度。\n" +
      "- Compression happens asynchronously in the background\n" +
      "- Compressed content replaces the original range in future context\n" +
      "- You can continue working immediately; compression doesn't block your workflow",
    args: {
      mode: tool.schema.enum(["compact", "delete"]).describe(
        'Use "compact" for historical summaries, or "delete" to retire old process while retaining still-valid information'
      ),
      from: tool.schema.string().min(1).describe(
        "The visible message ID where the range starts (format: <visible-type>_<seq6>_<check_sum>, with a 2-character checksum suffix)"
      ),
      to: tool.schema.string().min(1).describe(
        "The visible message ID where the range ends (format: <visible-type>_<seq6>_<check_sum>, with a 2-character checksum suffix)"
      ),
      hint: tool.schema.string().trim().min(1).describe(
        "交给后台压缩模型的取舍说明。按「如何写 hint」写明必须继承的认识、判断依据、来源与限制，指出已知的重评条件、选区外更正和可省略的过程。"
      ),
    },
    async execute(args, context) {
      const result = await executeCompressionMark(
        args satisfies CompressionMarkInputV1,
        toCompressionMarkToolInvocationContext(context),
        options,
      );
      return serializeCompressionMarkResult(result);
    },
  });
}

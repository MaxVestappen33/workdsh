/**
 * 对话产物「上架申请」跨面板交接：产物卡片动作写入待处理的 present.open 动作地址，
 * 切到「专家 · 技能 · 连接器」技能面板后由 SkillsPanel 消费并打开上架申请弹窗。
 */
type Listener = () => void;

let pending: string | undefined;
const listeners = new Set<Listener>();

/** 记录一次来自对话产物的上架申请请求，并通知已挂载的技能面板。 */
export function requestDeliverableListing(actionUrl: string): void {
  pending = actionUrl;
  for (const listener of listeners) listener();
}

/** 订阅请求变化；返回取消订阅函数。 */
export function subscribeDeliverableListing(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 取出并清空待处理请求；没有请求时返回 undefined。 */
export function takePendingDeliverableListing(): string | undefined {
  const value = pending;
  pending = undefined;
  return value;
}

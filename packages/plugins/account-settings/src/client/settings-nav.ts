/** 本插件在 `settings.section` 中注册的分区 id。 */
export const ACCOUNT_MANAGEMENT_SECTION = 'workdsh-account-management';

/** 设置导航中本页的标签文本。 */
export const ACCOUNT_MANAGEMENT_LABEL = '账户管理';

/** 排在官方「通用设置」(0) 之后、「模型」(10) 之前。 */
export const ACCOUNT_MANAGEMENT_ORDER = 5;

/** 由 client 入口注入的「打开设置并切到账户管理」实现。 */
let opener: (() => boolean) | undefined;

/** 安装 / 复位账户管理 opener；插件卸载时传 undefined。 */
export function installAccountManagementOpener(next: (() => boolean) | undefined): void {
  opener = next;
}

/** 打开设置并切到账户管理；外壳未就绪时返回 false。 */
export function openAccountManagement(): boolean {
  return opener?.() ?? false;
}
